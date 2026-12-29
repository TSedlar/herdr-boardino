import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
from boardino_discovery import Discovery

URL = "https://claude.ai/artifact/abc123"
CLAUDE = {"key": "DOC-1", "agentKey": "claude", "agent": "Claude Code", "resumeId": "claude-session"}
CODEX = {"key": "DOC-1", "agentKey": "codex", "agent": "Codex", "resumeId": "codex-session"}


class DiscoveryTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        patcher = mock.patch.object(Path, "home", return_value=self.home)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.transcript = self.home / ".claude/projects/-work/claude-session.jsonl"
        self.transcript.parent.mkdir(parents=True)
        self.calls = 0

    def publish(self, tool, arguments, text, is_error=False, details=None):
        self.calls += 1
        call_id = f"call-{self.calls}"
        entries = [
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": call_id, "name": tool, "input": arguments}]}},
            {"type": "user", "timestamp": f"2026-12-28T00:00:0{self.calls}Z", "toolUseResult": details,
             "message": {"content": [{"type": "tool_result", "tool_use_id": call_id, "is_error": is_error, "content": text}]}},
        ]
        with self.transcript.open("a") as handle:
            handle.writelines(json.dumps(entry) + "\n" for entry in entries)

    def find(self, *chats):
        return Discovery(self.home / "boardino", ["https://artifacts.example.com/"]).for_chats(chats or [CLAUDE])

    def page(self, artifact):
        return Path(artifact["page"]).read_text()

    def test_lists_a_page_published_by_the_artifact_tool_after_its_source_is_gone(self):
        source = self.home / "page.html"
        source.write_text("<h1>One</h1>")
        self.publish("Artifact", {"file_path": str(source)}, f"Published {source} at {URL} (Version 1)", details={"url": URL, "title": "One"})
        self.find()
        source.unlink()
        artifact = self.find()[URL]
        self.assertEqual(("One", "DOC-1", "html"), (artifact["title"], artifact["key"], artifact["kind"]))
        self.assertEqual("<h1>One</h1>", self.page(artifact))

    def test_follows_republishes_and_edits_across_scans(self):
        answer = json.dumps({"url": URL, "title": "Status"})
        self.publish("mcp__claude-artifacts__publish_version", {"content": "<p>draft</p>"}, answer)
        self.assertEqual("<p>draft</p>", self.page(self.find()[URL]))
        self.publish("mcp__claude-artifacts__edit_version", {"edits": [{"old_text": "draft", "new_text": "final"}]}, answer)
        artifact = self.find()[URL]
        self.assertEqual("<p>final</p>", self.page(artifact))
        self.assertEqual("2026-12-28T00:00:01Z", artifact["createdAt"])
        self.assertEqual("2026-12-28T00:00:02Z", artifact["updatedAt"])

    def test_lists_an_artifact_that_only_exists_online(self):
        self.publish("mcp__claude-artifacts__create_from_type", {"title": "Deck"}, json.dumps({"url": URL}, indent=2) + "\nA note")
        artifact = self.find()[URL]
        self.assertEqual("Deck", artifact["title"])
        self.assertNotIn("page", artifact)

    def test_ignores_failed_publishes_and_links_that_were_only_read(self):
        self.publish("Artifact", {"file_path": "/x.html"}, f"Could not publish {URL}", is_error=True)
        self.publish("mcp__claude-artifacts__get_artifact", {"slug": URL}, json.dumps({"url": URL}))
        self.publish("Artifact", {"action": "list"}, f"Yours: {URL}")
        self.assertEqual({}, self.find())

    def test_ignores_replayed_copies_of_earlier_turns(self):
        self.publish("Artifact", {"file_path": "/x.html"}, f"Published at {URL}")
        replays = [{"type": "api-request-blob", "message": json.loads(line)["message"]}
                   for line in self.transcript.read_text().splitlines()]
        with self.transcript.open("a") as handle:
            handle.writelines(json.dumps(replay) + "\n" for replay in replays)
        self.assertEqual("2026-12-28T00:00:01Z", self.find()[URL]["updatedAt"])

    def test_waits_for_a_half_written_transcript_line(self):
        self.publish("Artifact", {"file_path": "/x.html"}, f"Published at {URL}")
        whole = self.transcript.read_text()
        self.transcript.write_text(whole[:-20])
        self.assertEqual({}, self.find())
        self.transcript.write_text(whole)
        self.assertIn(URL, self.find())

    def test_lists_what_codex_published_once_the_call_completes(self):
        site = "https://artifacts.example.com/artifacts/DOC-1/"
        call = {"tool": "example.artifact_publish", "arguments": {"title": "Export"}, "status": "inProgress"}
        database = self.home / ".codex/thread_history_1.sqlite"
        database.parent.mkdir()
        with sqlite3.connect(database) as connection:
            connection.execute("CREATE TABLE thread_items (thread_id, rollout_ordinal, created_at_ms, item_json, item_type)")
            connection.execute("INSERT INTO thread_items VALUES ('codex-session', 1, 0, ?, 'mcpToolCall')", (json.dumps(call),))
        self.assertEqual({}, self.find(CODEX))
        call |= {"status": "completed", "result": {"content": [{"type": "text", "text": f"Published to {site}"}]}}
        with sqlite3.connect(database) as connection:
            connection.execute("UPDATE thread_items SET item_json = ?", (json.dumps(call),))
        self.assertEqual("Export", self.find(CODEX)[site]["title"])


if __name__ == "__main__":
    unittest.main()
