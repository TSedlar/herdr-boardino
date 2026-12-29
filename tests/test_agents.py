import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
from boardino_agents import AGENT_LABEL, WATCH_SECONDS, Agents, launch_argv, next_run

MONDAY_8AM = datetime(2026, 6, 1, 8, 0).timestamp()
HOUR = 3600


class FakeTerminals:
    def __init__(self):
        self.rows = []

    def live(self, label, value):
        return [row for row in self.rows if row["labels"].get(label) == value]

    def start(self, argv, folder, labels):
        address = f"t{len(self.rows) + 1}-{id(argv)}"
        self.rows.append({"address": address, "argv": argv, "folder": folder, "labels": labels,
                          "status": "working", "turn": 0})
        return address

    def turn(self, address):
        return next(row["turn"] for row in self.rows if row["address"] == address)

    def kill(self, address):
        self.rows = [row for row in self.rows if row["address"] != address]

    def finish(self, turn=1):
        for row in self.rows:
            row.update(status="done", turn=turn)


class AgentsTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.now = MONDAY_8AM
        self.items = {}
        self.terminals = FakeTerminals()
        self.agents = Agents(Path(scratch.name) / "agents.json", Path(scratch.name) / "work", self.terminals,
                             clock=lambda: self.now, watchers={"jira": lambda _board: self.watched()})

    def watched(self):
        if isinstance(self.items, Exception):
            raise self.items
        return {key: {"title": f"Title {key}", "status": status} for key, status in self.items.items()}

    def save(self, **changes):
        return self.agents.save({"name": "Triager", "instructions": "You triage.", "task": "Triage new work.", **changes})

    def tick(self, seconds=0):
        self.now += seconds
        return self.agents.tick()["started"]

    def agent(self):
        return self.agents.read()["agents"][0]

    def test_schedules_pick_the_next_local_time(self):
        friday_10am = datetime(2026, 6, 5, 10, 0).timestamp()
        nine = {"time": "09:00"}
        self.assertEqual(MONDAY_8AM + HOUR, next_run({"kind": "daily", **nine}, MONDAY_8AM))
        self.assertEqual(datetime(2026, 6, 6, 9).timestamp(), next_run({"kind": "daily", **nine}, friday_10am))
        self.assertEqual(datetime(2026, 6, 8, 9).timestamp(), next_run({"kind": "weekdays", **nine}, friday_10am))
        self.assertIsNone(next_run({"kind": "off"}, MONDAY_8AM))

    def test_rejects_incomplete_agents(self):
        for changes in ({"name": " "}, {"instructions": ""}, {"engine": "other"}, {"folder": "/no/such/folder"},
                        {"task": "", "schedule": {"kind": "daily", "time": "09:00"}},
                        {"schedule": {"kind": "daily", "time": "25:00"}},
                        {"schedule": {"kind": "interval", "minutes": 1}}, {"trigger": {"kind": "jira-new"}}):
            with self.subTest(changes), self.assertRaises(RuntimeError):
                self.save(**changes)
        self.assertEqual([], self.agents.read()["agents"])

    def test_scheduled_run_starts_once_and_reschedules(self):
        self.save(schedule={"kind": "daily", "time": "09:00"})
        self.assertEqual([], self.tick())
        self.assertEqual(1, len(self.tick(HOUR)))
        self.assertEqual([], self.tick(60))
        self.assertEqual(datetime(2026, 6, 2, 9).timestamp(), self.agent()["nextRunAt"])

    def test_missed_runs_catch_up_once(self):
        self.save(schedule={"kind": "interval", "minutes": 60})
        self.assertEqual(1, len(self.tick(10 * HOUR)))
        self.assertEqual([], self.tick(60))

    def test_busy_agent_waits_then_replaces_its_finished_run(self):
        self.save(schedule={"kind": "interval", "minutes": 60})
        self.tick(HOUR)
        self.assertEqual([], self.tick(HOUR))
        self.terminals.finish()
        self.assertEqual(1, len(self.tick(60)))
        self.assertEqual(1, len(self.terminals.rows))
        self.assertEqual(2, len(self.agents.read()["runs"]))

    def test_keeps_runs_the_person_replied_to(self):
        self.save(schedule={"kind": "interval", "minutes": 60})
        self.tick(HOUR)
        self.terminals.finish(turn=2)
        self.tick(HOUR)
        self.assertEqual(2, len(self.terminals.rows))

    def test_keeps_the_run_on_screen(self):
        self.save(schedule={"kind": "interval", "minutes": 60})
        run_id = self.tick(HOUR)[0]
        self.terminals.finish()
        self.now += HOUR
        self.agents.tick(viewing=run_id)
        self.assertEqual(2, len(self.terminals.rows))

    def test_first_look_is_a_baseline_then_new_items_start_one_run(self):
        self.save(trigger={"kind": "jira-new", "board": "docs"})
        self.items = {"DOC-1": "To do"}
        self.assertEqual([], self.tick())
        self.items = {"DOC-1": "Doing", "DOC-2": "To do", "DOC-3": "To do"}
        self.assertEqual([], self.tick(60))
        self.assertEqual(1, len(self.tick(WATCH_SECONDS)))
        prompt = self.terminals.rows[0]["argv"][-1]
        self.assertIn("DOC-2: Title DOC-2", prompt)
        self.assertIn("DOC-3", prompt)
        self.assertNotIn("DOC-1", prompt)
        self.assertEqual([], self.tick(WATCH_SECONDS))

    def test_status_changes_start_a_run(self):
        self.save(trigger={"kind": "jira-moved", "board": "docs"})
        self.items = {"DOC-1": "To do"}
        self.tick()
        self.items = {"DOC-1": "Review", "DOC-2": "To do"}
        self.tick(WATCH_SECONDS)
        self.assertEqual(["DOC-1 moved from To do to Review: Title DOC-1"], self.agents.read()["runs"][0]["events"])

    def test_events_during_a_run_are_kept(self):
        self.save(trigger={"kind": "jira-new", "board": "docs"})
        self.tick()
        self.items = {"DOC-1": "To do"}
        self.tick(WATCH_SECONDS)
        self.items["DOC-2"] = "To do"
        self.assertEqual([], self.tick(WATCH_SECONDS))
        self.terminals.finish()
        self.assertEqual(1, len(self.tick(WATCH_SECONDS)))
        self.assertEqual(["DOC-2: Title DOC-2"], self.agents.read()["runs"][0]["events"])

    def test_failed_check_is_reported_without_losing_the_baseline(self):
        self.save(trigger={"kind": "jira-new", "board": "docs"})
        self.items = {"DOC-1": "To do"}
        self.tick()
        self.items = RuntimeError("offline")
        self.assertEqual([], self.tick(WATCH_SECONDS))
        self.assertIn("offline", self.agent()["error"])
        self.items = {"DOC-1": "To do"}
        self.assertEqual([], self.tick(WATCH_SECONDS))
        self.assertIsNone(self.agent()["error"])

    def test_paused_agents_do_nothing(self):
        agent = self.save(schedule={"kind": "interval", "minutes": 60})
        self.agents.set_enabled(agent["id"], False)
        self.assertEqual([], self.tick(5 * HOUR))
        self.agents.set_enabled(agent["id"], True)
        self.assertEqual([], self.tick(60))

    def test_ended_chat_resumes_its_session(self):
        run = self.agents.start(self.save()["id"])
        self.assertEqual(run["address"], self.agents.open(run["id"])["address"])
        self.terminals.kill(run["address"])
        self.agents.open(run["id"])
        self.assertEqual(["claude", "--resume", run["sessionId"]], self.terminals.rows[0]["argv"][:3])

    def test_persona_is_a_system_prompt_or_leads_the_first_message(self):
        agent = self.save()
        run = {"name": "Run", "sessionId": "s1"}
        claude = launch_argv(agent, run, "Go.")
        self.assertEqual(["--append-system-prompt", "You triage.", "--", "Go."], claude[-4:])
        self.assertEqual("You triage.\n\n---\n\nGo.", launch_argv({**agent, "engine": "codex"}, run, "Go.")[-1])

    def test_deleting_an_agent_ends_its_chats(self):
        agent = self.save()
        self.agents.start(agent["id"])
        self.agents.delete(agent["id"])
        self.assertEqual([], self.terminals.live(AGENT_LABEL, agent["id"]))
        self.assertEqual({"agents": [], "runs": []}, self.agents.read())


if __name__ == "__main__":
    unittest.main()
