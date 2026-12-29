import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
import boardino_draft


def terminal(status, turn=0, state="live"):
    return {"state": state, "turn": turn, "status": status and {"state": status}}


class DraftTest(unittest.TestCase):
    def wait(self, *states):
        with patch.object(boardino_draft, "_terminal_state", side_effect=states), \
                patch.object(boardino_draft.time, "sleep"):
            return boardino_draft.wait_for_input("t1")

    def test_separates_instructions_without_submitting(self):
        self.assertEqual([b"\x1b[200~Use Boardino.\n\n\x1b[201~", b"\x1b[200~---\n\n\x1b[201~"],
                         boardino_draft.draft_pastes("Use Boardino.\n"))

    def test_rejects_control_characters(self):
        with self.assertRaises(RuntimeError):
            boardino_draft.draft_pastes("bad\x1b[201~")

    def test_waits_through_startup_prompts(self):
        ready = terminal("idle")
        self.assertIs(ready, self.wait(terminal(None), terminal("blocked"), terminal(None), ready))

    def test_leaves_used_or_closed_chats_alone(self):
        self.assertIsNone(self.wait(terminal("blocked"), terminal("idle", turn=1)))
        self.assertIsNone(self.wait(terminal(None, state="finished")))


if __name__ == "__main__":
    unittest.main()
