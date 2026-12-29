// Native Boardino side-panel details for a Jira or local card selected from the board strip.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, TextareaState, Textarea } from "gpui-base";
import { exec, home, openOverlay, setShared, shared, run, spaces, theme } from "herdr";

const BIN = () => `${home()}/.config/boardino/bin/boardino`;
const POLL_MS = 500;
const ISSUE_CACHE_KEY = "boardino.issueCache";
const MAX_ISSUE_CACHE = 40;
const LOCAL_BOARDS = "boardino.localBoards";
const STATUSES = ["To Do", "In Progress", "Done"];
const TYPES = ["Task", "Story", "Bug", "Epic"];
const PRIORITIES = ["Highest", "High", "Medium", "Low", "Lowest"];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function localCard(key) {
  return shared(LOCAL_BOARDS)?.boards.flatMap((board) => board.cards).find((card) => card.key === key);
}

async function callLocal(args) {
  const result = await exec(BIN(), ["item", ...args, "--json"], { timeout: 30000 });
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().replace(/^boardino: /, ""));
  const state = shared(LOCAL_BOARDS);
  setShared(LOCAL_BOARDS, { ...state, boards: JSON.parse(result.stdout).boards, revision: state.revision + 1 });
}

function readIssueCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(ISSUE_CACHE_KEY) ?? "{}");
    return new Map(Object.entries(raw).filter(([, entry]) => entry?.data));
  } catch {
    return new Map();
  }
}

function writeIssueCache(cache) {
  try {
    const entries = [...cache.entries()]
      .sort(([, a], [, b]) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))
      .slice(0, MAX_ISSUE_CACHE);
    localStorage.setItem(ISSUE_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function adfText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(adfText).join("");
  if (node.type === "hardBreak") return "\n";
  const text = node.text ?? "";
  const content = adfText(node.content ?? []);
  if (["paragraph", "heading", "listItem", "blockquote", "codeBlock"].includes(node.type)) {
    return `${text}${content}\n`;
  }
  if (["bulletList", "orderedList"].includes(node.type)) return `${text}${content}\n`;
  return `${text}${content}`;
}

function cleanText(value) {
  return adfText(value).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function when(iso) {
  if (!iso) return "";
  const date = new Date(DATE_ONLY.test(iso) ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function statusColor(t, status) {
  const key = status?.statusCategory?.key;
  if (key === "done") return t.ansi2;
  if (key === "indeterminate") return t.ansi3;
  return t.accent;
}

export default class JiraIssuePane extends View {
  init(_props, cx) {
    this.key = null;
    this.data = null;
    this.issueCache = readIssueCache();
    this.inflight = new Set();
    this.error = null;
    this.loading = false;
    this.commentBox = TextareaState.new({ placeholder: "Write a comment…", rows: 3 });
    this.commenting = false;
    this.commentNote = null;
    this.sync(cx);
    cx.timer.every(POLL_MS, (cx) => this.sync(cx));
  }

  sync(cx) {
    const selected = shared("jira.issue");
    const key = typeof selected === "string" ? selected : selected?.key ?? null;
    if (key === this.key) {
      const updated = localCard(key)?.updated;
      if (this.data?.local && updated && updated !== this.data.fields.updated) this.load(key, cx);
      return;
    }
    this.key = key;
    this.form = null;
    this.localError = null;
    this.confirmingDelete = false;
    this.data = this.issueCache.get(key)?.data ?? null;
    this.error = null;
    this.loading = !this.data;
    if (key) this.load(key, cx);
    cx.notify();
  }

  load(key, cx) {
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    if (this.key === key && !this.data) this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["view", "--key", key, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        if (this.key !== key) return;
        this.data = JSON.parse(result.stdout);
        this.issueCache.set(key, { data: this.data, fetchedAt: Date.now() });
        writeIssueCache(this.issueCache);
        this.error = null;
      } catch (e) {
        if (this.key === key) this.error = String(e?.message ?? e) || "Could not load this item";
      } finally {
        this.inflight.delete(key);
        if (this.key === key) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  close() {
    run("layout.hide", { id: "panel" });
  }

  openDashboard() {
    const space = spaces().find((item) => item.active);
    if (!space || !this.key) return;
    const name = `${this.key} Dashboard`;
    const existing = space.tabs.find((tab) => tab.name === name);
    if (existing) return run("tab.select", { id: existing.id });
    const selected = shared("jira.issue");
    const url = this.data?.url ?? (selected?.key === this.key ? selected.url : null);
    run("tab.new", { space: space.id, name, mod: "boardino-dashboard",
      props: { key: this.key, title: this.data?.fields?.summary ?? this.key, url } });
  }

  postComment(cx) {
    const body = this.commentBox.value().trim();
    if (!body || !this.key || this.commenting) {
      if (!body) { this.commentNote = "Write a comment first."; cx.notify(); }
      return;
    }
    const key = this.key;
    this.commenting = true;
    this.commentNote = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["comment", "--key", key, `--body=${body}`], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.commentBox.set_value("");
        this.commentNote = "Comment posted.";
        this.load(key, cx);
      } catch (e) {
        this.commentNote = String(e?.message ?? e) || "Comment failed";
      } finally {
        this.commenting = false;
        cx.notify();
      }
    });
  }

  changeLocal(args, cx, done) {
    if (this.saving) return;
    const key = this.key;
    this.saving = true;
    this.localError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await callLocal(args);
        done?.();
        if (this.key === key && args[0] !== "delete") this.load(key, cx);
      } catch (error) {
        this.localError = String(error?.message ?? error);
      }
      this.saving = false;
      cx.notify();
    });
  }

  startEditing(cx) {
    const f = this.data.fields;
    this.localError = null;
    this.saved = {
      title: f.summary, description: cleanText(f.description), assignee: f.assignee?.displayName ?? "",
      due: f.duedate ?? "", type: f.issuetype.name, priority: f.priority.name,
    };
    this.form = {
      title: InputState.new({ value: this.saved.title }),
      description: TextareaState.new({ value: this.saved.description, placeholder: "What needs to happen, and why?", rows: 10 }),
      assignee: InputState.new({ value: this.saved.assignee, placeholder: "Unassigned" }),
      due: InputState.new({ value: this.saved.due, placeholder: "YYYY-MM-DD" }),
      type: this.saved.type, priority: this.saved.priority,
    };
    this.form.title.focus();
    cx.notify();
  }

  saveEdits(cx) {
    const { form, saved } = this;
    const values = { ...form };
    for (const field of ["title", "description", "assignee", "due"]) values[field] = form[field].value();
    const changed = Object.keys(saved).filter((field) => values[field] !== saved[field]);
    const close = () => { this.form = null; };
    if (!changed.length) {
      close();
      cx.notify();
      return;
    }
    this.changeLocal(["update", "--key", this.key, ...changed.map((field) => `--${field}=${values[field]}`)], cx, () => {
      if (changed.includes("title")) setShared("jira.issue", { key: this.key, title: values.title.trim() });
      close();
    });
  }

  deleteItem(cx) {
    if (!this.confirmingDelete) {
      this.confirmingDelete = true;
      cx.notify();
      return;
    }
    const key = this.key;
    this.changeLocal(["delete", "--key", key], cx, () => {
      this.issueCache.delete(key);
      writeIssueCache(this.issueCache);
      setShared("jira.issue", null);
      this.close();
    });
  }

  chips(t, id, options, selected, onPick) {
    return h_flex().gap(5).flex_wrap().children(options.map((option) => {
      const active = option === selected;
      return div().id(`boardino-item-${id}-${option}`).h(24).px(8).rounded(5).flex().items_center().text_size(11).border_1()
        .border_color(active ? t.accent : t.border).bg(active ? t.selected : t.background).text_color(active ? t.foreground : t.muted)
        .cursor_pointer().hover((el) => el.bg(t.hover)).on_click((_e, cx) => onPick(option, cx)).child(option);
    }));
  }

  editor(t) {
    const { form } = this;
    const field = (label, control) => v_flex().gap(5).flex_none()
      .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(label)).child(control);
    const input = (state) => Input.new(state).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12);
    const pick = (name) => (value, cx) => { form[name] = value; cx.notify(); };
    return v_flex().gap(13)
      .child(field("TITLE", input(form.title)))
      .child(field("DESCRIPTION", div().h(150).p(7).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Textarea.new(form.description).size_full())))
      .child(field("TYPE", this.chips(t, "type", TYPES, form.type, pick("type"))))
      .child(field("PRIORITY", this.chips(t, "priority", PRIORITIES, form.priority, pick("priority"))))
      .child(field("ASSIGNEE", input(form.assignee)))
      .child(field("DUE", input(form.due)));
  }

  editorActions(t) {
    return v_flex().flex_none().px(14).py(9).gap(7).border_t(1).border_color(t.border)
      .when(Boolean(this.localError), (el) => el.child(this.localErrorText(t)))
      .child(h_flex().gap(7)
        .child(this.button(t, "boardino-item-save", this.saving ? "Saving…" : "Save", (_e, cx) => this.saveEdits(cx)))
        .child(this.button(t, "boardino-item-cancel", "Cancel", (_e, cx) => {
          this.form = null;
          this.localError = null;
          this.confirmingDelete = false;
          cx.notify();
        }))
        .child(div().flex_1())
        .child(this.button(t, "boardino-item-delete", this.confirmingDelete ? "Confirm delete" : "Delete", (_e, cx) => this.deleteItem(cx))));
  }

  localErrorText(t) {
    return div().text_size(11.5).text_color(t.blocked).whitespace_normal().child(this.localError);
  }

  button(t, id, label, onClick) {
    return div().id(id).h(26).px(8).rounded(5).border_1().border_color(t.border).bg(t.raised)
      .text_size(11).text_color(t.muted).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  }

  headerAction(t, id, label, onClick, icon) {
    return h_flex().id(id).h(31).px(6).gap(5).items_center().flex_none().rounded(6)
      .text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
      .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none().text_color(t.accent)))
      .child(label);
  }

  openChat(key, title) {
    openOverlay({
      mod: "boardino-dashboard", kind: "popup", width: 320,
      props: { key, title, nativeRail: true, quickChatMenu: true },
    });
  }

  section(t, title, body) {
    return v_flex().gap(5).pb(12).border_b(1).border_color(t.border)
      .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(title))
      .child(body);
  }

  meta(t, label, value) {
    return h_flex().gap(8).items_center()
      .child(div().w(72).flex_none().text_size(10.5).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(value || "—"));
  }

  comment(t, comment, index) {
    const author = comment.author?.displayName ?? "Unknown";
    const body = cleanText(comment.body) || "No comment text.";
    return v_flex().id(`jira-comment-${index}`).gap(5).pb(10).border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(11.5).font_medium().text_color(t.foreground).child(author))
        .child(div().text_size(10).text_color(t.dim).child(when(comment.created))))
      .child(div().text_size(11.5).line_height("17px").text_color(t.muted).whitespace_normal().child(body));
  }

  commentComposer(t) {
    return v_flex().gap(7).pt(2)
      .child(div().h(84).rounded(7).border_1().border_color(t.input).bg(t.background).p(7).text_size(12).text_color(t.foreground)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Textarea.new(this.commentBox).size_full()))
      .child(h_flex().gap(7).items_center()
        .child(div().flex_1().min_w(0).text_size(10).text_color(this.commentNote && !/posted/i.test(this.commentNote) ? t.blocked : t.dim)
          .child(this.commenting ? "Posting…" : this.commentNote ?? (this.data?.local ? "Stored on this Herdr host." : "Visible to people with access to this Jira issue.")))
        .child(this.button(t, "jira-comment", this.commenting ? "Posting…" : "Comment", (_e, cx) => this.postComment(cx))));
  }

  render(_cx) {
    const t = theme();
    const selected = shared("jira.issue");
    const key = this.key ?? (typeof selected === "string" ? selected : selected?.key);
    if (!key) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().text_size(12).text_color(t.dim)
        .child("Select an item to view its details.");
    }
    if (!this.data) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().text_size(12)
        .text_color(this.error ? t.blocked : t.dim).child(this.error ?? (this.loading ? "Loading item…" : "No item data"));
    }

    const d = this.data;
    const f = d.fields ?? {};
    const title = f.summary ?? selected?.title ?? key;
    const url = d.url ?? selected?.url;
    const comments = f.comment?.comments ?? [];
    const description = cleanText(f.description);
    const status = f.status?.name ?? "Unknown";
    const color = statusColor(t, f.status);

    return v_flex().id("boardino-issue-pane").size_full().min_h(0).bg(t.background)
      .child(h_flex().min_h(42).px(12).py(5).gap(8).items_center().justify_between().flex_wrap().flex_none().border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center().flex_none()
          .child(svg("mods/boardino-tabs/square-kanban.svg").size(13).flex_none().text_color(t.accent))
          .child(v_flex().flex_none()
            .child(div().text_size(10).font_semibold().text_color(t.muted).child(d.local ? "LOCAL ITEM" : "JIRA ITEM"))
            .child(div().text_size(10.5).text_color(t.dim).child(d.local ? `${key} · ${d.board}` : d.key ?? key))))
        .child(h_flex().ml_auto().gap(3).items_center().flex_none()
          .child(this.headerAction(t, "boardino-dashboard", "Open Dashboard", () => this.openDashboard(), "mods/boardino-tabs/square-kanban.svg"))
          .child(this.headerAction(t, "boardino-issue-chat", "Chat", () => this.openChat(key, title), "mods/workspace-chrome/terminal.svg"))
          .when(Boolean(d.local) && !this.form, (el) => el.child(this.headerAction(t, "boardino-item-edit", "Edit", (_e, cx) => this.startEditing(cx), "mods/workspace-chrome/square-pen.svg")))
          .when(Boolean(url), (el) => el.child(this.headerAction(t, "jira-open", "Open in Jira ↗", () => exec("open", [url]))))
          .child(this.button(t, "jira-close", "×", () => this.close()))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always").px(14).py(16).gap(14)
        .when(Boolean(this.localError) && !this.form, (el) => el.child(this.localErrorText(t)))
        .children(this.form ? [this.editor(t)] : this.details(t, { title, status, color, description, comments })))
      .when(Boolean(this.form), (el) => el.child(this.editorActions(t)));
  }

  details(t, { title, status, color, description, comments }) {
    const f = this.data.fields;
    return [
      div().text_size(18).line_height("23px").text_color(t.foreground).whitespace_normal().child(title),
      h_flex().gap(7).items_center()
        .child(this.data.local
          ? this.chips(t, "status", STATUSES, status, (value, cx) => {
            if (value !== status) this.changeLocal(["update", "--key", this.key, "--status", value], cx);
          })
          : div().px(8).h(22).rounded(11).bg(color + "2e").text_size(10.5).font_medium().text_color(color).flex().items_center().child(status))
        .child(div().text_size(10.5).text_color(t.dim).child(f.issuetype?.name ?? "")),
      v_flex().gap(6)
        .child(this.meta(t, "Assignee", f.assignee?.displayName))
        .child(this.meta(t, "Reporter", f.reporter?.displayName))
        .child(this.meta(t, "Priority", f.priority?.name))
        .child(this.meta(t, "Due", when(f.duedate)))
        .child(this.meta(t, "Updated", when(f.updated))),
      this.section(t, "DESCRIPTION", div().text_size(11.5).line_height("17px").text_color(t.foreground).whitespace_normal().child(description || "No description.")),
      this.section(t, `COMMENTS · ${comments.length}`, comments.length
        ? v_flex().gap(10).children(comments.map((comment, i) => this.comment(t, comment, i)))
        : div().text_size(11.5).text_color(t.dim).child("No comments.")),
      this.commentComposer(t),
    ];
  }
}
