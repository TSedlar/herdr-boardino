import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
from boardino_local import LocalBoards, key_prefix


class LocalBoardsTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.now = "2026-06-01T08:00:00.000Z"
        self.local = LocalBoards(Path(scratch.name) / "boards.json", lambda: ["GAR"], clock=lambda: self.now)
        self.board = self.local.create_board("Home projects")

    def add(self, title="Paint fence", **values):
        return self.local.create_item(self.board, {"title": title, **values})

    def cards(self):
        return self.local.boards()[0]["cards"]

    def test_prefixes_are_short_and_avoid_jira_projects_and_other_boards(self):
        self.assertEqual("HP", key_prefix("Home projects", set()))
        self.assertEqual("INT", key_prefix("Intake", set()))
        self.assertEqual("GAR2", key_prefix("Garden", {"GAR"}))
        self.assertEqual("LOC", key_prefix("2026 ✓", set()))
        self.local.create_board("Garden")
        self.assertEqual("GAR2", self.local.boards()[1]["project"])

    def test_ticket_id_can_be_chosen(self):
        self.local.create_board("Reading list", "read-*")
        self.assertEqual("READ", self.local.boards()[1]["project"])
        for prefix in ("R", "1AB", "A B", "GAR", "HP"):
            with self.subTest(prefix), self.assertRaises(RuntimeError):
                self.local.create_board("Other", prefix)

    def test_changing_the_ticket_id_renames_items(self):
        self.add()
        self.add("Fix gate")
        self.assertEqual({"HP-1": "HOME-1", "HP-2": "HOME-2"}, self.local.update_board(self.board, "Home", "HOME"))
        self.assertEqual({}, self.local.update_board(self.board, prefix="HOME"))
        self.assertEqual("HOME-3", self.add())
        self.assertEqual("Home", self.local.boards()[0]["name"])

    def test_view_has_the_shape_of_a_jira_issue(self):
        key = self.add(description="Use the blue tin.", priority="high", assignee="Sam", due="2026-06-30", type="bug")
        self.local.comment(key, "Bought paint", "Codex")
        view = self.local.view(key)
        fields = view["fields"]
        self.assertEqual("HP-1", view["key"])
        self.assertEqual("Paint fence", fields["summary"])
        self.assertEqual("Use the blue tin.", fields["description"])
        self.assertEqual({"name": "To Do", "statusCategory": {"key": "new"}}, fields["status"])
        self.assertEqual("Sam", fields["assignee"]["displayName"])
        self.assertEqual(("High", "Bug", "2026-06-30"), (fields["priority"]["name"], fields["issuetype"]["name"], fields["duedate"]))
        self.assertEqual("Codex", fields["comment"]["comments"][0]["author"]["displayName"])

    def test_update_changes_only_the_given_fields(self):
        key = self.add(description="Keep me")
        self.now = "2026-06-02T08:00:00.000Z"
        self.local.update_item(key, {"status": "In Progress", "description": None, "assignee": ""})
        card = self.cards()[0]
        self.assertEqual(("doing", "In Progress", "Unassigned", self.now), (card["lane"], card["status"], card["assignee"], card["updated"]))
        self.assertEqual("Keep me", self.local.view(key)["fields"]["description"])

    def test_rejects_bad_values_without_saving(self):
        key = self.add()
        for values in ({"title": " "}, {"status": "Later"}, {"type": "Saga"}, {"due": "tomorrow"}, {"priority": ""}):
            with self.subTest(values), self.assertRaises(RuntimeError):
                self.local.update_item(key, values)
        with self.assertRaises(RuntimeError):
            self.add("")
        self.assertEqual(["Paint fence"], [card["title"] for card in self.cards()])

    def test_numbers_are_never_reused(self):
        self.local.delete_item(self.add())
        self.assertEqual("HP-2", self.add())
        self.local.delete_board(self.board)
        self.board = self.local.create_board("Home projects")
        self.assertEqual("HP-3", self.add())

    def test_import_keeps_old_boards_and_runs_once(self):
        old = [{"id": "local-old", "name": "Home projects", "cards": [{"key": "local-card-1", "title": "Mow", "lane": "done"}]}]
        self.local.import_boards(old)
        self.local.import_boards(old)
        boards = self.local.boards()
        self.assertEqual(["Home projects", "Home projects 2"], [board["name"] for board in boards])
        self.assertEqual("local-old", boards[1]["id"])
        self.assertEqual([("HP2-1", "Mow", "done")], [(card["key"], card["title"], card["lane"]) for card in boards[1]["cards"]])

    def test_search_reads_descriptions_and_comments(self):
        key = self.add(description="Blue tin", type="Epic")
        self.local.comment(key, "Left it in the shed")
        find = lambda text: text if "shed" in text else None
        self.assertEqual([("Epic", key, "Left it in the shed")], [(r["kind"], r["key"], r["snippet"]) for r in self.local.search(find)])


if __name__ == "__main__":
    unittest.main()
