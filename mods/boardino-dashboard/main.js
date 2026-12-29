// Rich Herdr tab for the work around one Jira item: agent chats and Jira artifacts.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, exec, hc, home, knownAgents, notify, openOverlay, panes, props, run, setShared, settings, shared, spaces, terminals, theme } from "herdr";

const BIN = () => `${home()}/.config/boardino/bin/boardino`;
const REFRESH_MS = 5000;
const DASHBOARD_CACHE_KEY = "boardino.dashboardCache";
const MAX_DASHBOARD_CACHE = 40;
const OPEN_ARTIFACTS = "boardino.openArtifacts";
const ARTIFACT_SECTION = "artifact:";
const RIGHT_CHATS = "boardino.rightChats";
const QUICK_CHAT = "boardino.quickChat";
const QUICK_CHAT_DESTINATION = "boardino.quickChatDestination";
const QUICK_CHAT_SWITCH_DASHBOARD = "boardino.quickChatSwitchDashboard";
const QUICK_CHAT_LABELS = { jira: "Open to the side", dashboard: "Open in Dashboard" };
const CLOSED_CHATS = "boardino.closedChatTabs";
const CHAT_PANES = "boardino.chatPanes";
const CHAT_SURFACES = { dashboard: "boardino.nativeChat", jira: "boardino.jiraChat" };
const CHAT_REQUESTS = { dashboard: "boardino.chatRequest", jira: "boardino.jiraChatRequest" };
const GITHUB_ISSUE = "boardino.githubIssue";
const PR_CACHE = new Map();
const RENDER_TIMEOUT_MS = 60000;
const pendingChatTerminals = new Map();
const resolvedChatTerminals = new Map();
const recoveringRestoredChats = new Set();
const DASHBOARD_TERMINAL = { key: "terminal", name: "Terminal" };
const FALLBACK_AGENT_RUNS = {
  claude: ["claude"],
  codex: ["codex", "--no-daemon"],
  pi: ["pi"],
  opencode: ["opencode"],
  cursor: ["agent"],
  copilot: ["copilot"],
  gemini: ["gemini"],
  grok: ["grok"],
  antigravity: ["agy"],
};

function normalizedAgentKey(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function parseJson(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  for (const line of text.split(/\r?\n/).reverse()) {
    try { return JSON.parse(line); } catch {}
  }
  return null;
}

function terminalAddress(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const address = terminalAddress(item);
      if (address) return address;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  for (const key of ["address", "terminal", "id"]) {
    const address = terminalAddress(value[key]);
    if (address) return address;
  }
  for (const key of ["result", "terminal", "terminals", "items", "data"]) {
    const address = terminalAddress(value[key]);
    if (address) return address;
  }
  return null;
}

function terminalList(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["terminals", "items", "data", "result"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function paneCount(node) {
  return node?.children?.reduce((total, child) => total + paneCount(child), 0) ?? 1;
}

function terminalResumes(terminal, resumeId) {
  const words = (terminal.argv ?? []).flatMap((arg) => String(arg).split(/[\s'"]+/));
  return words.some((word, index) =>
    (word === "resume" || word === "--resume" || word === "--session-id") && words[index + 1] === resumeId
    || word === `--resume=${resumeId}` || word === `--session-id=${resumeId}`);
}

function isRecoveredShell(terminal) {
  const [program = "", ...args] = terminal?.argv ?? [];
  const shell = program.split(/[\\/]/).at(-1).replace(/\.exe$/i, "");
  const shellCommand = args.some((arg) => !arg.startsWith("-") || /^-[^-]*c|^--command/.test(arg));
  return /^(?:bash|sh|zsh|fish|dash|pwsh|powershell|cmd)$/i.test(shell)
    && !shellCommand && !terminal.reported && !terminal.report && !terminal.status;
}

function meaningfulChatTitle(value, chat, program) {
  if (typeof value !== "string") return null;
  const title = value.replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
  const generic = [chat.name, chat.agent, chat.agentKey, program?.name, program?.key, "bash", "shell", "terminal", "wsl"];
  if (!title || /^[~/]|^[A-Za-z]:\\|^[^\s]+@[^\s]+/.test(title)
      || generic.some((name) => name?.toLowerCase() === title.toLowerCase())) return null;
  return title;
}


function readDashboardCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(DASHBOARD_CACHE_KEY) ?? "{}");
    return new Map(Object.entries(raw).filter(([, entry]) => entry && typeof entry === "object"));
  } catch {
    return new Map();
  }
}

function writeDashboardCache(cache) {
  try {
    const entries = [...cache.entries()]
      .sort(([, a], [, b]) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))
      .slice(0, MAX_DASHBOARD_CACHE);
    localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function when(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function isLocalItem(key) {
  return Boolean(shared("boardino.localBoards")?.boards.some((board) => board.cards.some((card) => card.key === key)));
}

function itemIntroduction(key, title, agentName) {
  if (!isLocalItem(key)) return `We are working on Jira ${key}: ${title}.`;
  const command = "~/.config/boardino/bin/boardino";
  return `We are working on ${key}: ${title}. It is a local Boardino item, not a Jira issue. Read it with: ${command} view --key ${key}. Comment on it with: ${command} comment --key ${key} --agent "${agentName}" --body "...". When asked to move it, use: ${command} transition --key ${key} --status "To Do|In Progress|Done".`;
}

export default class JiraDashboard extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.key = this.p.key;
    if (this.p.githubPane) {
      const cached = PR_CACHE.get(this.key);
      this.prData = cached?.data ?? null;
      if (!cached || Date.now() - cached.at > 60000) this.loadPullRequests(cx);
      return;
    }
    this.dashboardSpaceId = spaces().find((item) => item.active)?.id ?? null;
    if (this.p.newSessionMenu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      const machine = spaces().find((space) => space.id === this.dashboardSpaceId)?.machine;
      this.agents = shared("new-menu.agents")?.[machine ?? ""] ?? [];
      cx.spawn(async (cx) => {
        try {
          this.agents = await knownAgents({ on: machine });
        } catch {
          this.agentMenuError = true;
        }
        cx.notify();
      });
      return;
    }
    if (this.p.chatMenu) {
      this.agents = (shared("new-menu.agents")?.[spaces().find((space) => space.active)?.machine ?? ""] ?? []);
      return;
    }
    this.chatTerminalError = null;
    this.dashboardCache = readDashboardCache();
    const cached = this.dashboardCache.get(this.key) ?? {};
    this.data = cached.data ?? null;
    this.artifacts = cached.artifacts ?? [];
    this.error = null;
    this.artifactError = null;
    this.sectionId = this.p.nativeRail ? "chats" : "overview";
    this.selectedChatId = this.p.chatId ?? null;
    this.page = null;
    this.pageError = null;
    this.pageRequest = null;
    this.pageLoading = false;
    this.pageWidth = 0;
    this.localActions = cached.localActions ?? [];
    this.notice = null;
    this.chatRecords = cached.chats ?? [];
    this.chatTitles = { ...cached.chatTitles };
    this.chatLoading = false;
    this.artifactLoading = false;
    this.actionLoading = false;
    this.resumeDiscovering = new Set();
    this.creatingChatNames = new Set();
    const machine = spaces().find((space) => space.id === this.dashboardSpaceId)?.machine;
    this.agents = (shared("new-menu.agents")?.[machine ?? ""] ?? []).filter((agent) => agent.installed);
    this.loading = !this.data;
    if (this.p.quickChatMenu) {
      this.quickChatSurface = shared(QUICK_CHAT_DESTINATION) === "dashboard" ? "dashboard" : "jira";
      this.quickChatSwitchDashboard = shared(QUICK_CHAT_SWITCH_DASHBOARD) === true;
      this.quickChatOwner = spaces().find((space) => space.active)?.tabs.find((tab) => tab.active)?.id;
      this.quickChatBusy = false;
      this.quickChatDropdown = false;
      this.loadChats(cx);
      cx.spawn(async (cx) => {
        try {
          this.agents = (await knownAgents({ on: machine })).filter((agent) => agent.installed);
        } catch (error) {
          this.notice = String(error?.message ?? error);
        }
        cx.notify();
      });
      return;
    }
    if (!this.p.jiraRail) cx.timer.every(200, (cx) => this.openQueuedChat(cx));
    if (this.p.nativeRail) {
      this.loadChats(cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const space = spaces().find((item) => item.active);
        this.agents = (await knownAgents({ on: space?.machine })).filter((agent) => agent.installed);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    this.load(cx);
    this.loadArtifacts(cx);
    this.loadLocalActions(cx);
    this.loadChats(cx);
    cx.timer.every(REFRESH_MS, (cx) => {
      this.loadArtifacts(cx);
      this.loadChats(cx);
      if (isLocalItem(this.key)) this.load(cx);
      cx.notify();
    });
  }

  activeDashboardTab() {
    const space = spaces().find((item) => item.active);
    const tab = space?.tabs.find((item) => item.active);
    if (!tab) return null;
    if (this.p.quickChatMenu) return tab.id === this.quickChatOwner ? tab : null;
    if (this.p.nativeRail) return tab.id === this.p.ownerTab ? tab : null;
    const pane = panes().find((item) => item.tab === tab.id && item.mod === "boardino-dashboard");
    return pane && (!this.p.pane || pane.pane === this.p.pane) ? tab : null;
  }

  openPaneMenu(event, cx) {
    const tab = this.activeDashboardTab()?.id;
    const pane = this.p.pane ?? panes().find((item) => item.tab === tab && item.mod === "boardino-dashboard")?.pane;
    if (!pane) return;
    cx.stop_propagation();
    openOverlay({ mod: "boardino-status", kind: "popup", width: 220, at: event.position, props: { tab: "pane", target: { pane } } });
  }

  queueQuickChat(choice, cx, surface = this.quickChatSurface ?? "jira") {
    if (this.p.quickChatMenu && surface === "jira" && !this.quickChatSwitchDashboard) {
      if (this.quickChatBusy || !this.activeDashboardTab()) return;
      this.quickChatBusy = true;
      this.notice = null;
      cx.notify();
      if (choice.chat) this.showChatTerminal(choice.chat, cx, "jira");
      else if (choice.agent) this.newChat(choice.agent, cx, "jira");
      return;
    }
    const allSpaces = spaces();
    const active = allSpaces.find((space) => space.active);
    if (!active) return;
    const name = `${this.key} Dashboard`;
    const dashboardTabs = new Set(panes().filter((pane) => pane.mod === "boardino-dashboard").map((pane) => pane.tab));
    const findDashboard = (space) => space.tabs.find((tab) => tab.name === name && dashboardTabs.has(tab.id));
    const existing = findDashboard(active) ?? allSpaces.map(findDashboard).find(Boolean);
    if (this.p.overlay) closeOverlay(this.p.overlay);
    setShared(QUICK_CHAT, { ...choice, surface, key: this.key, tab: existing?.id ?? "", expires: Date.now() + 15000 });
    if (existing) run("tab.select", { id: existing.id });
    else run("tab.new", { space: active.id, name, mod: "boardino-dashboard", props: { key: this.key, title: this.p.title ?? this.key } });
  }

  openQueuedChat(cx) {
    const request = shared(QUICK_CHAT);
    if (request?.key !== this.key) return;
    if (request.expires < Date.now()) {
      setShared(QUICK_CHAT, null);
      return;
    }
    const tab = this.activeDashboardTab()?.id;
    if (!tab || (request.tab && tab !== request.tab)) return;
    if (request.agent && this.chatLoading) return;
    setShared(QUICK_CHAT, null);
    const surface = request.surface === "dashboard" ? "dashboard" : "jira";
    if (request.chat) {
      if (surface === "dashboard" && !this.p.nativeRail) {
        this.sectionId = "chats";
        this.selectedChatId = this.chatId(request.chat);
      }
      this.showChatTerminal(request.chat, cx, surface);
    } else if (request.agent) {
      if (request.agent.key !== DASHBOARD_TERMINAL.key && !this.agents.some((agent) => agent.key === request.agent.key)) this.agents.push(request.agent);
      this.newChat(request.agent, cx, surface);
    }
  }

  dashboardSessionMenu(t) {
    const installed = this.agents.filter((agent) => agent.installed);
    const choose = (agent) => {
      if (spaces().find((space) => space.active)?.tabs.find((tab) => tab.active)?.id !== this.p.ownerTab) return;
      setShared(QUICK_CHAT, { agent, key: this.key, tab: this.p.ownerTab, surface: "dashboard", expires: Date.now() + 15000 });
      closeOverlay(this.p.overlay);
    };
    const row = (agent, hint = "", enabled = true) => h_flex().id(`boardino-start-${agent.key}`)
      .h(31).px(9).gap(10).items_center().rounded(6).flex_none().text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().hover((item) => item.bg(t.selected)).on_click(() => choose(agent)))
      .child(this.programIcon(agent, 14, enabled ? t.foreground : t.dim))
      .child(div().flex_1().child(agent.name))
      .child(div().text_size(11).text_color(t.dim).child(hint));
    return v_flex().size_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .track_focus(this.handle)
      .on_key_down((event) => {
        if (event.modifiers.control || event.modifiers.platform || event.modifiers.alt) return;
        const agent = /^[1-9]$/.test(event.key) ? installed[Number(event.key) - 1] : null;
        if (agent) choose(agent);
      })
      .child(row(DASHBOARD_TERMINAL))
      .child(div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(installed.map((agent, index) => row(agent, index < 9 ? String(index + 1) : "")))
        .children(this.agents.filter((agent) => !agent.installed).map((agent) => row(agent, "not installed", false)))
        .when(!this.agents.length, (el) => el.child(div().px(9).py(6).text_size(11).text_color(t.dim)
          .child(this.agentMenuError ? "Could not check installed agents" : "Checking installed agents…"))));
  }

  quickChatMenu(t) {
    const { activeChats } = this.chats();
    const chatButtons = activeChats.filter((chat) => chat.record).map((chat) => (
      this.button(t, `quick-chat-${this.chatId(chat)}`, chat.name,
        (_event, cx) => this.queueQuickChat({ chat: { name: chat.name, agentKey: chat.agentKey, record: chat.record } }, cx))
    ));
    const agentButtons = this.agents.map((agent) => this.agentButton(t, agent, (_event, cx) => this.queueQuickChat({ agent }, cx)));
    return v_flex().w_full().p(8).gap(7).bg(t.popover)
      .child(h_flex().gap(8).items_center().justify_between()
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(`${this.key} chats`))
        .child(h_flex().id("quick-chat-destination").h(26).px(8).gap(6).items_center().rounded(6)
          .bg(t.raised).text_size(11).text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
          .on_click((_event, cx) => { this.quickChatDropdown = !this.quickChatDropdown; cx.notify(); })
          .child(QUICK_CHAT_LABELS[this.quickChatSurface])
          .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.muted))))
      .when(this.quickChatDropdown, (el) => el.child(v_flex().w(152).ml_auto().p(3).gap(2)
        .rounded(6).border_1().border_color(t.border).bg(t.raised)
        .children(Object.entries(QUICK_CHAT_LABELS).map(([surface, label]) =>
          h_flex().id(`quick-chat-to-${surface}`).h(26).px(6).gap(6).items_center().rounded(4)
            .text_size(11).text_color(t.foreground).cursor_pointer().hover((row) => row.bg(t.hover))
            .on_click((_event, cx) => {
              this.quickChatSurface = surface;
              this.quickChatDropdown = false;
              setShared(QUICK_CHAT_DESTINATION, surface);
              cx.notify();
            })
            .child(div().size(12).flex_none().when(surface === this.quickChatSurface, (check) =>
              check.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent))))
            .child(label)))))
      .when(this.quickChatSurface === "jira", (el) => el.child(
        h_flex().id("quick-chat-switch-dashboard").gap(6).px(3).h(22).items_center()
          .text_size(11).text_color(t.muted).cursor_pointer().hover((row) => row.text_color(t.foreground))
          .on_click((_event, cx) => {
            this.quickChatSwitchDashboard = !this.quickChatSwitchDashboard;
            setShared(QUICK_CHAT_SWITCH_DASHBOARD, this.quickChatSwitchDashboard);
            cx.notify();
          })
          .child(h_flex().size(13).items_center().justify_center().rounded(3).border_1().border_color(t.input)
            .when(this.quickChatSwitchDashboard, (check) =>
              check.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.accent))))
          .child("Switch to dashboard")))
      .child(v_flex().min_h(0).max_h(190).gap(4).overflow_y_scrollbar()
        .when(this.chatLoading && !chatButtons.length, (el) => el.child(div().text_size(11).text_color(t.dim).child("Loading chats…")))
        .children(chatButtons))
      .when(Boolean(agentButtons.length), (el) => el
        .child(div().text_size(11).text_color(t.muted).child("New chat"))
        .child(h_flex().gap(5).flex_wrap().children(agentButtons)))
      .when(this.quickChatBusy, (el) => el.child(div().text_size(11).text_color(t.dim).child("Opening chat…")))
      .when(Boolean(this.notice ?? this.chatTerminalError), (el) =>
        el.child(div().text_size(11).text_color(t.blocked).child(this.notice ?? this.chatTerminalError)));
  }

  load(cx) {
    if (!this.key) return;
    const key = this.key;
    if (!this.data) this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["view", "--key", key, "--json"], { timeout: 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.data = JSON.parse(result.stdout);
        this.saveCache();
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e) || "Jira lookup failed";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  loadPullRequests(cx) {
    if (this.prLoading) return;
    this.prLoading = true;
    this.prError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["prs", "--key", this.key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const data = JSON.parse(result.stdout);
        if (!this.prData || data.pullRequests.length || Object.keys(data.errors).length < 2) this.prData = data;
        else this.prError = Object.entries(data.errors).map(([source, error]) => `${source}: ${error}`).join("\n");
        if (!Object.keys(data.errors).length) {
          PR_CACHE.set(this.key, { data, at: Date.now() });
          if (PR_CACHE.size > MAX_DASHBOARD_CACHE) PR_CACHE.delete(PR_CACHE.keys().next().value);
        }
      } catch (error) {
        this.prError = String(error?.message ?? error);
      } finally {
        this.prLoading = false;
        cx.notify();
      }
    });
  }

  pullRequestPane(t) {
    const entries = this.prData?.pullRequests ?? [];
    const errors = Object.entries(this.prData?.errors ?? {});
    const warning = this.prError ?? errors.map(([source, error]) => `${source}: ${error}`).join("\n");
    return v_flex().size_full().min_h(0).bg(t.background)
      .child(h_flex().h(42).px(10).gap(6).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).font_semibold().text_color(t.foreground).child(`${this.key} pull requests`))
        .child(this.button(t, "boardino-pr-refresh", this.prLoading ? "Refreshing…" : "Refresh", (_e, cx) => this.loadPullRequests(cx))))
      .child(v_flex().flex_1().min_h(0).gap(6).p(10).overflow_y_scrollbar()
        .when(Boolean(warning), (el) => el.child(div().text_size(11).text_color(t.blocked).whitespace_normal().child(warning)))
        .when(!entries.length, (el) => el.child(div().text_size(11).text_color(t.dim)
          .child(this.prLoading ? "Looking for pull requests…" : warning ? "No available pull requests." : "No linked or matching pull requests found.")))
        .children(entries.map((pr) => v_flex().id(`boardino-pr-${pr.repository}-${pr.number}`).p(8).gap(4)
          .flex_none().rounded(6).bg(t.raised).hover((el) => el.bg(t.hover)).cursor_pointer()
          .on_click(() => exec("open", [pr.url]))
          .child(div().text_size(12).text_color(t.foreground).whitespace_normal().child(pr.title ?? `Pull request #${pr.number}`))
          .child(div().text_size(10).text_color(t.dim).child(
            [`${pr.repository} #${pr.number}`, pr.state, pr.linked ? "Linked in Jira" : "Ticket key match"].filter(Boolean).join(" · "),
          )))));
  }

  saveCache() {
    if (!this.key) return;
    this.dashboardCache.set(this.key, {
      data: this.data,
      artifacts: this.artifacts,
      chats: this.chatRecords,
      chatTitles: this.chatTitles,
      localActions: this.localActions,
      fetchedAt: Date.now(),
    });
    writeDashboardCache(this.dashboardCache);
  }

  loadArtifacts(cx) {
    if (!this.key || this.artifactLoading) return;
    const key = this.key;
    this.artifactLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "list", "--key", key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.artifacts = JSON.parse(result.stdout).artifacts ?? [];
        this.saveCache();
        this.artifactError = null;
      } catch (e) {
        this.artifactError = String(e?.message ?? e) || "Boardino artifact lookup failed";
      } finally {
        this.artifactLoading = false;
      }
      cx.notify();
    });
  }

  loadLocalActions(cx) {
    if (this.actionLoading) return;
    this.actionLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["local", "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.localActions = JSON.parse(result.stdout).artifactActions ?? [];
      } catch {
        // Keep the cached actions available if the local config is temporarily unavailable.
      } finally {
        this.actionLoading = false;
        this.saveCache();
      }
      cx.notify();
    });
  }

  loadChats(cx) {
    if (!this.key || this.chatLoading) return;
    this.chatLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "list", "--key", this.key, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.chatRecords = JSON.parse(result.stdout).chats ?? [];
        const live = terminals().filter((item) => item.state === "live");
        const titles = {};
        for (const record of this.chatRecords) {
          const chat = { ...record, record };
          const terminal = this.liveChatTerminal(chat, live);
          const title = meaningfulChatTitle(terminal?.title, chat, terminal?.program) ?? this.chatTitles[this.chatId(chat)];
          if (title) titles[this.chatId(chat)] = title;
        }
        this.chatTitles = titles;
        this.saveCache();
        if (!this.p.quickChatMenu) this.chatRecords.forEach((record) => this.discoverChatSession(record, this.chatStartMs(record), cx));
        if (this.p.nativeRail && this.p.chatId) this.recoverRestoredChat(cx);
      } catch (e) {
        // Keep cached chats visible while the helper or network is unavailable.
      } finally {
        this.chatLoading = false;
        cx.notify();
      }
    });
  }

  button(t, id, label, onClick) {
    return div().id(id).h(28).px(9).rounded(6).border_1().border_color(t.border).bg(t.raised)
      .text_size(11.5).text_color(t.foreground).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
  }

  subtab(t, id, label, active, onClick) {
    return div().id(`boardino-dashboard-tab-${id}`).h(28).px(10).rounded(6).flex().items_center()
      .text_size(11.5).text_color(active ? t.foreground : t.muted).cursor_pointer()
      .when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  }

  workspaceTab(t, id, label, active, icon, onClick, onClose, onMenu, paneTotal = 1) {
    return h_flex().id(`boardino-workspace-tab-${id}`).h(31).min_w(0).max_w(280).flex_none().px(10).gap(7).rounded(6)
      .items_center().border_1().border_color(active ? t.input : t.background)
      .bg(active ? t.selected : t.background).text_size(11.5).text_color(active ? t.foreground : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick)
      .when(Boolean(onMenu), (el) => el.on_mouse_down("right", onMenu))
      .child(icon)
      .child(div().min_w(0).truncate().child(label))
      .when(paneTotal > 1, (el) => el.child(div().flex_none().text_color(t.muted).child(`(${paneTotal})`)))
      .when(Boolean(onClose), (el) => el.child(div().id(`boardino-workspace-tab-close-${id}`).px(3).rounded(4)
        .text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(`Close ${label}`)
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).on_click(onClose).child("×")));
  }

  workspaceTabBar(t, chats, cx) {
    const jira = this.p.jiraRail;
    const surface = jira ? "jira" : "dashboard";
    const right = shared(RIGHT_CHATS) ?? {};
    const closed = shared(CLOSED_CHATS) ?? {};
    const chatPanes = shared(CHAT_PANES) ?? {};
    const pending = shared(CHAT_REQUESTS[surface]);
    const owner = this.activeDashboardTab()?.id;
    const tabs = jira
      ? [this.workspaceTab(t, "jira", isLocalItem(this.key) ? "Item" : "Jira", !this.p.chatId && !this.p.githubActive, svg("mods/boardino-tabs/square-kanban.svg").size(13).text_color(t.accent),
        () => {
          setShared(GITHUB_ISSUE, null);
          setShared("boardino.jiraChatRequest", null);
          const current = shared(CHAT_SURFACES.jira);
          if (current?.tab === this.p.ownerTab) setShared(CHAT_SURFACES.jira, { ...current, visible: false });
        }),
        this.workspaceTab(t, "github", "GitHub", this.p.githubActive, svg("mods/workspace-chrome/git-branch.svg").size(13).text_color(t.accent),
          () => {
            setShared("boardino.jiraChatRequest", null);
            const current = shared(CHAT_SURFACES.jira);
            if (current?.tab === this.p.ownerTab) setShared(CHAT_SURFACES.jira, { ...current, visible: false });
            setShared(GITHUB_ISSUE, this.key);
          })]
      : [this.workspaceTab(t, "overview", `${this.key} Dashboard`, this.sectionId === "overview", svg("mods/boardino-tabs/square-kanban.svg").size(13).flex_none().text_color(t.accent), (_e, clickCx) => this.showSection("overview", clickCx))];
    if (!jira) {
      tabs.push(...this.openArtifacts().map(({ id, title }) => this.workspaceTab(t, `artifact-${id}`, title, this.sectionId === ARTIFACT_SECTION + id, svg("mods/workspace-chrome/file-text.svg").size(13).flex_none().text_color(t.accent), (_e, clickCx) => this.showSection(ARTIFACT_SECTION + id, clickCx), (_e, clickCx) => this.closeArtifact(id, clickCx))));
    }
    tabs.push(...chats.filter((chat) => {
      const id = this.chatId(chat);
      return !closed[id] && (jira ? this.p.ownerTab && right[id] : !right[id]);
    }).map((chat) => {
      const id = this.chatId(chat);
      const program = this.programFor(chat.tab) ?? this.agents.find((agent) => agent.key === chat.agentKey);
      const loading = pending?.tab === owner && pending?.chatId === id;
      const icon = loading
        ? svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900)
        : this.programIcon(program, 13, t.foreground);
      const selected = this.p.nativeRail ? this.p.chatId === id : this.sectionId === "chats" && this.selectedChatId === id && !loading;
      return this.workspaceTab(t, `chat-${id}`, chat.name, selected, icon, (_e, clickCx) => this.selectChat(chat, clickCx),
        (_e, clickCx) => this.closeChatTab(id, surface, clickCx),
        (event, clickCx) => {
          clickCx.stop_propagation();
          const tab = this.activeDashboardTab()?.id;
          if (!tab) return;
          openOverlay({ mod: "boardino-dashboard", kind: "popup", width: 190, at: event.position, props: {
            key: this.key, title: this.p.title ?? this.key, nativeRail: true, ownerTab: tab,
            chatMenu: { surface, chat: { name: chat.name, agentKey: chat.agentKey, record: chat.record ?? { id } } },
          } });
        }, paneCount(chatPanes[id]?.tree));
    }));
    if (!jira && owner) {
      tabs.push(div().id("boardino-dashboard-new-session").size(27).flex_none().rounded(5).flex().items_center().justify_center()
        .cursor_pointer().text_color(t.muted).hover((el) => el.bg(t.hover).text_color(t.foreground)).tooltip("New dashboard session")
        .on_mouse_down("left", (event, clickCx) => {
          clickCx.stop_propagation();
          const at = event.bounds ? { x: event.bounds.x, y: event.bounds.y + event.bounds.height } : event.position;
          openOverlay({ mod: "boardino-dashboard", kind: "popup", width: 250, height: 405, at,
            props: { newSessionMenu: true, key: this.key, ownerTab: owner } });
        }).child(svg("mods/workspace-chrome/plus.svg").size(14)));
    }
    return h_flex().h(42).px(8).gap(4).items_center().flex_none().border_b(1).border_color(t.border)
      .overflow_x_scrollbar().mode("always").children(tabs);
  }

  agentButton(t, agent, onClick) {
    return h_flex().id(`jira-new-${agent.key}`).h(28).px(8).gap(6).rounded(6).border_1().border_color(t.border).bg(t.raised)
      .text_size(11.5).text_color(t.foreground).flex().items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .child(this.programIcon(agent, 14, t.foreground))
      .child(`+ ${agent.name}`);
  }

  iconButton(t, id, icon, label, onClick) {
    return div().id(id).size(22).flex_none().rounded(5).flex().items_center().justify_center()
      .text_color(t.dim).cursor_pointer().tooltip(label)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick).child(svg(icon).size(13));
  }

  programIcon(program, size, color) {
    if (!program?.icon) return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(color);
    return program.tint ? svg(program.icon).size(size).flex_none().text_color(color) : image(program.icon).w(size).h(size).flex_none();
  }

  section(t, title, body) {
    return v_flex().gap(8).pb(16).border_b(1).border_color(t.border)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child(title))
      .child(body);
  }

  chats() {
    const allSpaces = spaces();
    const space = allSpaces.find((item) => item.id === this.dashboardSpaceId) ?? allSpaces.find((item) => item.active);
    const dashboardName = `${this.key} Dashboard`;
    const tabEntries = allSpaces.flatMap((item) => (item.tabs ?? [])
      .filter((tab) => String(tab.name ?? "").includes(this.key) && tab.name !== dashboardName)
      .map((tab) => ({ tab, space: item })));
    const liveByName = new Map(tabEntries.map((entry) => [entry.tab.name, entry]));
    const records = this.chatRecords.map((record) => ({
      record,
      tab: liveByName.get(record.name)?.tab ?? null,
      space: liveByName.get(record.name)?.space ?? space,
      name: record.name,
      agentKey: record.agentKey,
      agent: record.agent,
      archived: record.state === "archived" || Boolean(liveByName.get(record.name)?.settled),
    }));
    const knownNames = new Set(records.map((chat) => chat.name));
    const legacy = tabEntries.filter(({ tab }) => !knownNames.has(tab.name)).map(({ tab, space: tabSpace }) => ({
      record: null,
      tab,
      space: tabSpace,
      name: tab.name,
      agentKey: null,
      agent: null,
      archived: Boolean(tab.settled),
    }));
    const all = [...records, ...legacy];
    return {
      space,
      activeChats: all.filter((chat) => !chat.archived),
      archivedChats: all.filter((chat) => chat.archived),
    };
  }

  programFor(tab) {
    if (!tab) return null;
    const tabPanes = panes().filter((pane) => pane.tab === tab.id && pane.terminal);
    return tabPanes.find((pane) => pane.program?.agent)?.program ?? tabPanes[0]?.program ?? null;
  }

  chatId(chat) {
    return String(chat?.record?.id ?? chat?.tab?.id ?? chat?.name ?? "chat").replace(/[^a-z0-9_-]+/gi, "-");
  }

  selectChat(chat, cx) {
    if (!chat) return;
    const id = this.chatId(chat);
    const closed = shared(CLOSED_CHATS);
    if (closed?.[id]) {
      delete closed[id];
      setShared(CLOSED_CHATS, closed);
    }
    if (!this.p.nativeRail && !shared(RIGHT_CHATS)?.[id]) {
      this.selectedChatId = id;
      this.sectionId = "chats";
    }
    if (cx) this.showChatTerminal(chat, cx);
    cx?.stop_propagation();
    cx?.notify();
  }

  closeChatTab(id, surface, cx) {
    cx.stop_propagation();
    const tab = this.activeDashboardTab()?.id;
    if (!tab) return;
    setShared(CLOSED_CHATS, { ...shared(CLOSED_CHATS), [id]: true });
    const requestKey = CHAT_REQUESTS[surface];
    const request = shared(requestKey);
    const targetKey = CHAT_SURFACES[surface];
    const current = shared(targetKey);
    const closingActive = current?.tab === tab && current.chatId === id;
    if (request?.tab === tab && (request.chatId === id || closingActive)) setShared(requestKey, null);
    if (closingActive) setShared(targetKey, null);
    if (surface === "dashboard" && (this.p.chatId === id || this.selectedChatId === id)) {
      setShared("boardino.dashboardReturn", { tab, sectionId: "overview", token: Date.now() });
      this.selectedChatId = null;
      this.sectionId = "overview";
    }
    cx.notify();
  }

  focusChat(chat) {
    if (!chat?.space || !chat?.tab) return;
    run("space.select", { id: chat.space.id });
    run("tab.select", { id: chat.tab.id });
  }


  chatLabel(chat) {
    return this.chatId(chat).replace(/[^a-z0-9._:-]/gi, "-").slice(0, 64);
  }

  agentFor(chat) {
    const wanted = normalizedAgentKey(chat?.agentKey ?? chat?.agent);
    const found = this.agents.find((agent) => normalizedAgentKey(agent.key) === wanted || normalizedAgentKey(agent.name) === wanted);
    if (found) return found;
    const run = Object.hasOwn(FALLBACK_AGENT_RUNS, wanted) ? FALLBACK_AGENT_RUNS[wanted] : null;
    return run ? { key: wanted, name: chat?.agent ?? chat?.agentKey ?? wanted, run, installed: true } : null;
  }

  nativeCommand(chat) {
    const space = spaces().find((item) => item.id === this.dashboardSpaceId);
    const machineName = String(space?.machine ?? "");
    if (chat.agentKey === DASHBOARD_TERMINAL.key) return { machine: machineName || null, argv: [] };
    const agent = this.agentFor(chat);
    if (!agent) return null;
    const commandParts = this.resumeArgv(agent, chat.record?.resumeId) ?? (Array.isArray(agent.run) ? agent.run : [agent.run]);
    const wsl = machineName === "wsl" || (!machineName && settings().wsl);
    const argv = wsl ? ["bash", "-lic", 'exec "$@"', "boardino", ...commandParts] : commandParts;
    return { machine: machineName || null, argv };
  }

  async findNativeTerminal(chat) {
    const label = this.chatLabel(chat);
    const resumeId = chat.record?.resumeId;
    const agentKey = normalizedAgentKey(chat.agentKey);
    const list = async (args) => {
      const result = await hc(["ls", "--json", ...args]);
      const payload = parseJson(result.stdout);
      if (result.code !== 0 || !payload) throw new Error("Could not check live Herdr sessions. Select the chat to retry.");
      return terminalList(payload).filter((item) => item.state === "live" && item.address);
    };
    // Older Boardino versions parked native panes without a chat label.
    const canResume = Boolean(resumeId && this.resumeSupported(chat.agentKey));
    const [labeled, live] = await Promise.all([
      list(["--label", `boardino.chat=${label}`]),
      canResume ? list([]) : [],
    ]);
    const labeledAddresses = new Set(labeled.map((item) => item.address));
    const candidates = new Map(labeled.map((item) => [item.address, item]));
    for (const item of live) {
      const reported = normalizedAgentKey(item.agent);
      if (!reported || agentKey.includes(reported) || reported.includes(agentKey)) candidates.set(item.address, item);
    }
    const details = await Promise.all([...candidates.keys()].map(async (address) => {
      const result = await hc(["get", address, "--json"]);
      const terminal = parseJson(result.stdout);
      if (result.code !== 0 || !terminal) throw new Error("A Herdr session changed during lookup. Select the chat to retry.");
      return { ...terminal, address };
    }));
    const matches = details.filter((item) => item.state === "live" && (agentKey === DASHBOARD_TERMINAL.key || !isRecoveredShell(item))
      && (labeledAddresses.has(item.address) || (canResume && terminalResumes(item, resumeId))));
    matches.sort((a, b) => (a.created_ms ?? Infinity) - (b.created_ms ?? Infinity));
    if (!agentKey.includes("codex")) return matches[0]?.address ?? null;

    for (const terminal of matches) {
      const result = await hc(["read", terminal.address]);
      if (result.code !== 0) throw new Error("Could not inspect the existing Codex terminal. Select the chat to retry.");
      if (!/conversation is open in another app/i.test(result.stdout)) return terminal.address;
    }
    if (matches.length) return matches[0].address;
    return null;
  }

  recoverRestoredChat(cx) {
    const record = this.chatRecords.find((item) => this.chatId({ record: item }) === this.p.chatId);
    if (!record?.resumeId || !this.resumeSupported(record.agentKey)) return;
    const surface = this.p.jiraRail ? "jira" : "dashboard";
    if (shared(CHAT_REQUESTS[surface])?.tab === this.p.ownerTab) return;
    const key = CHAT_SURFACES[surface];
    const current = shared(key);
    if (current?.tab !== this.activeDashboardTab()?.id || current?.chatId !== this.p.chatId || !current.address || current.visible === false) return;
    if (recoveringRestoredChats.has(record.id)) return;
    recoveringRestoredChats.add(record.id);
    cx.spawn(async (cx) => {
      let attempted = false;
      try {
        const result = await hc(["get", current.address, "--json"]);
        const terminal = parseJson(result.stdout);
        if (result.code !== 0 || !isRecoveredShell(terminal)) return;
        const selected = shared(key);
        if (selected?.address !== current.address || selected.tab !== current.tab || selected.visible === false
            || this.activeDashboardTab()?.id !== current.tab || shared(CHAT_REQUESTS[surface])?.tab === current.tab) return;
        attempted = true;
        this.showChatTerminal({ record, name: record.name, agentKey: record.agentKey }, cx);
      } catch {
        // Clicking the chat tab retries an unavailable Core lookup.
      } finally {
        if (!attempted) recoveringRestoredChats.delete(record.id);
      }
    });
  }

  async startNativeTerminal(chat, draft) {
    const command = this.nativeCommand(chat);
    if (!command) throw new Error(`Agent ${chat?.agentKey ?? "unknown"} is not available`);
    const label = this.chatLabel(chat);
    const args = ["run", "--json", "--bg", "--keep", "--no-parent", "--label", `boardino.key=${this.key}`, "--label", `boardino.chat=${label}`];
    if (command.machine) args.push("--on", command.machine);
    if (command.argv.length) args.push("--", ...command.argv);
    const result = await hc(args);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "Could not start the agent session");
    const address = terminalAddress(parseJson(result.stdout)) ?? await this.findNativeTerminal(chat);
    if (!address) throw new Error("Agent session started without a terminal address");
    if (draft && !chat.record?.resumeId) {
      try {
        const prefill = await exec(BIN(), ["chat", "draft", "--terminal", address, "--body", draft, "--json"], { timeout: 6000 });
        if (prefill.code !== 0) throw new Error("Could not prepare the draft.");
      } catch {
        notify({ title: "Chat opened without a draft", body: "Boardino couldn’t prepare the draft. You can type your first message in the terminal." });
      }
    }
    return address;
  }

  showChatTerminal(chat, cx, moveTo, draft) {
    if (shared("layout") !== "boardino") {
      this.chatTerminalError = "Switch to the Boardino layout to open this chat.";
      return;
    }
    const tab = this.activeDashboardTab()?.id;
    if (!tab) {
      this.chatTerminalError = "Could not locate the issue dashboard.";
      return;
    }
    const chatId = this.chatId(chat);
    const surface = moveTo ?? (shared(RIGHT_CHATS)?.[chatId] ? "jira" : "dashboard");
    const otherSurface = surface === "jira" ? "dashboard" : "jira";
    const targetKey = CHAT_SURFACES[surface];
    const sourceKey = CHAT_SURFACES[otherSurface];
    const requestKey = CHAT_REQUESTS[surface];
    const open = (address) => {
      const source = shared(sourceKey);
      if (moveTo) {
        const right = { ...shared(RIGHT_CHATS) };
        if (surface === "jira") right[chatId] = true;
        else delete right[chatId];
        setShared(RIGHT_CHATS, right);
        const closed = shared(CLOSED_CHATS);
        if (closed?.[chatId]) {
          delete closed[chatId];
          setShared(CLOSED_CHATS, closed);
        }
      }
      if (source?.key === this.key && source.chatId === chatId) {
        setShared(sourceKey, null);
        if (surface === "jira") {
          setShared("boardino.dashboardReturn", { tab: source.tab, sectionId: "overview", token: Date.now() });
        }
      }
      if (surface === "jira") {
        setShared(GITHUB_ISSUE, null);
        const issue = shared("jira.issue");
        if ((typeof issue === "string" ? issue : issue?.key) !== this.key) {
          setShared("jira.issue", { key: this.key, title: this.p.title ?? this.key });
        }
        run("layout.select", { stack: "panel-body", child: "boardino-issue" });
        run("layout.show", { id: "panel" });
      }
      setShared(targetKey, { tab, key: this.key, title: this.p.title ?? this.key,
        chatId, address, chatName: chat.name, agentKey: chat.agentKey ?? "" });
      if (this.p.chatMenu || this.p.quickChatMenu) closeOverlay(this.p.overlay);
    };
    const token = `${tab}:${chatId}:${Date.now()}`;
    setShared(requestKey, { tab, chatId, token });
    this.chatTerminalError = null;
    const alreadyOpen = shared(sourceKey);
    const machine = spaces().find((space) => space.active)?.machine ?? "";
    const launchKey = `${machine}:${chatId}`;
    const live = terminals().filter((item) => item.state === "live");
    const known = shared(targetKey)?.chatId === chatId ? shared(targetKey).address : resolvedChatTerminals.get(launchKey);
    const sourceAddress = alreadyOpen?.tab === tab && alreadyOpen.chatId === chatId ? alreadyOpen.address : null;
    const candidate = live.find((item) => item.address === (sourceAddress ?? known))
      ?? (!normalizedAgentKey(chat.agentKey).includes("codex") ? this.liveChatTerminal(chat, live) : null);
    const app = normalizedAgentKey(candidate?.report?.app ?? candidate?.program?.key);
    const agent = normalizedAgentKey(chat.agentKey);
    if (candidate && (agent === DASHBOARD_TERMINAL.key || (agent && app.includes(agent) && candidate.status && !isRecoveredShell(candidate)))) {
      const current = shared(targetKey);
      if (!moveTo && current?.tab === tab && current.chatId === chatId && current.address === candidate.address && current.visible !== false) {
        run("pane.focus", { terminal: candidate.address });
      } else open(candidate.address);
      resolvedChatTerminals.set(launchKey, candidate.address);
      setShared(requestKey, null);
      cx.notify();
      return;
    }
    if (!pendingChatTerminals.has(launchKey)) {
      const launch = (async () => {
        if (moveTo && alreadyOpen?.tab === tab && alreadyOpen.chatId === chatId) {
          const result = await hc(["get", alreadyOpen.address, "--json"]);
          const terminal = parseJson(result.stdout);
          if (result.code === 0 && terminal?.state === "live" && (agent === DASHBOARD_TERMINAL.key || !isRecoveredShell(terminal))) return alreadyOpen.address;
        }
        return await this.findNativeTerminal(chat) ?? await this.startNativeTerminal(chat, draft);
      })();
      pendingChatTerminals.set(launchKey, launch);
    }
    const pending = pendingChatTerminals.get(launchKey);
    cx.spawn(async (cx) => {
      try {
        const address = await pending;
        if (shared(requestKey)?.token !== token || (this.p.quickChatMenu && this.activeDashboardTab()?.id !== tab)) return;
        resolvedChatTerminals.set(launchKey, address);
        const current = shared(targetKey);
        if (!moveTo && this.p.nativeRail && current?.tab === tab && current.chatId === chatId && current.address === address && current.visible !== false) {
          run("pane.focus", { terminal: address });
          return;
        }
        open(address);
      } catch (error) {
        if (shared(requestKey)?.token === token) {
          this.chatTerminalError = String(error?.message ?? error);
          if (this.p.nativeRail || surface === "jira") notify({ title: "Could not open chat", body: this.chatTerminalError, level: "error" });
        }
      } finally {
        if (this.p.quickChatMenu) this.quickChatBusy = false;
        if (shared(requestKey)?.token === token) setShared(requestKey, null);
        if (pendingChatTerminals.get(launchKey) === pending) pendingChatTerminals.delete(launchKey);
        cx.notify();
      }
    });
  }

  hideChatTerminal() {
    setShared("boardino.chatRequest", null);
    setShared("boardino.nativeChat", null);
  }

  chatWorkspace(t) {
    return div().text_size(11).text_color(this.chatTerminalError ? t.blocked : t.dim)
      .child(this.chatTerminalError ?? (shared("boardino.nativeChat")?.chatId === this.selectedChatId
        ? "Attaching native terminal…" : "Starting terminal…"));
  }

  newChat(agent, cx, surface) {
    const base = `${this.key} · ${agent.name}`;
    const unavailable = new Set([...this.chatRecords.map((chat) => chat.name), ...this.creatingChatNames]);
    let name = base;
    for (let index = 2; unavailable.has(name); index++) name = `${base} ${index}`;
    this.creatingChatNames.add(name);
    const title = this.data?.fields?.summary ?? this.p.title ?? this.key;
    const task = agent.key === DASHBOARD_TERMINAL.key ? "" : `${itemIntroduction(this.key, title, agent.name)} Keep this chat focused on this item and its implementation, decisions, and artifacts. If you create a whiteboard, document, slideshow, spreadsheet, or HTML page, register it with Boardino using: ~/.config/boardino/bin/boardino artifact create --key ${this.key} --kind <whiteboard|document|slideshow|spreadsheet|html> --title "..."`;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "create", "--key", this.key, "--name", name, "--agent-key", agent.key, "--agent", agent.name, "--body", task, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const record = JSON.parse(result.stdout);
        this.chatRecords = [...this.chatRecords.filter((chat) => chat.id !== record.id), record];
        if (surface !== "jira") {
          this.selectedChatId = this.chatId({ record, name });
          this.sectionId = "chats";
        }
        this.saveCache();
        this.showChatTerminal({ record, name, agentKey: agent.key }, cx, surface, task);
        this.discoverChatSession(record, Date.now(), cx);
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Could not create chat record";
        if (this.p.quickChatMenu) this.quickChatBusy = false;
      } finally {
        this.creatingChatNames.delete(name);
      }
      cx.notify();
    });
  }

  updateChatRecord(chat, state, cx) {
    if (!chat?.record) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["chat", "update", "--id", chat.record.id, "--state", state, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const record = JSON.parse(result.stdout);
        this.chatRecords = this.chatRecords.map((item) => item.id === record.id ? record : item);
        this.saveCache();
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Chat update failed";
      }
      cx.notify();
    });
  }

  reopenChat(chat, cx) {
    if (!chat) return;
    this.selectChat(chat, cx);
    if (chat.tab) {
      this.notice = `${chat.name} is already running in the background.`;
      return;
    }
    const agent = this.agents.find((entry) => entry.key === chat.agentKey);
    if (!agent) {
      this.notice = `Agent ${chat.agentKey ?? "unknown"} is not available`;
      cx.notify();
      return;
    }
    this.updateChatRecord(chat, "open", cx);
  }

  archiveChat(chat, cx) {
    if (chat.tab) run("tab.settle", { id: chat.tab.id });
    this.updateChatRecord(chat, "archived", cx);
    cx.stop_propagation();
    cx.notify();
  }

  restoreChat(chat, cx) {
    if (chat.tab) run("tab.unsettle", { id: chat.tab.id });
    if (chat.record) this.updateChatRecord(chat, "open", cx);
    else this.reopenChat(chat, cx);
    cx.stop_propagation();
    cx.notify();
  }

  deleteChat(chat, cx) {
    if (chat.tab) run("tab.close", { id: chat.tab.id });
    if (chat.record) {
      cx.spawn(async (cx) => {
        await exec(BIN(), ["chat", "delete", "--id", chat.record.id, "--json"], { timeout: 30000 }).catch((e) => { this.notice = String(e?.message ?? e); });
        this.chatRecords = this.chatRecords.filter((record) => record.id !== chat.record.id);
        this.saveCache();
        cx.notify();
      });
    }
    if (this.selectedChatId === this.chatId(chat)) this.selectedChatId = null;
    cx.stop_propagation();
    cx.notify();
  }

  showSection(sectionId, cx) {
    if (this.p.nativeRail) {
      setShared("boardino.dashboardReturn", { tab: this.p.ownerTab, sectionId, token: Date.now() });
    }
    this.sectionId = sectionId;
    if (sectionId !== "chats") this.selectedChatId = null;
    if (sectionId !== "chats") this.hideChatTerminal();
    cx?.notify();
  }

  openArtifacts() {
    return shared(OPEN_ARTIFACTS)?.[this.key] ?? [];
  }

  setOpenArtifacts(open) {
    setShared(OPEN_ARTIFACTS, { ...shared(OPEN_ARTIFACTS), [this.key]: open });
  }

  selectArtifact(artifact, cx) {
    cx.stop_propagation();
    if (artifact.kind === "html") this.pageRequest = null;
    const open = this.openArtifacts();
    if (!open.some(({ id }) => id === artifact.id)) {
      this.setOpenArtifacts([...open, { id: artifact.id, title: artifact.title ?? "Untitled artifact" }]);
    }
    this.showSection(ARTIFACT_SECTION + artifact.id, cx);
  }

  closeArtifact(artifactId, cx) {
    cx.stop_propagation();
    this.setOpenArtifacts(this.openArtifacts().filter(({ id }) => id !== artifactId));
    if (this.sectionId === ARTIFACT_SECTION + artifactId) this.showSection("overview", cx);
  }

  loadPage(artifact, cx) {
    if (!this.pageWidth || this.pageLoading) return;
    const request = [artifact.id, artifact.updatedAt, this.pageWidth, settings().dark].join("|");
    if (request === this.pageRequest) return;
    this.pageRequest = request;
    this.pageLoading = true;
    this.pageError = null;
    if (this.page?.artifactId !== artifact.id) this.page = null;
    const args = ["artifact", "render", "--id", artifact.id, "--width", String(this.pageWidth), "--scheme", settings().dark ? "dark" : "light", "--json"];
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), args, { timeout: RENDER_TIMEOUT_MS });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.page = { artifactId: artifact.id, ...JSON.parse(result.stdout) };
      } catch (e) {
        this.pageError = String(e?.message ?? e);
      } finally {
        this.pageLoading = false;
      }
      cx.notify();
    });
  }

  artifactPage(t, artifact, cx) {
    const message = (text) => div().p(24).text_size(12).text_color(t.dim).child(text);
    if (!artifact) return message(this.artifactLoading ? "Loading artifact…" : "This artifact is no longer linked to this item.");
    if (artifact.kind !== "html") {
      return v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(24).py(14)
        .child(this.artifactDetail(t, artifact));
    }
    if (artifact.viewable) this.loadPage(artifact, cx);
    const href = artifact.url ?? artifact.path;
    const toolbar = h_flex().h(42).px(14).gap(8).items_center().flex_none().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(artifact.title))
      .when(this.pageLoading && Boolean(this.page), (el) => el.child(div().text_size(11).text_color(t.dim).child("Updating…")))
      .when(Boolean(this.notice), (el) => el.child(div().text_size(11).text_color(t.accent).child(this.notice)))
      .child(this.button(t, "boardino-page-export", "Export .zip", (_e, clickCx) => this.exportArtifact(artifact, clickCx)))
      .children(this.localActions.map((action) => this.button(t, `boardino-page-action-${action.id}`, action.label, (_e, clickCx) => this.runLocalAction(action, artifact, clickCx))))
      .when(Boolean(href), (el) => el.child(this.button(t, "boardino-page-source", "Open in browser", () => exec("open", [href]))));
    return v_flex().flex_1().min_h(0).child(toolbar).child(this.artifactPageBody(t, artifact, message));
  }

  artifactPageBody(t, artifact, message) {
    if (!artifact.viewable) return message("This page has no copy on this machine, so it can't be shown here. Use Open in browser.");
    if (this.pageError) return message(this.pageError);
    if (this.page?.artifactId !== artifact.id) return message("Drawing the page…");
    const { width, height, tiles, links } = this.page;
    return v_flex().id(`boardino-page-${artifact.id}`).flex_1().min_h(0).overflow_y_scrollbar().mode("always")
      .child(v_flex().relative().flex_none().w(width).h(height)
        .children(tiles.map((tile) => image(tile.image).w(width).h(tile.height).flex_none()))
        .children(links.map((link, index) => div().id(`boardino-page-link-${index}`).absolute().left(link.x).top(link.y).w(link.w).h(link.h)
          .cursor_pointer().tooltip(link.url).on_click(() => exec("open", [link.url])))));
  }

  exportArtifact(artifact, cx) {
    if (!artifact) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "export", "--id", artifact.id, "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.notice = `Exported ${JSON.parse(result.stdout).path}`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Artifact export failed";
      }
      cx.notify();
    });
  }

  addWhiteboardNode(artifact, type, cx) {
    if (!artifact) return;
    const content = artifact.content && typeof artifact.content === "object" ? artifact.content : { version: 1, nodes: [] };
    const nodes = [...(content.nodes ?? [])];
    const offset = nodes.length * 24;
    nodes.push({
      id: `node-${Date.now()}`,
      type,
      x: 80 + (offset % 520),
      y: 70 + (offset % 300),
      w: type === "frame" ? 360 : 260,
      h: type === "frame" ? 220 : 132,
      title: type === "text" ? "New text" : type === "frame" ? "New play" : "New mockup",
      body: type === "text" ? "Add context here" : type === "frame" ? "A space for a flow, UI kit, or play" : "UI mockup",
    });
    const next = { ...artifact, content: { ...content, nodes } };
    cx.spawn(async (cx) => {
      try {
        const result = await exec(BIN(), ["artifact", "update", "--id", artifact.id, "--content", JSON.stringify(next.content), "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        const saved = JSON.parse(result.stdout);
        this.artifacts = this.artifacts.map((item) => item.id === saved.id ? saved : item);
        this.notice = `Added ${type === "frame" ? "play" : type}`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || "Whiteboard update failed";
      }
      cx.notify();
    });
  }

  runLocalAction(action, artifact, cx) {
    if (!action?.command || !artifact) return;
    cx.spawn(async (cx) => {
      try {
        const zip = await exec(BIN(), ["artifact", "export", "--id", artifact.id, "--json"], { timeout: 30000 });
        if (zip.code !== 0) throw new Error((zip.stderr || zip.stdout).trim());
        const zipPath = JSON.parse(zip.stdout).path;
        const replacements = {
          "{artifactId}": artifact.id,
          "{artifactKey}": artifact.key,
          "{artifactTitle}": artifact.title,
          "{artifactZip}": zipPath,
        };
        const replace = (value) => Object.entries(replacements).reduce((out, [from, to]) => String(out).split(from).join(to), value);
        if (action.agent) {
          const agent = this.agents.find((entry) => entry.key === action.agent);
          const space = spaces().find((entry) => entry.active);
          if (!agent || !space) throw new Error(`Agent ${action.agent} is not available`);
          run("tab.new", {
            space: space.id,
            name: `${artifact.key} · ${action.label}`,
            argv: agent.run,
            task: replace(action.task ?? `Use the configured MCP integration to process Boardino artifact {artifactId}. The self-contained export is at {artifactZip}.`),
            focus: false,
          });
          this.notice = `Started ${action.label}`;
          cx.notify();
          return;
        }
        const command = Array.isArray(action.command) ? action.command[0] : action.command;
        const args = [...(Array.isArray(action.command) ? action.command.slice(1) : []), ...(action.args ?? [])].map(replace);
        const result = await exec(command, args, { timeout: action.timeout ?? 120000 });
        if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
        this.notice = action.success ?? `${action.label} completed`;
      } catch (e) {
        this.notice = String(e?.message ?? e) || `${action.label} failed`;
      }
      cx.notify();
    });
  }

  artifactPreview(t, artifact) {
    if (!artifact) return null;
    const content = artifact.content && typeof artifact.content === "object" ? artifact.content : {};
    if (artifact.kind === "whiteboard") {
      const nodes = content.nodes ?? [];
      return v_flex().relative().h(430).min_h(430).overflow_scrollbar().mode("always").rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(div().relative().w(1500).h(900).children(nodes.map((node, index) => v_flex().id(`boardino-preview-node-${node.id ?? index}`).absolute().left(node.x ?? 80).top(node.y ?? 80).w(node.w ?? 260).h(node.h ?? 132).p(12).gap(7).rounded(8).border_1().border_color(t.border).bg(t.raised)
          .child(div().text_size(10).font_semibold().text_color(t.muted).child((node.type ?? "mockup").toUpperCase()))
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(node.title ?? "Untitled"))
          .child(div().text_size(11).text_color(t.dim).child(node.body ?? "")))))
        .when(!nodes.length, (el) => el.child(div().absolute().left(32).top(32).text_size(12).text_color(t.dim).child("Empty unlimited canvas")));
    }
    if (artifact.kind === "slideshow") {
      return v_flex().gap(8).children((content.slides ?? []).map((slide, index) => v_flex().h(190).p(18).gap(8).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(div().text_size(16).text_color(t.foreground).child(slide.title ?? `Slide ${index + 1}`))
        .child(div().text_size(12).text_color(t.dim).child(slide.body ?? ""))));
    }
    if (artifact.kind === "spreadsheet") {
      const columns = content.columns ?? ["A", "B", "C"];
      const rows = content.rows ?? [];
      const row = cells => h_flex().h(28).flex_none().children(cells.map((cell, index) => div().w(150).flex_none().h_full().px(8).flex().items_center().border_1().border_color(t.border).bg(t.raised).text_size(11.5).text_color(t.foreground).child(cell || columns[index] || "")));
      return v_flex().overflow_x_scrollbar().mode("always").children([row(columns), ...rows.map(row)]);
    }
    return v_flex().max_h(430).overflow_y_scrollbar().mode("always").p(16).rounded(8).border_1().border_color(t.border).bg(t.raised)
      .child(div().text_size(12.5).text_color(t.foreground).child(content.markdown || "This artifact is ready for content from any agent."));
  }

  artifactDetail(t, artifact) {
    const href = artifact.url ?? artifact.path;
    const whiteboardTools = artifact.kind === "whiteboard"
      ? h_flex().gap(6)
        .child(this.button(t, "boardino-whiteboard-text", "Add text", (_e, clickCx) => this.addWhiteboardNode(artifact, "text", clickCx)))
        .child(this.button(t, "boardino-whiteboard-mockup", "Add mockup", (_e, clickCx) => this.addWhiteboardNode(artifact, "mockup", clickCx)))
        .child(this.button(t, "boardino-whiteboard-play", "Add play", (_e, clickCx) => this.addWhiteboardNode(artifact, "frame", clickCx)))
      : null;
    return v_flex().gap(8).pt(8)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_size(12).font_semibold().text_color(t.foreground).child(artifact.title))
        .child(this.button(t, "boardino-artifact-export", "Export .zip", (_e, clickCx) => this.exportArtifact(artifact, clickCx)))
        .children(this.localActions.map((action) => this.button(t, `boardino-artifact-action-${action.id}`, action.label, (_e, clickCx) => this.runLocalAction(action, artifact, clickCx))))
        .when(Boolean(href), (el) => el.child(this.button(t, "boardino-artifact-source", "Open source", () => exec("open", [href])))))
      .when(Boolean(whiteboardTools), (el) => el.child(whiteboardTools))
      .when(Boolean(this.notice), (el) => el.child(div().text_size(11).text_color(t.accent).child(this.notice)))
      .child(this.artifactPreview(t, artifact));
  }

  liveChatTerminal(chat, live) {
    for (const key of Object.values(CHAT_SURFACES)) {
      const current = shared(key);
      if (current?.key === this.key && current.chatId === this.chatId(chat)) {
        const attached = live.find((item) => item.address === current.address);
        if (attached) return attached;
      }
    }
    const label = this.chatLabel(chat);
    const resumeId = chat.record?.resumeId;
    return live.find((item) => item.labels?.["boardino.chat"] === label)
      ?? (resumeId ? live.find((item) => terminalResumes(item, resumeId)) : null);
  }

  chatRow(t, chat, live) {
    const tab = chat.tab;
    const terminal = this.liveChatTerminal(chat, live);
    const program = this.programFor(tab) ?? this.agents.find((agent) => agent.key === chat.agentKey) ?? terminal?.program;
    const archived = Boolean(chat.archived);
    const id = this.chatId(chat);
    const working = (terminal?.status ?? tab?.status) === "working";
    const title = meaningfulChatTitle(terminal?.title, chat, program) ?? this.chatTitles[id]
      ?? this.data?.fields?.summary ?? (this.p.title !== this.key ? this.p.title : null) ?? "Untitled chat";
    return h_flex().id(`boardino-chat-${id}`).h(42).px(8).gap(8).rounded(6).bg(this.selectedChatId === id ? t.selected : t.raised)
      .hover((s) => s.bg(t.hover)).cursor_pointer().on_click((_e, clickCx) => this.selectChat(chat, clickCx))
      .child(this.programIcon(program, 16, t.foreground))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12).text_color(t.foreground).child(chat.name))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(title)))
      .when(working, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .child(this.iconButton(t, `boardino-chat-${archived ? "restore" : "archive"}-${id}`, "mods/workspace-chrome/archive.svg", archived ? "Restore chat" : "Archive chat", (_e, clickCx) => archived ? this.restoreChat(chat, clickCx) : this.archiveChat(chat, clickCx)))
      .child(this.iconButton(t, `boardino-chat-delete-${id}`, "mods/board-strip/icons/trash-2.svg", "Delete chat", (_e, clickCx) => this.deleteChat(chat, clickCx)));
  }

  artifactRow(t, artifact, index, cx) {
    const name = artifact.title ?? `Artifact ${index + 1}`;
    const href = artifact.url ?? artifact.path;
    const icons = {
      whiteboard: "mods/workspace-chrome/square-pen.svg",
      document: "mods/workspace-chrome/file-text.svg",
      slideshow: "mods/workspace-chrome/panel-bottom.svg",
      spreadsheet: "mods/workspace-chrome/layers.svg",
      html: "mods/workspace-chrome/file-text.svg",
    };
    const kind = artifact.kind ?? "artifact";
    return h_flex().id(`boardino-artifact-${index}`).h(34).px(9).gap(8).rounded(6).bg(t.raised)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, clickCx) => this.selectArtifact(artifact, clickCx))
      .child(svg(icons[kind] ?? "mods/workspace-chrome/file-text.svg").size(14).flex_none().text_color(t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(11.5).text_color(t.foreground).child(name))
        .child(div().text_size(10).text_color(t.dim).child(`${kind}${artifact.createdAt ? ` · ${when(artifact.createdAt)}` : ""}`)));
  }

  resumeSupported(agentKey) {
    const key = String(agentKey ?? "").toLowerCase();
    return key.includes("codex") || key.includes("claude");
  }

  chatStartMs(record) {
    const value = Date.parse(record?.createdAt ?? "");
    return Number.isFinite(value) ? value : 0;
  }

  resumeArgv(agent, resumeId) {
    if (!agent?.run || !resumeId) return null;
    const base = Array.isArray(agent.run) ? agent.run : [agent.run];
    const key = String(agent.key ?? "").toLowerCase();
    if (key.includes("codex")) return [...base, "resume", resumeId];
    if (key.includes("claude")) return [...base, "--resume", resumeId];
    return null;
  }

  discoverChatSession(record, afterMs, cx, attempt = 0) {
    if (!record?.id || record.resumeId || !this.resumeSupported(record.agentKey)) return;
    if (attempt === 0) {
      if (this.resumeDiscovering.has(record.id)) return;
      this.resumeDiscovering.add(record.id);
    }
    const delay = attempt === 0 ? 700 : 2200;
    cx.timer.after(delay, () => {
      cx.spawn(async (cx) => {
        try {
          const result = await exec(BIN(), [
            "chat", "discover", "--agent-key", record.agentKey,
            "--body", record.task ?? "", "--after-ms", String(afterMs ?? 0), "--json",
          ], { timeout: 30000 });
          if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
          const found = JSON.parse(result.stdout);
          if (found.sessionId) {
            const saved = await exec(BIN(), [
              "chat", "update", "--id", record.id, "--resume-id", found.sessionId, "--json",
            ], { timeout: 30000 });
            if (saved.code !== 0) throw new Error((saved.stderr || saved.stdout).trim());
            const updated = JSON.parse(saved.stdout);
            this.chatRecords = this.chatRecords.map((item) => item.id === updated.id ? updated : item);
            this.resumeDiscovering.delete(record.id);
            cx.notify();
            return;
          }
        } catch (e) {
          if (attempt >= 2) this.notice = String(e?.message ?? e) || "Could not save the agent session";
        }
        if (attempt < 2) {
          this.discoverChatSession(record, afterMs, cx, attempt + 1);
        } else {
          this.resumeDiscovering.delete(record.id);
        }
        cx.notify();
      });
    });
  }

  render(cx) {
    const t = theme();
    if (this.p.githubPane) return this.pullRequestPane(t);
    if (this.p.newSessionMenu) return this.dashboardSessionMenu(t);
    if (this.p.quickChatMenu) return this.quickChatMenu(t);
    if (this.p.chatMenu) {
      const { chat, surface } = this.p.chatMenu;
      const to = surface === "jira" ? "dashboard" : "jira";
      return v_flex().w_full().p(5).bg(t.popover)
        .child(this.button(t, "move-chat-tab", to === "jira" ? isLocalItem(this.key) ? "Move to item pane" : "Move to Jira pane" : "Move to dashboard",
          (_event, clickCx) => to === "dashboard"
            ? this.queueQuickChat({ chat }, clickCx, "dashboard")
            : this.showChatTerminal(chat, clickCx, to)));
    }
    if (this.p.nativeRail) {
      const { activeChats, archivedChats } = this.chats();
      const chats = [...activeChats, ...archivedChats];
      if (this.p.chatId && !chats.some((chat) => this.chatId(chat) === this.p.chatId)) {
        chats.push({ record: { id: this.p.chatId }, name: this.p.chatName || "Agent chat", agentKey: this.p.agentKey });
      }
      return v_flex().size_full().bg(t.background)
        .child(this.workspaceTabBar(t, chats, cx));
    }
    const returning = shared("boardino.dashboardReturn");
    if (returning?.tab && returning.tab === this.activeDashboardTab()?.id && returning.token !== this.returnToken) {
      this.returnToken = returning.token;
      this.sectionId = returning.sectionId === "artifacts" ? "overview" : returning.sectionId;
    }
    const chatLists = this.chats();
    if (this.sectionId.startsWith(ARTIFACT_SECTION)) {
      const artifact = this.artifacts.find(({ id }) => ARTIFACT_SECTION + id === this.sectionId);
      return v_flex().id("boardino-dashboard").size_full().min_h(0).bg(t.background)
        .on_mouse_down("right", (event, clickCx) => this.openPaneMenu(event, clickCx))
        .on_size_change((size, sizeCx) => {
          this.pageWidth = Math.floor(size.width / settings().zoom);
          sizeCx.notify();
        })
        .child(this.workspaceTabBar(t, [...chatLists.activeChats, ...chatLists.archivedChats], cx))
        .child(this.artifactPage(t, artifact, cx));
    }
    const d = this.data;
    const jiraUrl = d?.url ?? this.p.url;
    const fields = d?.fields ?? {};
    const title = fields.summary ?? this.p.title ?? this.key ?? "Item";
    const statusName = fields.status?.name ?? "Unknown";
    const assigneeName = fields.assignee?.displayName ?? "Unassigned";
    const { activeChats, archivedChats } = chatLists;
    const header = h_flex().h(48).px(18).gap(10).items_center().flex_none().border_b(1).border_color(t.border)
      .child(svg("mods/boardino-tabs/square-kanban.svg").size(15).text_color(t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(10).font_semibold().text_color(t.muted).child("BOARDINO DASHBOARD"))
        .child(div().truncate().text_size(12.5).text_color(t.foreground).child(`${this.key} · ${title}`)))
      .when(Boolean(jiraUrl), (el) => el.child(this.button(t, "boardino-dashboard-open", "Open in Jira", () => exec("open", [jiraUrl]))));

    const newChatButtons = h_flex().gap(7).flex_wrap()
      .children(this.agents.map((agent) => this.agentButton(t, agent, (_e, clickCx) => this.newChat(agent, clickCx))));
    const live = terminals().filter((item) => item.state === "live");
    const chatList = v_flex().gap(7)
      .children(activeChats.map((chat) => this.chatRow(t, chat, live)))
      .when(!activeChats.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No active chats linked to this item yet.")))
      .when(Boolean(archivedChats.length), (el) => el
        .child(div().pt(4).text_size(10.5).font_semibold().text_color(t.muted).child(`ARCHIVED · ${archivedChats.length}`))
        .children(archivedChats.map((chat) => this.chatRow(t, chat, live))))
      .child(newChatButtons);
    const chatSection = this.section(t, "AGENT CHATS", chatList);
    const artifactList = this.artifacts.length
      ? v_flex().gap(6).children(this.artifacts.map((artifact, i) => this.artifactRow(t, artifact, i, cx)))
      : div().text_size(12).text_color(this.artifactError ? t.blocked : t.dim).child(this.artifactError ?? "No Boardino artifacts linked to this item yet.");
    const artifactSection = this.section(t, `BOARDINO ARTIFACTS · ${this.artifacts.length}`, artifactList);
    const context = v_flex().gap(6)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("ITEM CONTEXT"))
      .child(div().text_size(12.5).text_color(t.foreground).child(title))
      .child(div().text_size(11.5).text_color(t.dim).child(d ? `${statusName} · ${assigneeName}` : (this.error ?? (this.loading ? "Loading details…" : "Details unavailable"))));
    const sectionBody = this.sectionId === "chats"
      ? v_flex().flex_1().min_h(0).child(this.chatWorkspace(t))
      : v_flex().gap(18).child(chatSection).child(artifactSection).child(context);
    const body = v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always").w_full().max_w(1100).px(24).py(22).gap(18)
      .child(sectionBody);
    return v_flex().id("boardino-dashboard").size_full().min_h(0).bg(t.background)
      .on_mouse_down("right", (event, clickCx) => this.openPaneMenu(event, clickCx))
      .child(this.workspaceTabBar(t, [...activeChats, ...archivedChats], cx))
      .child(header)
      .child(body);
  }
}
