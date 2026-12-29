"""JSON state shared by several short-lived helper processes."""

from contextlib import contextmanager
import copy
import fcntl
import json
import os
from pathlib import Path


class JsonStore:
    def __init__(self, path, empty):
        self.path = Path(path)
        self.empty = empty

    def read(self):
        if not self.path.exists():
            return copy.deepcopy(self.empty)
        try:
            return json.loads(self.path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            raise RuntimeError(f"invalid {self.path}: {exc}") from exc

    @contextmanager
    def lock(self, name, wait=True):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path.with_suffix(f".{name}.lock"), "w") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
            except BlockingIOError:
                yield False
                return
            yield True

    @contextmanager
    def change(self):
        with self.lock("write"):
            data = self.read()
            yield data
            temporary = self.path.with_suffix(".tmp")
            temporary.write_text(json.dumps(data, indent=2) + "\n")
            os.replace(temporary, self.path)
