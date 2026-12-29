"""Read-only search over recent chat transcripts and Jira issues."""

import json
import re
import sqlite3
from collections import Counter
from pathlib import Path

RESULTS_PER_KIND = 25
RECENT_TRANSCRIPTS = 100
RECENT_JIRA_ISSUES = 100
TRANSCRIPT_BYTES = 1024 * 1024


def matcher(query, regex):
    if not query or len(query) > 256:
        raise ValueError("Enter a search of 1–256 characters.")
    return re.compile(query if regex else re.escape(query), re.IGNORECASE)


def snippet(pattern, text):
    match = pattern.search(text)
    if match is None:
        return None
    start = max(0, match.start() - 65)
    end = min(len(text), max(match.end(), match.start() + 45) + 65, start + 220)
    return ("…" if start else "") + " ".join(text[start:end].split()) + ("…" if end < len(text) else "")


def message_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return " ".join(filter(None, (message_text(item) for item in value)))
    if isinstance(value, dict):
        for key in ("text", "content"):
            if key in value:
                return message_text(value[key])
    return ""


def json_lines(file):
    for line in file:
        try:
            value = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(value, dict):
            yield value


def file_chats(root, pattern, known_threads):
    paths = []
    for path in root.glob("**/*.jsonl"):
        if path.parent.name == "subagents":
            continue
        try:
            paths.append((path.stat().st_mtime, path))
        except OSError:
            continue

    for updated, path in sorted(paths, reverse=True)[:RECENT_TRANSCRIPTS]:
        session = re.search(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$", path.stem, re.I)
        if not session or session.group() in known_threads:
            continue
        try:
            with path.open("rb") as file:
                size = file.seek(0, 2)
                title = ""
                hit = None
                for item in json_lines(read_head(file)):
                    role, text = visible_message(item)
                    if role == "user" and text:
                        title = text
                        break
                file.seek(max(0, size - TRANSCRIPT_BYTES))
                if size > TRANSCRIPT_BYTES:
                    file.readline()
                for item in json_lines(file):
                    _, text = visible_message(item)
                    if text:
                        hit = snippet(pattern, text)
                        if hit is not None:
                            break
                if hit is None and title:
                    hit = snippet(pattern, title)
                if hit is not None:
                    yield session.group(), title, hit, updated
        except OSError:
            continue


def read_head(file):
    file.seek(0)
    return file.read(64 * 1024).splitlines()


def visible_message(item):
    if item.get("type") in ("user", "assistant") and not item.get("isSidechain") and not item.get("isMeta"):
        message = item.get("message")
        if isinstance(message, dict):
            content = message.get("content")
            if isinstance(content, list):
                content = [block for block in content if isinstance(block, dict) and block.get("type") == "text"]
            return item["type"], message_text(content)
    if item.get("type") == "event_msg":
        payload = item.get("payload") or {}
        if payload.get("type") in ("user_message", "agent_message"):
            return payload["type"].split("_")[0], message_text(payload.get("message"))
    return "", ""


def codex_chats(home, pattern, known_threads):
    for db in home.glob(".codex/thread_history_*.sqlite"):
        try:
            with sqlite3.connect(f"{db.as_uri()}?mode=ro", uri=True, timeout=0.25) as connection:
                rows = connection.execute(
                    "SELECT thread_id, created_at_ms, item_type, item_json FROM thread_items "
                    "WHERE item_type IN ('userMessage', 'agentMessage') ORDER BY created_at_ms DESC LIMIT 10000"
                )
                hits = {}
                titles = {}
                for session_id, updated, kind, raw in rows:
                    known_threads.add(session_id)
                    try:
                        text = message_text(json.loads(raw))
                    except ValueError:
                        continue
                    if kind == "userMessage" and text:
                        titles[session_id] = text
                    if session_id not in hits and text:
                        hit = snippet(pattern, text)
                        if hit is not None:
                            hits[session_id] = (hit, updated)
                for session_id, (hit, updated) in hits.items():
                    yield session_id, titles.get(session_id, ""), hit, (updated or 0) / 1000
        except (OSError, sqlite3.Error):
            continue


def search_chats(home, pattern, linked_chats):
    records = {record["resumeId"]: record for record in linked_chats if record.get("resumeId")}
    known_threads = set()
    found = {}
    sources = [
        ("Codex", codex_chats(home, pattern, known_threads)),
        ("Codex", file_chats(home / ".codex/sessions", pattern, known_threads)),
        ("Codex", file_chats(home / ".codex/archived_sessions", pattern, known_threads)),
        ("Claude Code", file_chats(home / ".claude/projects", pattern, set())),
    ]
    for agent, rows in sources:
        for session_id, title, hit, updated in rows:
            if found.get(session_id, {}).get("updated", 0) > updated:
                continue
            record = records.get(session_id)
            found[session_id] = {
                "kind": "Chat", "id": session_id, "agent": agent, "record": record,
                "title": record["name"] if record else " ".join(title.split())[:100] or agent,
                "snippet": hit, "updated": updated,
            }
    for record in linked_chats:
        id_ = record.get("resumeId") or record["id"]
        if id_ not in found and (hit := snippet(pattern, record["name"])) is not None:
            found[id_] = {"kind": "Chat", "id": id_, "agent": record.get("agent"), "record": record,
                          "title": record["name"], "snippet": hit, "updated": 0}
    return sorted(found.values(), key=lambda row: row["updated"], reverse=True)[:RESULTS_PER_KIND]


def search_jira(query, regex, pattern, acli, issue_url):
    if regex:
        jql = "updated >= -365d ORDER BY updated DESC"
    else:
        phrase = json.dumps('"' + query.replace('"', '') + '"', ensure_ascii=False)
        predicate = f"text ~ {phrase}"
        if re.fullmatch(r"[A-Z][A-Z0-9_]*-\d+", query, re.I):
            predicate = f"key = {json.dumps(query.upper())} OR {predicate}"
        jql = f"{predicate} ORDER BY updated DESC"
    raw = acli("jira", "workitem", "search", "--jql", jql, "--limit", str(RECENT_JIRA_ISSUES),
               "--fields", "summary,issuetype,description", "--json", timeout=18)
    issues = raw.get("issues", []) if isinstance(raw, dict) else raw
    counts = Counter()
    rows = []
    for issue in issues:
        key = issue.get("key")
        if not key:
            continue
        fields = issue.get("fields") or {}
        issue_type = fields.get("issuetype") or {}
        name = issue_type.get("name") or ""
        kind = "Epic" if name.casefold() == "epic" or issue_type.get("hierarchyLevel") == 1 else (
            "Task" if name.casefold() == "task" or issue_type.get("subtask") else "Ticket")
        if counts[kind] >= RESULTS_PER_KIND:
            continue
        title = fields.get("summary") or key
        texts = [f"{key} {title}", message_text(fields.get("description"))]
        hit = next((part for text in texts if (part := snippet(pattern, text)) is not None), None)
        if hit is None and regex:
            continue
        counts[kind] += 1
        rows.append({"kind": kind, "id": key, "key": key, "title": title, "url": issue_url(issue),
                     "snippet": hit or "Matched in Jira"})
    return rows
