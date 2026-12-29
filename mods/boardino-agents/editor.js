import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { closeOverlay } from "herdr";
import { ENGINES, MODELS, SCHEDULES, TEMPLATES, TRIGGERS, boards, call, refresh } from "./model.js";

const DEFAULT_MINUTES = 60;
const DEFAULT_TIME = "09:00";
const DEFAULT_MODEL = "haiku";
const JIRA_TRIGGERS = ["jira-new", "jira-moved"];

export function initEditor(view) {
  const agent = view.p.agent ?? {};
  const { schedule = { kind: "off" }, trigger = { kind: "off" } } = agent;
  view.form = {
    engine: agent.engine ?? "claude", model: agent.model ?? DEFAULT_MODEL,
    schedule: schedule.kind, trigger: trigger.kind, board: trigger.board ?? boards()[0]?.id ?? "",
    name: InputState.new({ placeholder: "Ticket triager", value: agent.name ?? "" }),
    instructions: TextareaState.new({ placeholder: "Who is this agent? How should it work, and what must it never do?", value: agent.instructions ?? "", rows: 5 }),
    task: TextareaState.new({ placeholder: "What should it do each time it runs?", value: agent.task ?? "", rows: 4 }),
    folder: InputState.new({ placeholder: "Its own folder", value: agent.folder ?? "" }),
    codexModel: InputState.new({ placeholder: "Default model", value: agent.engine === "codex" ? agent.model : "" }),
    minutes: InputState.new({ value: String(schedule.minutes ?? DEFAULT_MINUTES) }),
    time: InputState.new({ placeholder: "HH:MM", value: schedule.time ?? DEFAULT_TIME }),
  };
  view.form.name.focus();
}

function useTemplate(view, template, cx) {
  const { form } = view;
  for (const field of ["name", "instructions", "task"]) form[field].set_value(template[field]);
  form.schedule = template.schedule?.kind ?? "off";
  form.trigger = template.trigger?.kind ?? "off";
  if (template.schedule?.time) form.time.set_value(template.schedule.time);
  cx.notify();
}

function save(view, cx) {
  if (view.saving) return;
  const { form } = view;
  view.saving = true;
  view.error = null;
  cx.notify();
  const body = {
    id: view.p.agent?.id, name: form.name.value(), instructions: form.instructions.value(), task: form.task.value(),
    engine: form.engine, model: form.engine === "codex" ? form.codexModel.value() : form.model, folder: form.folder.value(),
    schedule: { kind: form.schedule, minutes: form.minutes.value(), time: form.time.value() },
    trigger: { kind: form.trigger, board: form.board },
  };
  cx.spawn(async (cx) => {
    try {
      await call("save", [`--body=${JSON.stringify(body)}`]);
      await refresh();
      closeOverlay(view.p.overlay);
    } catch (error) {
      view.error = String(error?.message ?? error);
    }
    view.saving = false;
    cx.notify();
  });
}

export function renderEditor(view, t) {
  const { form } = view;
  const field = (label, control, hint) => v_flex().gap(5).flex_none()
    .child(h_flex().gap(8).items_center()
      .child(div().text_size(11).font_semibold().text_color(t.muted).child(label))
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint))))
    .child(control);
  const input = (state) => Input.new(state).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12);
  const area = (state, height) => div().h(height).p(7).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)
    .child(Textarea.new(state).size_full());
  const chip = (id, label, selected, action) => div().id(`boardino-agent-${id}`).h(26).px(9).rounded(6).flex().items_center().flex_none()
    .text_size(11.5).border_1().border_color(selected ? t.accent : t.border).bg(selected ? t.selected : t.background)
    .text_color(selected ? t.foreground : t.muted).cursor_pointer().hover((el) => el.bg(t.hover)).on_click(action).child(label);
  const chips = (key, options) => h_flex().gap(6).flex_wrap().items_center()
    .children(options.map(([value, label]) => chip(`${key}-${value || "default"}`, label, form[key] === value, (_e, cx) => { form[key] = value; cx.notify(); })));
  const beside = (row, state, suffix) => row.child(div().w(74).child(input(state)))
    .when(Boolean(suffix), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(suffix)));

  let schedule = chips("schedule", SCHEDULES);
  if (form.schedule === "interval") schedule = beside(schedule, form.minutes, "minutes");
  else if (form.schedule !== "off") schedule = beside(schedule, form.time);

  return v_flex().size_full().min_h(0).bg(t.popover).text_color(t.foreground)
    .child(div().px(16).pt(14).pb(10).flex_none().text_size(14).font_semibold().child(view.p.agent ? "Edit agent" : "New agent"))
    .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(12).gap(13)
      .when(!view.p.agent, (el) => el.child(field("START FROM", h_flex().gap(6).flex_wrap()
        .children(TEMPLATES.map((template, index) => chip(`template-${index}`, template.name, false, (_e, cx) => useTemplate(view, template, cx)))))))
      .child(field("NAME", input(form.name)))
      .child(field("ROLE", area(form.instructions, 104), "Its standing instructions"))
      .child(field("TASK", area(form.task, 84), "Sent each time it runs"))
      .child(field("RUNS IN", chips("engine", ENGINES)))
      .child(field("MODEL", form.engine === "codex" ? input(form.codexModel) : chips("model", MODELS)))
      .child(field("SCHEDULE", schedule))
      .child(field("REACT TO", chips("trigger", TRIGGERS), "Checked every 5 minutes"))
      .when(JIRA_TRIGGERS.includes(form.trigger), (el) => el.child(field("BOARD", boards().length
        ? chips("board", boards().map((board) => [board.id, board.name]))
        : div().text_size(11.5).text_color(t.dim).child("Add a Jira board to Boardino first."))))
      .child(field("FOLDER", input(form.folder), "Where it works. Leave empty to give it its own")))
    .child(h_flex().px(16).py(11).gap(8).items_center().flex_none().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(11.5).text_color(t.blocked).child(view.error ?? ""))
      .child(div().id("boardino-agent-cancel").h(28).px(11).rounded(6).flex().items_center().text_size(12).text_color(t.muted)
        .cursor_pointer().hover((el) => el.bg(t.hover)).on_click(() => closeOverlay(view.p.overlay)).child("Cancel"))
      .child(div().id("boardino-agent-save").h(28).px(12).rounded(6).flex().items_center().text_size(12).bg(t.solid).text_color(t.solid_foreground)
        .cursor_pointer().on_click((_e, cx) => save(view, cx)).child(view.saving ? "Saving…" : "Save")));
}
