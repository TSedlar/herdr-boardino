// Native Boardino side-panel details for a Jira card selected from the board strip.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, home, openOverlay, shared, run, spaces, theme } from "herdr";

const BIN = () => `${home()}/.claude/herdr/bin/boardino`;
const POLL_MS = 500;
const ISSUE_CACHE_KEY = "boardino.issueCache";
const MAX_ISSUE_CACHE = 40;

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
  const date = new Date(iso);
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
    this.commentBox = TextareaState.new({ placeholder: "Write a Jira comment…", rows: 3 });
    this.commenting = false;
    this.commentNote = null;
    this.sync(cx);
    cx.timer.every(POLL_MS, (cx) => this.sync(cx));
  }

  sync(cx) {
    const selected = shared("jira.issue");
    const key = typeof selected === "string" ? selected : selected?.key ?? null;
    if (key === this.key) return;
    this.key = key;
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
        if (this.key === key) this.error = String(e?.message ?? e) || "Jira lookup failed";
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
    run("tab.new", { space: space.id, name, mod: "boardino-dashboard", props: { key: this.key, title: this.data?.fields?.summary ?? this.key } });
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
        const result = await exec(BIN(), ["comment", "--key", key, "--body", body], { timeout: 120000 });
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

  button(t, id, label, onClick) {
    return div().id(id).h(26).px(8).rounded(5).border_1().border_color(t.border).bg(t.raised)
      .text_size(11).text_color(t.muted).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  }

  headerAction(t, id, label, onClick, icon, onMenu) {
    return h_flex().id(id).h(31).px(6).gap(5).items_center().flex_none().rounded(6)
      .text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
      .when(Boolean(onMenu), (el) => el.on_mouse_down("right", onMenu))
      .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none().text_color(t.accent)))
      .child(label);
  }

  openChat(key, title, choosePlacement = false) {
    openOverlay({
      mod: "boardino-dashboard", kind: "popup", width: choosePlacement ? 240 : 320,
      props: { key, title, nativeRail: true, quickChatMenu: true, choosePlacement },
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
          .child(this.commenting ? "Posting…" : this.commentNote ?? "Visible to people with access to this Jira issue."))
        .child(this.button(t, "jira-comment", this.commenting ? "Posting…" : "Comment", (_e, cx) => this.postComment(cx))));
  }

  render(_cx) {
    const t = theme();
    const selected = shared("jira.issue");
    const key = this.key ?? (typeof selected === "string" ? selected : selected?.key);
    if (!key) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().text_size(12).text_color(t.dim)
        .child("Select a Jira item to view its details.");
    }
    if (!this.data) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().text_size(12)
        .text_color(this.error ? t.blocked : t.dim).child(this.error ?? (this.loading ? "Loading Jira item…" : "No Jira data"));
    }

    const d = this.data;
    const f = d.fields ?? {};
    const title = f.summary ?? selected?.title ?? key;
    const url = `https://example.atlassian.net/browse/${d.key ?? key}`;
    const comments = f.comment?.comments ?? [];
    const description = cleanText(f.description);
    const status = f.status?.name ?? "Unknown";
    const color = statusColor(t, f.status);

    return v_flex().id("boardino-issue-pane").size_full().min_h(0).bg(t.background)
      .child(h_flex().min_h(42).px(12).py(5).gap(8).items_center().justify_between().flex_wrap().flex_none().border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center().flex_none()
          .child(svg("mods/strip-tabs/square-kanban.svg").size(13).flex_none().text_color(t.accent))
          .child(v_flex().flex_none()
            .child(div().text_size(10).font_semibold().text_color(t.muted).child("JIRA ITEM"))
            .child(div().text_size(10.5).text_color(t.dim).child(d.key ?? key))))
        .child(h_flex().ml_auto().gap(3).items_center().flex_none()
          .child(this.headerAction(t, "boardino-dashboard", "Open Dashboard", () => this.openDashboard(), "mods/strip-tabs/square-kanban.svg"))
          .child(this.headerAction(t, "boardino-issue-chat", "Chat", () => this.openChat(key, title), "mods/workspace-chrome/terminal.svg",
            (_event, cx) => {
              cx.stop_propagation();
              this.openChat(key, title, true);
            }))
          .child(this.headerAction(t, "jira-open", "Open in Jira ↗", () => exec("open", [url])))
          .child(this.button(t, "jira-close", "×", () => this.close()))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always").px(14).py(16).gap(14)
        .child(div().text_size(18).line_height("23px").text_color(t.foreground).whitespace_normal().child(title))
        .child(h_flex().gap(7).items_center()
          .child(div().px(8).h(22).rounded(11).bg(color + "2e").text_size(10.5).font_medium().text_color(color).flex().items_center().child(status))
          .child(div().text_size(10.5).text_color(t.dim).child(f.issuetype?.name ?? "")))
        .child(v_flex().gap(6)
          .child(this.meta(t, "Assignee", f.assignee?.displayName))
          .child(this.meta(t, "Reporter", f.reporter?.displayName))
          .child(this.meta(t, "Priority", f.priority?.name))
          .child(this.meta(t, "Due", when(f.duedate)))
          .child(this.meta(t, "Updated", when(f.updated))))
        .child(this.section(t, "DESCRIPTION", div().text_size(11.5).line_height("17px").text_color(t.foreground).whitespace_normal().child(description || "No description.")))
        .child(this.section(t, `COMMENTS · ${comments.length}`, comments.length
          ? v_flex().gap(10).children(comments.map((comment, i) => this.comment(t, comment, i)))
          : div().text_size(11.5).text_color(t.dim).child("No comments.")))
        .child(this.commentComposer(t)));
  }
}
