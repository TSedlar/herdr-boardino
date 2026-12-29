import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, home, nextCommand, notify, panes, run, setShared, shared, spaces, terminals } from "herdr";

const MOD = "boardino-agents";
const STORE = "boardino.agents";
const TAB_NAME = "Proactive Agents";
const RUN_LABEL = "boardino.run";
const SEEN = "boardino.seenAgentRuns";
const OPEN_COMMAND = "open-";
const TICK_MS = 30000;
const STATUS_MS = 2000;

const helper = (args) => exec(`${home()}/.config/boardino/bin/boardino`, ["agents", ...args, "--json"], { timeout: 180000 });

function liveRuns() {
  return terminals().filter((item) => item.state === "live" && item.labels?.[RUN_LABEL])
    .map((item) => ({ id: item.labels[RUN_LABEL], status: item.status ?? "starting" }));
}

function visibleRun() {
  const chat = shared("boardino.nativeChat");
  const tab = spaces().find((space) => space.active)?.tabs.find((item) => item.active)?.id;
  return chat?.agentId && chat.tab === tab ? chat.chatId : null;
}

async function tick() {
  const viewing = visibleRun();
  const result = await helper(["tick", ...(viewing ? ["--id", viewing] : [])]);
  if (result.code !== 0) throw new Error(result.stderr.trim());
  const { agents, runs } = JSON.parse(result.stdout);
  setShared(STORE, { agents, runs });
}

// A hidden terminal reports "done" until its next turn, so remember which results were on screen.
function markSeen(now) {
  const before = shared(SEEN) ?? {};
  const visible = visibleRun();
  const seen = Object.fromEntries([...now].filter(([id, status]) => status === "done" && (before[id] || id === visible)).map(([id]) => [id, true]));
  if (Object.keys(seen).join() !== Object.keys(before).join()) setShared(SEEN, seen);
}

function announce(view) {
  const now = new Map(liveRuns().map(({ id, status }) => [id, status]));
  const before = view.runStatuses;
  view.runStatuses = now;
  markSeen(now);
  if (!before) return;
  const { agents = [], runs = [] } = shared(STORE) ?? {};
  for (const [id, status] of now) {
    if (status === before.get(id) || !["blocked", "done"].includes(status) || id === visibleRun()) continue;
    const chat = runs.find((item) => item.id === id);
    const agent = agents.find((item) => item.id === chat?.agentId);
    if (!agent) {
      // Not loaded yet, so announce it on a later pass.
      now.delete(id);
      continue;
    }
    notify({ title: `${agent.name} ${status === "blocked" ? "needs you" : "finished"}`, body: chat.name,
      level: status === "blocked" ? "warning" : "success", action: { name: `boardino-status.${OPEN_COMMAND}${id}` } });
  }
}

export function openAgents(runId) {
  const active = spaces().find((space) => space.active);
  if (!active) return;
  const chat = runId && shared(STORE)?.runs.find((item) => item.id === runId);
  if (chat) setShared("boardino.agentsView", { agentId: chat.agentId, runId });
  const existing = panes().find((pane) => pane.mod === MOD);
  if (existing) run("tab.select", { id: existing.tab });
  else run("tab.new", { space: active.id, name: TAB_NAME, mod: MOD });
}

export function initProactive(view, cx) {
  if (checking()) return;
  const check = (cx) => {
    if (view.ticking) return;
    view.ticking = true;
    cx.spawn(async (cx) => {
      try {
        await tick();
        view.proactiveError = null;
      } catch (error) {
        view.proactiveError = String(error?.message ?? error);
      }
      view.ticking = false;
      cx.notify();
    });
  };
  check(cx);
  cx.timer.every(TICK_MS, (cx) => {
    if (shared(STORE)?.agents.some((agent) => agent.enabled)) check(cx);
  });
  cx.timer.every(STATUS_MS, () => announce(view));
  cx.spawn(async () => {
    for (;;) {
      const command = await nextCommand();
      if (command.startsWith(OPEN_COMMAND)) openAgents(command.slice(OPEN_COMMAND.length));
    }
  });
}

export function proactiveItem(view, t) {
  const seen = shared(SEEN) ?? {};
  const statuses = liveRuns().filter(({ id, status }) => !(status === "done" && seen[id])).map(({ status }) => status);
  const count = (...names) => statuses.filter((status) => names.includes(status)).length;
  const needs = count("blocked");
  const working = count("working", "starting");
  const done = count("done");
  const color = view.proactiveError || needs ? t.blocked : working ? t.working : done ? t.done : t.dim;
  const note = needs ? `${needs} ${needs === 1 ? "needs" : "need"} you` : working ? `${working} working` : done ? `${done} done` : null;
  return h_flex().id("boardino-proactive-agents").flex_none().gap(6).items_center().px(4).rounded(4).cursor_pointer()
    .hover((el) => el.bg(t.hover)).tooltip(view.proactiveError ? `Agent check failed: ${view.proactiveError}` : "Open Proactive Agents")
    .on_click(() => openAgents())
    .child(svg("icons/agent.svg").size(13)).child(TAB_NAME)
    .child(div().size(6).rounded(3).bg(color))
    .when(Boolean(note), (el) => el.child(div().text_color(color).child(note)));
}
