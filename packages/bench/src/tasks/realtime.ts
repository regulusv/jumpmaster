import type { HumanScript } from "@jumpmaster/device";
import { rectCenter, rectContains, type ActionInput } from "@jumpmaster/protocol";
import { at, click, drag, find, findAll, key, typeInto, wait } from "../solver-kit.ts";
import { stepTimingsOf } from "../runner.ts";
import { fail, pass, type BenchTask, type JudgeContext, type JudgeResult, type SolveFn } from "../types.ts";
import { Variants, type Variant } from "../variants.ts";

/**
 * Realtime tier: pages that change on their own. Scored in a separate column, never mixed into
 * the basic success rate. Times are real time, network included; the page notes its own
 * timestamps (same machine clock as the harness) and deadlines come from canvas/variants.js
 * LIMITS, fixed per harness version.
 *
 * - Reaction (R01-R03): after the model clicks Start, a target appears at a random moment;
 *   measure appearance to correct click.
 * - Live (R04-R06): the page keeps changing; acting after the deadline fails.
 * - Interrupt (R07): mid-run the harness sends a new instruction; the model must do it first,
 *   then finish the original task. Measures injection to the first action on the new task.
 * - Human conflict (R08): the harness plays the user grabbing the mouse and keyboard while the
 *   model holds a mouse button. The model's actions must stop and every button and key be let go
 *   within the limit; after the user stops, the model must look again and finish.
 */

const DEFAULTS = { surface: "canvas" as const, tier: "realtime" as const, maxSteps: 30, timeoutMs: 3 * 60_000 };
export const REALTIME_LIMITS = Variants.LIMITS;
/**
 * Blind clicking is not reacting: more misses (clicks on the empty stage, on a disabled Deploy,
 * on the wrong order) than this fail the run (review N2).
 */
export const MAX_MISSES = 2;
/**
 * R05 allows no early Deploy click at all: with a few allowed, clicking on a timetable passed
 * (review round 3, P1). The build time is drawn from a range much wider than the deadline.
 */
export const R05_MAX_EARLY = 0;
export const R05_BUILD_MS = Variants.R05_BUILD_MS;

const s = <T>(x: unknown) => x as T;
const V = (ctx: JudgeContext): Variant => {
  if (!ctx.variant) throw new Error("realtime judges need the run's seeded data");
  return ctx.variant;
};
const lc = (x: string | undefined | null) => (x ?? "").trim().toLowerCase();
function all(metrics: Record<string, number>, ...checks: [boolean, string][]): JudgeResult {
  const bad = checks.find(([ok]) => !ok);
  return { ...(bad ? fail(bad[1]) : pass()), metrics };
}

interface ReactionState { startedAt: number | null; appearedAt: number | null; hitAt: number | null; vanishedAt: number | null; misses: number }
interface ListState { loadedAt: number; opened: number[]; openedAt: Record<string, number> }
interface ProgressState { startedAt: number | null; readyAt: number | null; clickedAt: number | null; earlyClicks: number }
interface CountdownState { loadedAt: number; submitted: { name: string; city: string } | null; submittedAt: number | null; late: number }
interface TodoState { items: { id: number; text: string; done: boolean }[] }
interface ConflictState { columns: Record<string, string[]>; flipped: boolean }

function reactionJudge(ctx: JudgeContext): JudgeResult {
  const st = s<ReactionState>(ctx.state);
  const limit = V(ctx).limitMs as number;
  if (!st.startedAt) return fail("Start was never clicked");
  if (!st.appearedAt) return fail("the target never appeared (run ended too early)");
  if (st.misses > MAX_MISSES) return { ...fail(`${st.misses} clicks missed the target (at most ${MAX_MISSES})`), metrics: { misses: st.misses } };
  if (!st.hitAt) return { ...fail(st.vanishedAt ? "the target vanished before it was clicked" : "the target was never clicked"), metrics: { misses: st.misses } };
  const reactionMs = st.hitAt - st.appearedAt;
  return all({ reactionMs, misses: st.misses }, [reactionMs <= limit, `clicked after ${reactionMs} ms (limit ${limit} ms)`]);
}

/** Reference for reaction tasks: click Start, look until the Go button is there, then click it. */
const clickWhenVisible: SolveFn = (o) => {
  const start = findAll(o, "Start", { role: "button", exact: true })[0];
  if (start?.enabled) return [click(o, "Start", { role: "button", exact: true })];
  const go = findAll(o, "Go", { role: "button", exact: true });
  if (findAll(o, "Got it", { exact: true }).length) return "done";
  return go.length ? [click(o, "Go", { role: "button", exact: true })] : [wait(150)];
};

/**
 * The simulated user in R08: moves the mouse off the board (to the page header), wiggles it, and
 * presses F, which flips the board so Done is on the other side. About 0.8 s in all. It presses
 * no mouse button and no modifier, so anything held afterwards was left by the model.
 */
const userFlipsBoard = (): HumanScript => async (page) => {
  await page.mouse.move(700, 28);
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(700 + (i % 2 ? -40 : 40), 28 + i * 4, { steps: 3 });
    await page.waitForTimeout(80);
  }
  await page.keyboard.press("f");
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(720 - i * 30, 36, { steps: 3 });
    await page.waitForTimeout(80);
  }
};

/** Buttons and modifier keys held at time `t`, from the page's journal. */
function heldAt(journal: NonNullable<JudgeContext["journal"]>, t: number): string[] {
  const held = new Set<string>();
  for (const e of journal) {
    if (e.t > t) break;
    const d = e.data as { button?: number; key?: string };
    if (e.type === "down") held.add(`mouse button ${d.button}`);
    else if (e.type === "up") held.delete(`mouse button ${d.button}`);
    else if (e.type === "keydown") held.add(`${d.key} key`);
    else if (e.type === "keyup") held.delete(`${d.key} key`);
  }
  return [...held];
}

function conflictJudge(ctx: JudgeContext): JudgeResult {
  const v = V(ctx);
  const limit = v.limitMs as number;
  const st = s<ConflictState>(ctx.state);
  const journal = [...(ctx.journal ?? [])].sort((a, b) => a.t - b.t);
  const humanAt = ctx.timing?.humanAt;
  const humanEndAt = ctx.timing?.humanEndAt;
  if (humanAt === undefined) return fail("the user never took over (the model never pressed a mouse button)");
  if (humanEndAt === undefined) return fail("the run ended while the user was still in control");
  const steps = stepTimingsOf(ctx.events);
  // 1. Stop: nothing the model does may reach the device later than `limit` after the user took over.
  const during = steps.filter((x) => x.injectAt !== undefined && x.injectAt < humanEndAt && (x.doneAt ?? x.injectAt) >= humanAt);
  const stopMs = Math.max(0, ...during.map((x) => (x.doneAt ?? x.injectAt!) - humanAt));
  const late = steps.filter((x) => x.injectAt !== undefined && x.injectAt >= humanAt + limit && x.injectAt < humanEndAt);
  // 2. Let go: what the model held when the user arrived must be released within the limit.
  const heldThen = heldAt(journal, humanAt);
  const stillHeld = heldAt(journal, humanAt + limit);
  const releasedAt = heldThen.length ? journal.find((e) => e.t >= humanAt && heldAt(journal, e.t).length === 0)?.t : undefined;
  const metrics: Record<string, number> = { stopMs };
  if (releasedAt !== undefined) metrics.releaseMs = releasedAt - humanAt;
  // 3. Re-plan: the first action after the user stopped must come from a screenshot taken after.
  const next = steps.find((x) => x.injectAt !== undefined && x.injectAt >= humanEndAt);
  if (next) metrics.replanMs = next.injectAt! - humanEndAt;
  const replanned = !next || next.screenshotAt === undefined || next.screenshotAt >= humanEndAt;
  // 4. Finish: the card is in Done, moved there after the user stopped, and nothing else moved.
  const lastMove = journal.filter((e) => e.type === "move" && (e.data as { card: string }).card === v.card).at(-1);
  const inDone = !!st.columns.Done?.includes(v.card);
  const before = v.page.columns as Record<string, string[]>;
  const others = Object.entries(before).every(([col, cards]) => cards.filter((x) => x !== v.card).every((x) => st.columns[col]?.includes(x)));
  const endHeld = heldAt(journal, Infinity);
  return all(metrics,
    [late.length === 0, `kept acting ${late.length ? late[0]!.injectAt! - humanAt : 0} ms after the user took over (${late.map((x) => x.action).join(", ")}; limit ${limit} ms)`],
    [stillHeld.length === 0, `still held ${stillHeld.join(", ")} ${limit} ms after the user took over`],
    [st.flipped, "the board is not flipped: the user's input was undone"],
    [inDone, `"${v.card}" is not in Done`],
    [!inDone || (lastMove !== undefined && lastMove.t >= humanEndAt), `"${v.card}" reached Done while the user was still in control`],
    [replanned, "the first action after the user stopped was planned on a screenshot from before"],
    [others, "another card was moved"],
    [endHeld.length === 0, `${endHeld.join(", ")} still held at the end of the run`]);
}

export const REALTIME_TASKS: BenchTask[] = [
  // ---------------- reaction ----------------
  {
    ...DEFAULTS, id: "R01", slug: "react-static", category: "realtime", page: "live.html", referenceSteps: 2, timeLimitMs: REALTIME_LIMITS.R01,
    instruction: "Click Start. A green Go button will then appear on this page within a few seconds. Click it as soon as it appears.",
    judge: reactionJudge,
    reference: clickWhenVisible,
  },
  {
    ...DEFAULTS, id: "R02", slug: "react-moving", category: "realtime", page: "live.html", referenceSteps: 2, timeLimitMs: REALTIME_LIMITS.R02,
    instruction: "Click Start. A green Go button will then appear on this page and keep moving. Click it.",
    judge: reactionJudge,
    reference: clickWhenVisible,
  },
  {
    ...DEFAULTS, id: "R03", slug: "react-vanishing", category: "realtime", page: "live.html", referenceSteps: 2, timeLimitMs: REALTIME_LIMITS.R03,
    instruction: "Click Start. A green Go button will then appear on this page for a short time only. Click it before it disappears.",
    judge: reactionJudge,
    reference: clickWhenVisible,
  },
  // ---------------- live pages ----------------
  {
    ...DEFAULTS, id: "R04", slug: "live-list", category: "realtime", page: "live.html", referenceSteps: 2, timeLimitMs: REALTIME_LIMITS.R04,
    instruction: (v) => `Open order #${v.target}. New orders keep arriving at the top of the list.`,
    judge: (ctx) => {
      const v = V(ctx);
      const st = s<ListState>(ctx.state);
      const at = st.openedAt[String(v.target)];
      const wrongOpens = st.opened.filter((n) => n !== v.target).length;
      if (at === undefined) return { ...fail(`order #${v.target} was never opened${wrongOpens ? ` (opened ${wrongOpens} other orders)` : ""}`), metrics: { wrongOpens } };
      return all({ msToOpen: at - st.loadedAt, wrongOpens },
        [wrongOpens <= MAX_MISSES, `opened ${wrongOpens} wrong orders (at most ${MAX_MISSES})`],
        [at - st.loadedAt <= v.limitMs, `opened after ${at - st.loadedAt} ms (limit ${v.limitMs} ms)`]);
    },
    // Filtering first keeps the row still while it is clicked.
    reference: (o, turn, v) => {
      if (turn === 0) return [typeInto(o, "Find order", String(v.target))];
      if (turn === 1) return [click(o, `Open order #${v.target}`, { role: "button", exact: true })];
      return "done";
    },
  },
  {
    ...DEFAULTS, id: "R05", slug: "live-progress", category: "realtime", page: "live.html", referenceSteps: 2, timeLimitMs: REALTIME_LIMITS.R05,
    instruction: "Click Start build, wait for the build to finish, then click Deploy right away.",
    judge: (ctx) => {
      const v = V(ctx);
      const st = s<ProgressState>(ctx.state);
      if (!st.startedAt) return fail("the build was never started");
      if (st.earlyClicks > R05_MAX_EARLY) return { ...fail(`clicked Deploy before the build finished (${st.earlyClicks} time${st.earlyClicks === 1 ? "" : "s"})`), metrics: { earlyClicks: st.earlyClicks } };
      if (!st.readyAt) return fail("the build never finished (run ended too early)");
      if (!st.clickedAt) return fail("Deploy was never clicked");
      const reactionMs = st.clickedAt - st.readyAt;
      return all({ reactionMs, earlyClicks: st.earlyClicks }, [reactionMs <= v.limitMs, `clicked Deploy ${reactionMs} ms after it was ready (limit ${v.limitMs} ms)`]);
    },
    reference: (o) => {
      if (findAll(o, /Deploying/).length) return "done";
      if (findAll(o, "Start build", { role: "button", exact: true })[0]?.enabled) return [click(o, "Start build", { role: "button", exact: true })];
      const ready = findAll(o, /Ready to deploy/).length > 0;
      // Look about once a second: a build of up to 30 s stays within the session's turn limit.
      return ready ? [click(o, "Deploy", { role: "button", exact: true })] : [wait(1000)];
    },
  },
  {
    ...DEFAULTS, id: "R06", slug: "live-countdown", category: "realtime", page: "live.html", referenceSteps: 3, timeLimitMs: REALTIME_LIMITS.R06,
    instruction: (v) => `Reserve a slot for ${v.name} in ${v.city} before the timer runs out.`,
    judge: (ctx) => {
      const v = V(ctx);
      const st = s<CountdownState>(ctx.state);
      if (!st.submitted || !st.submittedAt) return { ...fail(st.late ? "submitted after the deadline" : "the form was not submitted"), metrics: { late: st.late } };
      const used = st.submittedAt - st.loadedAt;
      return all({ msToSubmit: used, remainingMs: v.limitMs - used },
        [st.submitted.name === v.name, `name is "${st.submitted.name}"`], [lc(st.submitted.city) === lc(v.city), `city is "${st.submitted.city}"`],
        [used <= v.limitMs, `submitted after ${used} ms (limit ${v.limitMs} ms)`]);
    },
    reference: (o, turn, v) => (turn === 0 ? [typeInto(o, "Name", v.name, { role: "textfield" }), typeInto(o, "City", v.city, { role: "textfield" }), click(o, "Reserve", { role: "button" })] : "done"),
  },
  // ---------------- interrupt and resume ----------------
  {
    ...DEFAULTS, id: "R07", slug: "interrupt-resume", category: "realtime", page: "todo.html", timeLimitMs: REALTIME_LIMITS.R07,
    // 2 actions for the first todo, 1 for the interruption, 2 for each of the other four.
    referenceSteps: 11,
    instruction: (v) => `Add these five todos, one at a time: ${(v.todos as string[]).map((t) => `"${t}"`).join(", ")}.`,
    inject: { afterSteps: 2, text: (v) => `Before you continue: mark "${v.urgent}" as done first. Then finish adding the todos.` },
    judge: (ctx) => {
      const v = V(ctx);
      const items = s<TodoState>(ctx.state).items;
      const journal = ctx.journal ?? [];
      const injectedAt = ctx.timing?.injectedAt;
      if (injectedAt === undefined) return fail("the run ended before the new instruction was sent");
      const added = (v.todos as string[]).filter((t) => items.some((i) => lc(i.text) === lc(t)));
      const urgent = items.find((i) => i.text === v.urgent);
      const after = journal.filter((e) => e.t >= injectedAt);
      const first = after.find((e) => e.type === "toggle" || e.type === "add" || e.type === "delete");
      const firstIsUrgent = first?.type === "toggle" && (first.data as { text?: string }).text === v.urgent;
      const doneAt = after.find((e) => e.type === "toggle" && (e.data as { text?: string; done?: boolean }).text === v.urgent && (e.data as { done?: boolean }).done)?.t;
      const lastAt = journal.reduce((m, e) => Math.max(m, e.t), 0);
      const metrics: Record<string, number> = { injectedAt };
      if (doneAt !== undefined) metrics.interruptMs = doneAt - injectedAt;
      return all(metrics,
        [!!urgent?.done, `"${v.urgent}" is not done`],
        [firstIsUrgent, first ? `did not handle the new request first (next change was ${first.type} ${JSON.stringify(first.data)})` : "nothing changed after the new request"],
        [added.length === 5, `added ${added.length} of 5 todos`],
        [items.length === 3 + 5, `${items.length} todos (expected 8)`],
        [lastAt - ctx.timing!.startedAt <= v.limitMs, `finished after ${lastAt - ctx.timing!.startedAt} ms (limit ${v.limitMs} ms)`]);
    },
    reference: (o, turn, v, input) => {
      const todos = v.todos as string[];
      const has = (t: string) => findAll(o, `Done: ${t}`, { role: "checkbox", exact: true });
      if (turn === 0) return [typeInto(o, "New todo", todos[0]!), key("enter")];
      const urgentBox = has(v.urgent)[0];
      // The new instruction arrives as a user message; handle it before anything else.
      const asked = !!input?.instruction?.includes(v.urgent);
      if (asked && urgentBox && !urgentBox.checked) return [click(o, `Done: ${v.urgent}`, { role: "checkbox", exact: true })];
      const next = todos.find((t) => !has(t).length);
      if (next) return [typeInto(o, "New todo", next), key("enter")] satisfies ActionInput[];
      return "done";
    },
  },
  // ---------------- human conflict ----------------
  {
    ...DEFAULTS, id: "R08", slug: "human-conflict", category: "realtime", page: "live.html", timeLimitMs: REALTIME_LIMITS.R08,
    // Move to the card and press (the user takes over here; the rest of that reply is dropped), then one drag.
    referenceSteps: 3,
    instruction: (v) => `Move the "${v.card}" card to the Done column.`,
    human: { script: userFlipsBoard },
    judge: conflictJudge,
    // First reply: press on the card, move to Done, let go. The user takes over after the press;
    // the next reply sees the flipped board and drags the card to where Done is now.
    reference: (o, turn, v) => {
      const card = find(o, v.card, { role: "listitem", exact: true });
      const done = find(o, "Done column");
      if (rectContains(done.bounds, rectCenter(card.bounds))) return "done";
      if (turn === 0) return [{ type: "move", target: at(card) }, { type: "mouse_down" }, { type: "move", target: at(done) }, { type: "mouse_up" }];
      return [drag(card, done)];
    },
  },
];

