import { exec, home, setShared, shared, terminals } from "herdr";

const BIN = () => `${home()}/.config/boardino/bin/boardino`;
const STORE = "boardino.agents";
const BOARDS = "boardino.agentBoards";
const RUN_LABEL = "boardino.run";
const SEEN = "boardino.seenAgentRuns";

export const ENGINES = [["claude", "Claude Code"], ["codex", "Codex"]];
export const MODELS = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"], ["", "Default"]];
export const SCHEDULES = [["off", "Off"], ["interval", "Every…"], ["daily", "Daily"], ["weekdays", "Weekdays"]];
export const TRIGGERS = [["off", "Off"], ["jira-new", "New Jira item"], ["jira-moved", "Jira status change"], ["review-request", "PR review request"]];
export const STATUS_NAMES = { blocked: "Needs you", working: "Working", starting: "Starting", done: "Done", idle: "Idle", ended: "Ended" };
const REASONS = { chat: "Chat", manual: "Run now", schedule: "Schedule", event: "Change" };
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const URGENCY = ["blocked", "working", "starting", "done"];

export const TEMPLATES = [
  { name: "Ticket triager", trigger: { kind: "jira-new" },
    instructions: "You triage new work. You read each item closely, find the code or docs it touches, and point out what is missing or unclear. You never change tickets or code.",
    task: "For each new item, give me a two-sentence summary, the likely area of the code, open questions, and a rough size." },
  { name: "PR reviewer", trigger: { kind: "review-request" },
    instructions: "You are a careful code reviewer. You look for real bugs and risky changes first, and skip style nits. You never post comments or approve anything yourself.",
    task: "Review each pull request that was assigned to me. List problems by severity with file and line, then say whether you would approve it." },
  { name: "Daily planner", schedule: { kind: "weekdays", time: "09:00" },
    instructions: "You help me plan my day. You are brief and practical. You only read; you never change tickets, code, or calendars.",
    task: "Look at my open tickets and pull requests. Tell me the three things to do first today, and anything that is blocked." },
];

export function store() {
  return shared(STORE) ?? { agents: [], runs: [] };
}

export function boards() {
  return shared(BOARDS) ?? [];
}

export async function call(action, args = []) {
  const result = await exec(BIN(), ["agents", action, ...args, "--json"], { timeout: 60000 });
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().replace(/^boardino: /, "") || "The agent helper did not respond.");
  return JSON.parse(result.stdout);
}

export async function refresh() {
  const data = await call("list");
  setShared(BOARDS, data.boards);
  setShared(STORE, { agents: data.agents, runs: data.runs });
}

export function runStatuses() {
  const seen = shared(SEEN) ?? {};
  return new Map(terminals().filter((item) => item.state === "live" && item.labels?.[RUN_LABEL]).map((item) => {
    const id = item.labels[RUN_LABEL];
    return [id, item.status === "done" && seen[id] ? "idle" : item.status ?? "starting"];
  }));
}

export function agentStatus(agentId, statuses) {
  const mine = store().runs.filter((run) => run.agentId === agentId).map((run) => statuses.get(run.id));
  return URGENCY.find((status) => mine.includes(status)) ?? "idle";
}

export function statusColor(t, status) {
  return t[status === "starting" ? "working" : status] ?? t.dim;
}

export function runReason(run) {
  const count = run.events?.length ?? 0;
  return count ? `${count} ${count === 1 ? "change" : "changes"}` : REASONS[run.reason] ?? run.reason;
}

export function scheduleText({ schedule }) {
  if (schedule.kind === "interval") {
    const hours = schedule.minutes / 60;
    return Number.isInteger(hours) ? `Every ${hours === 1 ? "hour" : `${hours} hours`}` : `Every ${schedule.minutes} minutes`;
  }
  if (schedule.kind === "off") return null;
  return `${schedule.kind === "daily" ? "Daily" : "Weekdays"} at ${schedule.time}`;
}

export function triggerText({ trigger }) {
  if (trigger.kind === "off") return null;
  const name = TRIGGERS.find(([kind]) => kind === trigger.kind)?.[1] ?? trigger.kind;
  const board = trigger.board && boards().find((item) => item.id === trigger.board)?.name;
  return `On ${name.replace(/^New/, "new")}${board ? ` in ${board}` : ""}`;
}

export function clock(seconds) {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  return date.toDateString() === new Date().toDateString() ? time
    : `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`;
}
