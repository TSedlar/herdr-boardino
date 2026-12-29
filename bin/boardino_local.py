"""Local boards: items kept on this machine and shown the way Jira issues are."""

import argparse
from datetime import date, datetime, timezone
import json
import re
import uuid

from boardino_store import JsonStore

LANES = {
    "todo": {"name": "To Do", "category": "new"},
    "doing": {"name": "In Progress", "category": "indeterminate"},
    "done": {"name": "Done", "category": "done"},
}
TYPES = ("Task", "Story", "Bug", "Epic")
PRIORITIES = ("Highest", "High", "Medium", "Low", "Lowest")
DEFAULT_LANE = "todo"
DEFAULT_TYPE = "Task"
DEFAULT_PRIORITY = "Medium"
DEFAULT_PREFIX = "LOC"
PREFIX_LENGTH = 3
PREFIX = re.compile(r"[A-Z][A-Z0-9_]{1,9}")
PERSON = "You"
BOARD_KIND = "local"
SEARCH_KINDS = {"Task": "Task", "Epic": "Epic"}


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def key_prefix(name, taken):
    words = re.findall(r"[A-Z0-9]+", name.upper())
    base = "".join(word[0] for word in words) if len(words) > 1 else "".join(words)
    base = base.lstrip("0123456789")[:PREFIX_LENGTH]
    if len(base) < 2:
        base = DEFAULT_PREFIX
    prefix, number = base, 2
    while prefix in taken:
        prefix, number = f"{base}{number}", number + 1
    return prefix


def clean_prefix(value, taken):
    prefix = re.sub(r"-\*?$", "", value.strip()).upper()
    if not PREFIX.fullmatch(prefix):
        raise RuntimeError("A ticket ID needs 2 to 10 letters or digits and starts with a letter, such as DOC.")
    if prefix in taken:
        raise RuntimeError(f"Another board already uses {prefix}.")
    return prefix


def one_line(value, message):
    value = " ".join((value or "").split())
    if not value:
        raise RuntimeError(message)
    return value


def choice(value, options, what):
    match = next((option for option in options if option.lower() == value.strip().lower()), None)
    if not match:
        raise RuntimeError(f"Choose a {what}: {', '.join(options)}.")
    return match


def lane_id(value):
    wanted = value.strip().lower()
    match = next((key for key, lane in LANES.items() if wanted in (key, lane["name"].lower())), None)
    if not match:
        raise RuntimeError(f"Choose a status: {', '.join(lane['name'] for lane in LANES.values())}.")
    return match


def due_date(value):
    if not value.strip():
        return ""
    try:
        return date.fromisoformat(value.strip()).isoformat()
    except ValueError:
        raise RuntimeError("Enter the due date as YYYY-MM-DD.") from None


CLEANERS = {
    "title": lambda value: one_line(value, "Enter a title."),
    "description": str.strip,
    "status": lane_id,
    "type": lambda value: choice(value, TYPES, "type"),
    "priority": lambda value: choice(value, PRIORITIES, "priority"),
    "assignee": lambda value: " ".join(value.split()),
    "due": due_date,
}


class LocalBoards:
    def __init__(self, path, reserved_prefixes=lambda: (), clock=utc_now):
        self.store = JsonStore(path, {"boards": [], "items": [], "counters": {}})
        self.reserved_prefixes = reserved_prefixes
        self.clock = clock

    @staticmethod
    def _item(data, key):
        item = next((item for item in data["items"] if item["key"] == key), None)
        if not item:
            raise RuntimeError(f"{key} is not a local item.")
        return item

    @staticmethod
    def _board(data, wanted):
        text = (wanted or "").lower()
        board = next((board for board in data["boards"]
                      if text in (board["id"].lower(), board["prefix"].lower(), board["name"].lower())), None)
        if not board:
            raise RuntimeError("That local board no longer exists.")
        return board

    def has(self, key):
        return any(item["key"] == key for item in self.store.read()["items"])

    def boards(self):
        data = self.store.read()
        return [{"id": board["id"], "name": board["name"], "project": board["prefix"], "kind": BOARD_KIND,
                 "cards": [self._card(item) for item in data["items"] if item["boardId"] == board["id"]]}
                for board in data["boards"]]

    @staticmethod
    def _card(item):
        lane = LANES[item["status"]]
        return {"key": item["key"], "title": item["title"], "lane": item["status"], "status": lane["name"],
                "category": lane["category"], "assignee": item["assignee"] or "Unassigned",
                "priority": item["priority"], "type": item["type"], "updated": item["updated"],
                "localBoardId": item["boardId"]}

    def view(self, key):
        """The item in the shape `acli jira workitem view` returns."""
        data = self.store.read()
        item = self._item(data, key)
        lane = LANES[item["status"]]
        return {
            "key": key, "url": None, "local": True, "board": self._board(data, item["boardId"])["name"],
            "fields": {
                "summary": item["title"], "description": item["description"],
                "status": {"name": lane["name"], "statusCategory": {"key": lane["category"]}},
                "assignee": {"displayName": item["assignee"]} if item["assignee"] else None,
                "reporter": {"displayName": item["reporter"]},
                "priority": {"name": item["priority"]}, "issuetype": {"name": item["type"]},
                "created": item["created"], "updated": item["updated"], "duedate": item["due"] or None,
                "comment": {"comments": [{"author": {"displayName": comment["author"]}, "body": comment["body"],
                                          "created": comment["created"]} for comment in item["comments"]]},
            },
        }

    @staticmethod
    def _board_name(name, others):
        name = one_line(name, "Enter a board name.")
        if any(board["name"].lower() == name.lower() for board in others):
            raise RuntimeError("A local board already has that name.")
        return name

    def _taken(self, others):
        return {board["prefix"] for board in others} | {str(prefix).upper() for prefix in self.reserved_prefixes()}

    def _add_board(self, data, name, board_id, prefix=None):
        name = self._board_name(name, data["boards"])
        taken = self._taken(data["boards"])
        prefix = clean_prefix(prefix, taken) if (prefix or "").strip() else key_prefix(name, taken)
        board = {"id": board_id, "name": name, "prefix": prefix}
        data["boards"].append(board)
        return board

    def _add_item(self, data, board, values, author):
        # Numbers are never reused, so a new item can't inherit a deleted one's chats and artifacts.
        number = data["counters"].get(board["prefix"], 0) + 1
        data["counters"][board["prefix"]] = number
        now = self.clock()
        item = {"key": f"{board['prefix']}-{number}", "boardId": board["id"], "description": "", "status": DEFAULT_LANE,
                "type": DEFAULT_TYPE, "priority": DEFAULT_PRIORITY, "assignee": "", "due": "", "reporter": author or PERSON,
                "comments": [], "created": now, "updated": now, "title": CLEANERS["title"](values.get("title")),
                **self._clean(values)}
        data["items"].append(item)
        return item

    @staticmethod
    def _clean(values):
        return {field: CLEANERS[field](value) for field, value in values.items() if value is not None}

    def create_board(self, name, prefix=None):
        with self.store.change() as data:
            return self._add_board(data, name, f"local-{uuid.uuid4().hex[:12]}", prefix)["id"]

    def update_board(self, board_id, name=None, prefix=None):
        """Change a board's name or ticket ID. Returns the item keys that changed, old to new."""
        with self.store.change() as data:
            board = self._board(data, board_id)
            others = [other for other in data["boards"] if other is not board]
            if name is not None:
                board["name"] = self._board_name(name, others)
            old = board["prefix"]
            if prefix is None or (new := clean_prefix(prefix, self._taken(others))) == old:
                return {}
            board["prefix"] = new
            counters = data["counters"]
            counters[new] = max(counters.get(new, 0), counters.get(old, 0))
            renamed = {}
            for item in data["items"]:
                if item["boardId"] == board["id"]:
                    key = f"{new}-{item['key'].rsplit('-', 1)[1]}"
                    renamed[item["key"]] = key
                    item["key"] = key
            return renamed

    def delete_board(self, board_id):
        with self.store.change() as data:
            board = self._board(data, board_id)
            data["boards"].remove(board)
            data["items"] = [item for item in data["items"] if item["boardId"] != board["id"]]

    def import_boards(self, boards):
        """Adopt boards an older Boardino kept in the app's own state."""
        with self.store.change() as data:
            known = {board["id"] for board in data["boards"]}
            for old in boards:
                if old["id"] in known:
                    continue
                names = {board["name"].lower() for board in data["boards"]}
                name, number = old["name"], 2
                while name.lower() in names:
                    name, number = f"{old['name']} {number}", number + 1
                board = self._add_board(data, name, old["id"], old.get("prefix"))
                for card in old.get("cards", []):
                    self._add_item(data, board, {"title": card["title"], "status": card["lane"]}, None)

    def create_item(self, board_id, values, author=None):
        with self.store.change() as data:
            return self._add_item(data, self._board(data, board_id), values, author)["key"]

    def update_item(self, key, values):
        with self.store.change() as data:
            self._item(data, key).update(self._clean(values), updated=self.clock())

    def comment(self, key, body, author=None):
        body = (body or "").strip()
        if not body:
            raise RuntimeError("Write a comment first.")
        with self.store.change() as data:
            item = self._item(data, key)
            item["updated"] = self.clock()
            item["comments"].append({"author": author or PERSON, "body": body, "created": item["updated"]})

    def delete_item(self, key):
        with self.store.change() as data:
            data["items"].remove(self._item(data, key))

    def search(self, find):
        data = self.store.read()
        names = {board["id"]: board["name"] for board in data["boards"]}
        rows = []
        for item in data["items"]:
            texts = [f"{item['key']} {item['title']}", item["description"],
                     *(comment["body"] for comment in item["comments"]), names[item["boardId"]]]
            hit = next((part for text in texts if (part := find(text)) is not None), None)
            if hit is not None:
                rows.append({"kind": SEARCH_KINDS.get(item["type"], "Ticket"), "id": item["key"], "key": item["key"],
                             "title": item["title"], "boardId": item["boardId"], "boardName": names[item["boardId"]],
                             "url": None, "snippet": hit})
        return rows


def main(argv, local, rename_links):
    parser = argparse.ArgumentParser(prog="boardino")
    parser.add_argument("subject", choices=("board", "item"))
    parser.add_argument("action", choices=("list", "create", "update", "delete", "import"))
    for option in ("--board", "--key", "--name", "--prefix", "--agent", "--body", *(f"--{field}" for field in CLEANERS)):
        parser.add_argument(option)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    values = {field: getattr(args, field) for field in CLEANERS}
    actions = {
        ("board", "list"): lambda: None,
        ("board", "create"): lambda: {"id": local.create_board(args.name, args.prefix)},
        ("board", "update"): lambda: rename_links(local.update_board(args.board, args.name, args.prefix)),
        ("board", "delete"): lambda: local.delete_board(args.board),
        ("board", "import"): lambda: local.import_boards(json.loads(args.body or "[]")),
        ("item", "create"): lambda: {"key": local.create_item(args.board, values, args.agent)},
        ("item", "update"): lambda: local.update_item(args.key, values),
        ("item", "delete"): lambda: local.delete_item(args.key),
    }
    if (args.subject, args.action) not in actions:
        parser.error(f"{args.subject} does not support {args.action}")
    result = actions[args.subject, args.action]() or {}
    print(json.dumps({**result, "boards": local.boards()}))
