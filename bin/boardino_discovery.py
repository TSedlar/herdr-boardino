"""Finds the artifacts an item's Claude and Codex chats published, so none has to be registered by hand."""

import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

CLAUDE_ARTIFACT_PREFIXES = ("https://claude.ai/artifact/", "https://claude.ai/code/artifact/")
PUBLISH_TOOLS = ("publish_files", "publish_version", "edit_version", "create_from_type", "artifact_publish")
ENTRY_PAGE = "index.html"
HTML_SUFFIXES = (".html", ".htm")
TURN_TYPES = ("assistant", "user")


def is_publish(tool, arguments):
    """Claude Code's own Artifact tool also reads and lists; only a call with a file publishes."""
    return re.split(r"__|\.", tool)[-1] in PUBLISH_TOOLS or (tool == "Artifact" and "file_path" in arguments)


def iso_from_ms(milliseconds):
    return datetime.fromtimestamp(milliseconds / 1000, timezone.utc).isoformat().replace("+00:00", "Z")


def result_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(block.get("text", "") for block in content)


def result_fields(text):
    """MCP publishers answer with a JSON object, sometimes followed by a note; the Artifact tool answers in prose."""
    return json.JSONDecoder().raw_decode(text)[0] if text.startswith("{") else {}


def published_page(arguments, previous):
    """The page's HTML after this call, or None when the call doesn't show it."""
    if "content" in arguments:
        return arguments["content"]
    if "edits" in arguments:
        if arguments.get("path", ENTRY_PAGE) != ENTRY_PAGE:
            return previous
        for edit in arguments["edits"] if previous else []:
            previous = previous.replace(edit["old_text"], edit["new_text"], 1)
        return previous
    if "files" in arguments:
        source = next((file.get("path") for file in arguments["files"] if file["as"] == ENTRY_PAGE), None)
        if not source:
            return previous
    else:
        source = arguments.get("file_path")
    if source and source.endswith(HTML_SUFFIXES) and Path(source).is_file():
        return Path(source).read_text()
    return None


class Discovery:
    def __init__(self, folder, url_prefixes=()):
        prefixes = list(CLAUDE_ARTIFACT_PREFIXES)
        if isinstance(url_prefixes, list):
            prefixes.extend(prefix for prefix in url_prefixes if isinstance(prefix, str) and prefix.startswith("https://"))
        self._published_url = re.compile(r"(?:" + "|".join(map(re.escape, prefixes)) + r")[\w./-]*[\w/]")
        self._pages = folder / "pages"
        self._state_file = folder / "discovered.json"
        self._state = json.loads(self._state_file.read_text()) if self._state_file.exists() else {}

    def for_chats(self, chats):
        before = json.dumps(self._state)
        found = {}
        for chat in chats:
            session_id = chat.get("resumeId")
            if not session_id:
                continue
            session = self._state.setdefault(session_id, {"position": 0, "calls": {}, "artifacts": {}})
            if "codex" in chat["agentKey"].lower():
                self._scan_codex(session_id, session)
            elif "claude" in chat["agentKey"].lower():
                self._scan_claude(session_id, session)
            for url, artifact in session["artifacts"].items():
                found[url] = {**artifact, "id": self._artifact_id(chat["key"], url), "key": chat["key"], "kind": "html",
                              "url": url, "agent": chat["agent"], "content": {"version": 1}}
        if json.dumps(self._state) != before:
            self._save()
        return found

    def _save(self):
        self._state_file.parent.mkdir(parents=True, exist_ok=True)
        draft = self._state_file.with_suffix(f".{os.getpid()}.tmp")
        draft.write_text(json.dumps(self._state, indent=2) + "\n")
        draft.replace(self._state_file)

    @staticmethod
    def _artifact_id(key, url):
        return f"{key}-{re.sub(r'[^A-Za-z0-9]+', '-', url.split('://', 1)[1]).strip('-')}"

    def _scan_claude(self, session_id, session):
        transcript = next(Path.home().glob(f".claude/projects/*/{session_id}.jsonl"), None)
        if not transcript or transcript.stat().st_size <= session["position"]:
            return
        with transcript.open("rb") as handle:
            handle.seek(session["position"])
            unread = handle.read()
        complete = unread[:unread.rfind(b"\n") + 1]
        for line in complete.splitlines():
            if b'"tool_use"' in line or b'"tool_result"' in line:
                self._read_claude_entry(json.loads(line), session)
        session["position"] += len(complete)

    def _read_claude_entry(self, entry, session):
        if entry["type"] not in TURN_TYPES:
            return
        content = entry["message"]["content"]
        for block in content if isinstance(content, list) else []:
            if block["type"] == "tool_use" and is_publish(block["name"], block["input"]):
                session["calls"][block["id"]] = block["input"]
            elif block["type"] == "tool_result" and block["tool_use_id"] in session["calls"]:
                arguments = session["calls"].pop(block["tool_use_id"])
                if not block.get("is_error"):
                    details = entry.get("toolUseResult")
                    self._record(session, arguments, result_text(block["content"]),
                                 details if isinstance(details, dict) else {}, entry["timestamp"])

    def _scan_codex(self, session_id, session):
        for database in Path.home().glob(".codex/thread_history_*.sqlite"):
            with sqlite3.connect(f"file:{database}?mode=ro", uri=True, timeout=0.5) as connection:
                rows = connection.execute(
                    "SELECT rollout_ordinal, created_at_ms, item_json FROM thread_items "
                    "WHERE thread_id = ? AND rollout_ordinal > ? AND item_type = 'mcpToolCall' ORDER BY rollout_ordinal",
                    (session_id, session["position"]),
                ).fetchall()
            for ordinal, created_at_ms, item_json in rows:
                call = json.loads(item_json)
                if call["status"] == "inProgress":
                    break
                session["position"] = ordinal
                if call["status"] == "completed" and is_publish(call["tool"], call["arguments"]):
                    self._record(session, call["arguments"], result_text(call["result"]["content"]), {}, iso_from_ms(created_at_ms))

    def _record(self, session, arguments, text, details, at):
        fields = {**result_fields(text), **details}
        match = self._published_url.search(fields.get("url") or text)
        if not match:
            return
        url = match.group()
        known = session["artifacts"].get(url, {"createdAt": at})
        page_file = self._pages / f"{self._artifact_id('page', url)}.html"
        page = published_page(arguments, page_file.read_text() if "page" in known else None)
        known["title"] = fields.get("title") or arguments.get("title") or known.get("title") or url
        known["updatedAt"] = at
        known.pop("page", None)
        if page:
            self._pages.mkdir(parents=True, exist_ok=True)
            page_file.write_text(page)
            known["page"] = str(page_file)
        session["artifacts"][url] = known
