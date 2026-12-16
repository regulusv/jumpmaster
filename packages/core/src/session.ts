import { randomUUID } from "node:crypto";
import {
  describeAction,
  EFFECTFUL_ACTIONS,
  rectCenter,
  type Action,
  type AxElement,
  type CallResult,
  type CoordinateSpace,
  type Device,
  type DeviceActionInput,
  type DeviceEvent,
  type DrivingMode,
  type Observation,
  type ObserveOptions,
  type Pilot,
  type PilotEvent,
  type SessionEvent,
  type SessionOutcome,
  type Target,
  type Usage,
  type VendorSafetySignal,
} from "@anydive/protocol";
import { fromScreen, regionToScreen } from "./coords.ts";
import { costOf, type Pricing } from "./cost.ts";
import type { PolicyEngine } from "./policy.ts";
import { describeElement, resolveTarget, type Grounder, type Resolution } from "./resolver.ts";
import { matchReflex, type Reflex } from "./reflex.ts";
import { SessionStateMachine } from "./state.ts";

/* ---------------------------------------------------------------------------------------------- */

export interface ConfirmRequest {
  action: Action;
  description: string;
  reasons: string[];
  element?: AxElement;
  /** Countdown before auto-approve; undefined = wait for an explicit answer. */
  countdownMs?: number;
}

export interface Confirmer {
  confirm(req: ConfirmRequest, signal: AbortSignal): Promise<boolean>;
  /** Answer a model's question to the user. undefined = no answer. */
  ask?(question: string, signal: AbortSignal): Promise<string | undefined>;
}

export const autoApprove: Confirmer = { confirm: async () => true };
export const autoReject: Confirmer = { confirm: async () => false };

export interface PilotSlot {
  ref: string;
  create(): Pilot;
  pricing?: Pricing;
  coordinateSpace: CoordinateSpace;
  /** The pilot accepts a turn without a new screenshot (used by the fast loop). */
  framesOptional?: boolean;
}

/** Fast loop for modes B-D (spec: at most 3 actions per reply, frames only on change). */
export interface FastLoopOptions {
  maxActionsPerTurn: number;
}

export interface SessionOptions {
  device: Device;
  /** Primary pilot first, then fallbacks (switched to on errors and refusals). */
  pilots: PilotSlot[];
  drivingMode: DrivingMode;
  sessionMode?: "auto" | "step" | "guide";
  policy: PolicyEngine;
  confirmer: Confirmer;
  observe: ObserveOptions;
  grounder?: Grounder;
  maxSteps?: number;
  maxTurns?: number;
  timeoutMs?: number;
  maxCostUsd?: number;
  confirmCountdownMs?: number;
  settle?: { quietMs: number; timeoutMs: number };
  /** Resume automatically this long after the last human input. undefined = wait for resume(). */
  autoResumeAfterMs?: number;
  /**
   * Fast loop: at most `maxActionsPerTurn` actions per model reply, no new screenshot when the
   * screen did not change (if the pilot allows), and the rest of a reply is dropped when the screen
   * stops matching what the model saw. Every action still goes through policy and target checks.
   */
  fastLoop?: FastLoopOptions;
  /** Local reflexes ("scroll down", "copy") run without a model call, through policy. Interactive use only. */
  reflexes?: boolean;
  onEvent?: (e: SessionEvent) => void;
  onObservation?: (o: Observation, purpose: "turn" | "screenshot" | "zoom") => void;
  now?: () => number;
}

interface TurnCtl {
  abort: AbortController;
  /** Effectful actions already sent to the device in this turn. */
  effects?: number;
  reason?: "paused" | "estop" | "message" | "stop" | "timeout";
}

export class Session {
  readonly id = randomUUID();
  readonly sm = new SessionStateMachine();
  readonly opts: Required<Pick<SessionOptions, "maxSteps" | "maxTurns" | "timeoutMs" | "maxCostUsd" | "sessionMode">> & SessionOptions;

  #pilotIndex = 0;
  #pilot: Pilot | undefined;
  #usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  #cost = 0;
  #steps = 0;
  #turns = 0;
  #latencies: number[] = [];
  #turnCtl: TurnCtl | undefined;
  #pendingMessages: string[] = [];
  #stopRequested = false;
  #resumeWaiters: (() => void)[] = [];
  #lastHuman = -Infinity;
  #unsub: (() => void) | undefined;
  #now: () => number;
  #lastText = "";
  /** Element a mouse_down passed policy on; the matching mouse_up does not ask again. */
  #pressedOn: string | undefined;
  /** Fast loop: the last frame the model saw, to skip sending an identical one. */
  #lastSentFrame: string | undefined;

  constructor(opts: SessionOptions) {
    if (opts.pilots.length === 0) throw new Error("at least one pilot is required");
    this.opts = {
      maxSteps: 60,
      maxTurns: 40,
      timeoutMs: 10 * 60_000,
      maxCostUsd: Infinity,
      sessionMode: "auto",
      ...opts,
    };
    this.#now = opts.now ?? Date.now;
    this.sm.onChange((from, to, reason) => this.#emit({ type: "state", at: this.#now(), from, to, reason }));
  }

  get state() {
    return this.sm.state;
  }

  /** New instruction from the user: interrupts the current model turn and replans. */
  sendMessage(text: string): void {
    this.#pendingMessages.push(text);
    this.#emit({ type: "user_message", at: this.#now(), text });
    this.#interrupt("message");
    this.#wakeResume();
  }

  /** User pressed stop (not an emergency stop). */
  stop(): void {
    this.#stopRequested = true;
    this.#interrupt("stop");
    this.#wakeResume();
  }

  /** Resume after a human-input pause. */
  resume(): void {
    this.#wakeResume();
  }

  async run(task: string, signal?: AbortSignal): Promise<SessionOutcome> {
    const started = this.#now();
    const deadline = started + this.opts.timeoutMs;
    const hello = await this.opts.device.hello();
    this.#unsub = this.opts.device.onEvent((e) => this.#onDeviceEvent(e));
    signal?.addEventListener("abort", () => this.stop(), { once: true });
    this.#pilot = this.opts.pilots[0]!.create();
    this.#emit({
      type: "session_start",
      at: started,
      sessionId: this.id,
      task,
      pilot: this.#pilot.ref,
      mode: this.opts.drivingMode,
      device: hello.kind,
    });

    let outcome: Omit<SessionOutcome, "steps" | "turns" | "usage" | "costUsd" | "medianTurnLatencyMs" | "durationMs"> | undefined;
    let instruction: string | undefined = task;
    let note: string | undefined;
    let results: CallResult[] = [];

    try {
      this.sm.to("planning", "task received");
      const whole = this.opts.reflexes ? matchReflex(task) : undefined;
      if (whole) {
        const r = await this.#runReflex(whole);
        outcome = r.ok ? { status: "success", summary: `Done locally: ${whole.name}.` } : { status: "failure", summary: r.text };
      }
      let obs = await this.#observe("turn");

      while (!outcome) {
        if (this.#isEstopped()) {
          outcome = { status: "estopped", summary: "emergency stop" };
          break;
        }
        if (this.#stopRequested) {
          outcome = { status: "stopped", summary: "stopped by the user" };
          break;
        }
        if (this.#now() > deadline) {
          outcome = { status: "timeout", summary: `no result within ${Math.round(this.opts.timeoutMs / 1000)}s` };
          break;
        }
        if (this.#steps >= this.opts.maxSteps) {
          outcome = { status: "step_limit", summary: `stopped after ${this.#steps} actions` };
          break;
        }
        if (this.#turns >= this.opts.maxTurns) {
          outcome = { status: "step_limit", summary: `stopped after ${this.#turns} model turns` };
          break;
        }
        if (this.#cost >= this.opts.maxCostUsd) {
          outcome = { status: "cost_limit", summary: `cost limit $${this.opts.maxCostUsd} reached` };
          break;
        }
        if (this.#pendingMessages.length) {
          const messages = this.#pendingMessages.splice(0);
          const forModel: string[] = [];
          for (const m of messages) {
            const reflex = this.opts.reflexes ? matchReflex(m) : undefined;
            if (!reflex) {
              forModel.push(m);
              continue;
            }
            const r = await this.#runReflex(reflex);
            note = [note, r.ok ? `The user asked to ${reflex.name}; that was done without you.` : `The user asked to ${reflex.name}; it did not run (${r.text}).`]
              .filter(Boolean)
              .join(" ");
          }
          instruction = [instruction, ...forModel].filter(Boolean).join("\n") || undefined;
          if (!forModel.length && messages.length) obs = await this.#observe("turn");
        }

        let turnObs = obs;
        if (this.opts.fastLoop && this.opts.pilots[this.#pilotIndex]!.framesOptional && obs.frame) {
          // Fast loop: an unchanged screen is not sent again.
          if (obs.frame.data === this.#lastSentFrame && !results.some((r) => r.image)) {
            turnObs = { ...obs, frame: undefined };
            note = [note, "The screen has not changed since your last screenshot."].filter(Boolean).join(" ");
          }
        }
        if (turnObs.frame) this.#lastSentFrame = turnObs.frame.data;

        const turn = await this.#runTurn({ instruction, observation: turnObs, results, note }, obs);
        instruction = undefined;
        note = turn.note;
        results = turn.results;

        if (turn.finished) {
          outcome = turn.finished;
          break;
        }
        if (turn.interrupt === "estop") continue;
        if (turn.interrupt === "stop") continue;
        if (turn.interrupt === "paused") {
          this.sm.to("paused", "human input");
          await this.#waitForResume();
          if (this.#isEstopped() || this.#stopRequested) continue;
          this.sm.to("planning", "resumed");
          note = [note, "The user used the mouse or keyboard and then let you continue. Re-check the screen before acting."]
            .filter(Boolean)
            .join(" ");
        } else if (turn.fatal) {
          outcome = turn.fatal;
          break;
        } else {
          this.sm.to("planning", "next turn");
        }
        const settle = this.opts.settle ?? { quietMs: 150, timeoutMs: 3000 };
        await this.opts.device.waitForStable(settle);
        obs = await this.#observe("turn");
      }
    } catch (err) {
      outcome = { status: "error", summary: err instanceof Error ? err.message : String(err) };
      this.#emit({ type: "error", at: this.#now(), message: outcome.summary });
    } finally {
      this.#unsub?.();
      if (this.sm.state !== "estopped" && this.sm.can("done")) this.sm.to("done", outcome?.status);
    }

    const full: SessionOutcome = {
      ...outcome!,
      steps: this.#steps,
      turns: this.#turns,
      usage: { ...this.#usage },
      costUsd: round6(this.#cost),
      medianTurnLatencyMs: median(this.#latencies),
      durationMs: this.#now() - started,
    };
    this.#emit({ type: "session_end", at: this.#now(), outcome: full });
    return full;
  }

  /* ------------------------------------------------------------------------------------------ */

  async #runTurn(input: { instruction?: string; observation: Observation; results: CallResult[]; note?: string }, full: Observation = input.observation): Promise<{
    results: CallResult[];
    note?: string;
    finished?: { status: SessionOutcome["status"]; summary: string };
    fatal?: { status: SessionOutcome["status"]; summary: string };
    interrupt?: TurnCtl["reason"];
  }> {
    const pilot = this.#pilot!;
    const ctl: TurnCtl = { abort: new AbortController() };
    this.#turnCtl = ctl;
    const turnNo = ++this.#turns;
    const t0 = this.#now();
    let firstActionAt: number | undefined;
    this.#emit({ type: "model_turn_start", at: t0, turn: turnNo });

    const order: string[] = [];
    const byCall = new Map<string, CallResult>();
    const executed: string[] = [];
    let halted = false;
    let done: { success: boolean; summary: string } | undefined;
    let endReason = "end_turn";
    let sawAction = false;
    let refusal: string | undefined;
    let error: unknown;
    let actionsRun = 0;
    let capped = false;
    const maxActions = this.opts.fastLoop?.maxActionsPerTurn ?? Infinity;
    // Coordinates and target checks use the full observation; a fast-loop turn may have been sent without the frame.
    const ref = full;

    const record = (callId: string, r: Omit<CallResult, "callId">) => {
      const prev = byCall.get(callId);
      if (!prev) {
        order.push(callId);
        byCall.set(callId, { callId, ...r });
        return;
      }
      prev.ok = prev.ok && r.ok;
      prev.halted = prev.halted || r.halted;
      prev.text = prev.text === "OK" ? r.text : r.text === "OK" ? prev.text : `${prev.text}; ${r.text}`;
      if (r.image) prev.image = r.image;
      if (r.acknowledgedSafety !== undefined) prev.acknowledgedSafety = r.acknowledgedSafety;
    };

    try {
      for await (const ev of pilot.turn(input, ctl.abort.signal) as AsyncIterable<PilotEvent>) {
        if (ctl.reason) break;
        switch (ev.type) {
          case "text":
            this.#lastText = ev.text;
            this.#emit({ type: "model_text", at: this.#now(), text: ev.text });
            break;
          case "usage":
            this.#addUsage(ev.usage, ev.model);
            break;
          case "refusal":
            refusal = ev.message;
            this.#emit({ type: "refusal", at: this.#now(), message: ev.message });
            break;
          case "invalid":
            if (ev.callId) record(ev.callId, { ok: false, text: `could not parse your action: ${ev.message}` });
            this.#emit({ type: "error", at: this.#now(), message: `invalid model output: ${ev.message}` });
            break;
          case "turn_end":
            endReason = ev.reason;
            break;
          case "action": {
            sawAction = true;
            firstActionAt ??= this.#now();
            this.#emit({ type: "action_proposed", at: this.#now(), callId: ev.callId, seq: ev.seq, action: ev.action });
            if (halted) {
              const why = capped ? `the fast loop runs at most ${maxActions} actions per reply. Look at the new screen and continue.` : "an earlier action in this turn failed.";
              record(ev.callId, { ok: false, halted: true, text: `Not executed: ${why}` });
              break;
            }
            if (ev.action.type === "done") {
              done = { success: ev.action.success, summary: ev.action.summary };
              record(ev.callId, { ok: true, text: "OK" });
              break;
            }
            if (actionsRun >= maxActions) {
              record(ev.callId, { ok: false, halted: true, text: `Not executed: the fast loop runs at most ${maxActions} actions per reply. Look at the new screen and continue.` });
              this.#emit({ type: "action_result", at: this.#now(), callId: ev.callId, seq: ev.seq, ok: false, message: "dropped (fast loop limit)", ms: 0 });
              halted = capped = true;
              break;
            }
            actionsRun++;
            if (this.sm.state === "planning") this.sm.to("executing");
            const t = this.#now();
            const r = await this.#execute(ev.callId, ev.seq, ev.action, ref, ev.safety, ctl);
            if (EFFECTFUL_ACTIONS.has(ev.action.type)) this.#steps++;
            this.#emit({ type: "action_result", at: this.#now(), callId: ev.callId, seq: ev.seq, ok: r.ok, message: r.text, ms: this.#now() - t });
            record(ev.callId, r);
            if (r.ok) executed.push(describeAction(ev.action));
            else halted = true;
            if (ctl.reason) break;
            break;
          }
        }
        if (ctl.reason) break;
      }
    } catch (err) {
      if (!ctl.reason) error = err;
    } finally {
      this.#turnCtl = undefined;
    }

    const latency = (firstActionAt ?? this.#now()) - t0;
    this.#latencies.push(latency);
    this.#emit({
      type: "model_turn_end",
      at: this.#now(),
      turn: turnNo,
      latencyMs: latency,
      firstActionMs: firstActionAt ? firstActionAt - t0 : undefined,
      reason: ctl.reason ?? (error ? "error" : endReason),
    });
    const results = order.map((id) => byCall.get(id)!);

    if (ctl.reason) {
      // The pilot discards an interrupted turn. Tell the model what already happened on screen.
      const note = executed.length
        ? `Your previous response was interrupted after these actions had run: ${executed.join("; ")}.`
        : "Your previous response was interrupted before any action ran.";
      return { results: [], note, interrupt: ctl.reason };
    }

    if (error || refusal) {
      const why = error ? errorMessage(error) : `refused: ${refusal}`;
      if (this.#switchPilot(why)) {
        return {
          results: [],
          note: `Another model was working on this task and stopped (${why}). Continue from the current screen.`,
        };
      }
      return { results, fatal: { status: refusal ? "refused" : "error", summary: why } };
    }

    if (done) return { results, finished: { status: done.success ? "success" : "failure", summary: done.summary } };
    // A model that ends its turn without any action is done (native computer-use models have no "done" tool).
    if (!sawAction && (endReason === "end_turn" || endReason === "max_tokens"))
      return { results, finished: { status: endReason === "end_turn" ? "success" : "failure", summary: this.#lastText } };
    return { results };
  }

  async #execute(
    callId: string,
    seq: number,
    a: Action,
    ref: Observation,
    vendorSafety: VendorSafetySignal | undefined,
    ctl: TurnCtl,
  ): Promise<Omit<CallResult, "callId">> {
    const dev = this.opts.device;
    const space = this.opts.pilots[this.#pilotIndex]!.coordinateSpace;
    const ok = (text = "OK"): Omit<CallResult, "callId"> => ({ ok: true, text });
    const fail = (text: string): Omit<CallResult, "callId"> => ({ ok: false, text });

    switch (a.type) {
      case "say":
        this.#emit({ type: "model_text", at: this.#now(), text: a.text });
        return ok();
      case "ask_user": {
        const answer = await this.opts.confirmer.ask?.(a.question, ctl.abort.signal);
        return ok(answer ? `The user answered: ${answer}` : "No answer from the user. Decide yourself or stop and explain.");
      }
      case "screenshot": {
        const o = await this.#observe("screenshot");
        return { ok: true, text: "OK", image: o.frame };
      }
      case "zoom": {
        const region = regionToScreen(a.region, ref.frame);
        const o = await dev.observe({ ...this.opts.observe, region, accessibility: false, marks: false });
        this.opts.onObservation?.(o, "zoom");
        return { ok: true, text: "OK", image: o.frame };
      }
      case "cursor_position": {
        const o = await dev.observe({ frame: false, accessibility: false });
        const p = fromScreen(o.cursor, space, ref.frame);
        return ok(`X=${p.x}, Y=${p.y}`);
      }
      case "wait": {
        if (a.ms !== undefined) {
          await sleep(a.ms, ctl.abort.signal);
          return ok();
        }
        const w = await dev.waitForStable({ timeoutMs: a.maxMs, quietMs: 200 });
        return ok(w.stable ? "OK" : "screen did not settle");
      }
      case "done":
        return ok();
      case "tool_call":
        break;
      default:
        break;
    }

    // ---- effectful actions: resolve -> policy -> confirm -> perform ----
    const ctx = { observation: ref, device: dev, grounder: this.opts.grounder };
    const resolveOne = async (t: Target | undefined, expect?: string): Promise<Resolution | undefined> =>
      t ? resolveTarget(t, expect, ctx) : undefined;

    let device: DeviceActionInput | undefined;
    let element: AxElement | undefined;
    let focusFirst: DeviceActionInput | undefined;
    let dropElement: AxElement | undefined;
    const notes: string[] = [];
    const bad = (r: Resolution | undefined) => (r && !r.ok ? r : undefined);

    switch (a.type) {
      case "click":
      case "move": {
        let r = await resolveOne(a.target, a.expect);
        if (!r) {
          const cur = await dev.observe({ frame: false, accessibility: false });
          r = { ok: true, point: cur.cursor, element: (await dev.elementAt(cur.cursor)) ?? undefined };
        }
        if (bad(r)) return fail(bad(r)!.message);
        const rr = r as Extract<Resolution, { ok: true }>;
        element = rr.element;
        if (rr.note) notes.push(rr.note);
        device = a.type === "click" ? { type: "click", at: rr.point, button: a.button, count: a.count, modifiers: a.modifiers } : { type: "move", at: rr.point };
        break;
      }
      case "drag": {
        const f = await resolveOne(a.from, a.expect);
        if (bad(f)) return fail(`drag start: ${bad(f)!.message}`);
        const t = await resolveOne(a.to);
        if (bad(t)) return fail(`drag end: ${bad(t)!.message}`);
        const ff = f as Extract<Resolution, { ok: true }>;
        const tt = t as Extract<Resolution, { ok: true }>;
        element = ff.element;
        dropElement = tt.element ?? (await dev.elementAt(tt.point)) ?? undefined;
        device = { type: "drag", from: ff.point, to: tt.point, modifiers: a.modifiers };
        break;
      }
      case "scroll": {
        let at = rectCenter(ref.display.bounds);
        if (a.target) {
          const r = await resolveOne(a.target);
          if (bad(r)) return fail(bad(r)!.message);
          at = (r as Extract<Resolution, { ok: true }>).point;
          element = (r as Extract<Resolution, { ok: true }>).element;
        } else {
          const cur = await dev.observe({ frame: false, accessibility: false });
          at = cur.cursor.x || cur.cursor.y ? cur.cursor : at;
        }
        const n = a.amount;
        const [dx, dy] = a.direction === "up" ? [0, -n] : a.direction === "down" ? [0, n] : a.direction === "left" ? [-n, 0] : [n, 0];
        device = { type: "scroll", at, dx, dy, modifiers: a.modifiers };
        break;
      }
      case "type": {
        if (a.target) {
          const r = await resolveOne(a.target, a.expect);
          if (bad(r)) return fail(bad(r)!.message);
          const rr = r as Extract<Resolution, { ok: true }>;
          element = rr.element;
          focusFirst = { type: "click", at: rr.point };
        }
        device = { type: "type", text: a.text };
        break;
      }
      case "key":
        device = { type: "key", keys: a.keys, repeat: a.repeat };
        break;
      case "hold_key":
        device = { type: "hold_key", keys: a.keys, durationMs: a.durationMs };
        break;
      case "mouse_down":
      case "mouse_up": {
        // Judge the press by what is under the pointer now.
        const cur = await dev.observe({ frame: false, accessibility: false });
        element = (await dev.elementAt(cur.cursor)) ?? undefined;
        device = { type: a.type, button: a.button };
        break;
      }
      case "open_app":
        device = { type: "open_app", name: a.name };
        break;
      case "open_url":
        device = { type: "open_url", url: a.url };
        break;
      case "annotate": {
        const r = await resolveOne(a.target);
        if (bad(r)) return fail(bad(r)!.message);
        const rr = r as Extract<Resolution, { ok: true }>;
        const rect = rr.element?.bounds ?? { x: rr.point.x - 20, y: rr.point.y - 20, width: 40, height: 40 };
        const res = await dev.perform({ type: "annotate", shape: a.shape, rect, text: a.text });
        return res.ok ? ok() : fail(res.message ?? "annotation failed");
      }
      case "tool_call":
        break;
    }

    // Guide mode: show, don't touch.
    if (this.opts.sessionMode === "guide" && device) {
      const rect = element?.bounds ?? ("at" in device && device.at ? { x: device.at.x - 20, y: device.at.y - 20, width: 40, height: 40 } : undefined);
      if (rect) await dev.perform({ type: "annotate", shape: "box", rect, text: describeAction(a) });
      return ok("Guide mode: shown to the user, not executed. Wait for the user to do it, then continue.");
    }

    this.#emit({ type: "action_resolved", at: this.#now(), callId, seq, device: device as never, note: notes.join("; ") || undefined });

    // Decide on the screen as it is now, not as it was when the model planned the turn: earlier
    // actions in this turn may have moved focus (click a password field, then type).
    let live: Observation;
    try {
      if (ctl.effects) await dev.waitForStable({ quietMs: 50, timeoutMs: 500 });
      live = await dev.observe({ frame: false, accessibility: true, maxElements: this.opts.observe.maxElements });
    } catch (err) {
      return fail(`Could not check the screen before acting: ${errorMessage(err)}`);
    }
    if (this.opts.fastLoop && ctl.effects) {
      const drift = screenDrift(ref, live, a);
      if (drift) return fail(`Not executed: ${drift} after your previous action, so the rest of your reply was dropped. Look at the new screen.`);
    }
    const decision = await this.opts.policy.decide({
      action: a,
      element,
      dropElement,
      observation: live,
      vendorSafety,
      sessionMode: this.opts.sessionMode,
      pressStartedOn: a.type === "mouse_up" ? this.#pressedOn : undefined,
    });
    this.#emit({ type: "policy", at: this.#now(), callId, seq, verdict: decision.verdict, reasons: decision.reasons });
    if (decision.verdict === "deny") return fail(`Refused by policy: ${decision.reasons.join("; ")}`);

    let acknowledged: unknown;
    if (decision.verdict === "confirm") {
      this.sm.to("confirming", decision.reasons[0]);
      const approved = await this.opts.confirmer.confirm(
        {
          action: a,
          description: `${describeAction(a)}${element ? ` on ${describeElement(element)}` : ""}`,
          reasons: decision.reasons,
          element,
          countdownMs: this.opts.sessionMode === "step" ? undefined : this.opts.confirmCountdownMs,
        },
        ctl.abort.signal,
      );
      this.#emit({ type: "confirmation", at: this.#now(), callId, seq, approved, by: "user" });
      if (ctl.reason) return fail("interrupted");
      this.sm.to("executing", approved ? "confirmed" : "declined");
      if (!approved) return fail("The user declined this action. Do not retry it; ask or choose another way.");
      if (vendorSafety) acknowledged = vendorSafety.token ?? true;
    }

    if (a.type === "tool_call") return fail("tool calls are not available in this version");
    if (!device) return fail(`unsupported action ${a.type}`);

    ctl.effects = (ctl.effects ?? 0) + 1;
    if (a.type === "mouse_down") this.#pressedOn = element?.id;
    if (a.type === "mouse_up") this.#pressedOn = undefined;
    if (focusFirst) {
      const fr = await dev.perform(focusFirst);
      if (!fr.ok) return this.#deviceFailure(fr, ctl);
    }
    const res = await dev.perform(device);
    if (!res.ok) return this.#deviceFailure(res, ctl);
    const out: Omit<CallResult, "callId"> = { ok: true, text: notes.length ? `OK (${notes.join("; ")})` : "OK" };
    if (acknowledged !== undefined) out.acknowledgedSafety = acknowledged;
    return out;
  }

  /** Run a local reflex through the normal action path (resolve, policy, confirm, device). */
  async #runReflex(reflex: Reflex): Promise<{ ok: boolean; text: string }> {
    this.#emit({ type: "reflex", at: this.#now(), text: reflex.text, name: reflex.name });
    const ctl: TurnCtl = { abort: new AbortController() };
    this.#turnCtl = ctl;
    try {
      const ref = await this.#observe("turn");
      if (this.sm.state === "planning") this.sm.to("executing", `reflex: ${reflex.name}`);
      for (const [seq, action] of reflex.actions.entries()) {
        const callId = `reflex-${randomUUID().slice(0, 8)}`;
        this.#emit({ type: "action_proposed", at: this.#now(), callId, seq, action });
        const t = this.#now();
        const r = await this.#execute(callId, seq, action, ref, undefined, ctl);
        if (EFFECTFUL_ACTIONS.has(action.type)) this.#steps++;
        this.#emit({ type: "action_result", at: this.#now(), callId, seq, ok: r.ok, message: r.text, ms: this.#now() - t });
        if (!r.ok) return { ok: false, text: r.text };
      }
      return { ok: true, text: "OK" };
    } finally {
      this.#turnCtl = undefined;
      if (this.sm.state === "executing") this.sm.to("planning", "reflex done");
    }
  }

  #deviceFailure(res: { code?: string; message?: string }, ctl: TurnCtl): Omit<CallResult, "callId"> {
    if (res.code === "estopped") {
      this.#estop("host reports emergency stop");
      ctl.reason = "estop";
    }
    if (res.code === "human_active") {
      this.#onHuman();
    }
    return { ok: false, text: `Refused by the computer (${res.code ?? "error"}): ${res.message ?? ""}`.trim() };
  }

  async #observe(purpose: "turn" | "screenshot"): Promise<Observation> {
    const o = await this.opts.device.observe(this.opts.observe);
    this.#emit({
      type: "observation",
      at: this.#now(),
      observationId: o.id,
      elements: o.elements?.length ?? 0,
      frame: o.frame ? { width: o.frame.width, height: o.frame.height } : undefined,
    });
    this.opts.onObservation?.(o, purpose);
    return o;
  }

  #switchPilot(reason: string): boolean {
    if (this.#pilotIndex + 1 >= this.opts.pilots.length) return false;
    const from = this.#pilot!.ref;
    this.#pilotIndex++;
    this.#pilot = this.opts.pilots[this.#pilotIndex]!.create();
    this.#emit({ type: "pilot_fallback", at: this.#now(), from, to: this.#pilot.ref, reason });
    return true;
  }

  #addUsage(u: Usage, model?: string): void {
    this.#usage.inputTokens += u.inputTokens;
    this.#usage.outputTokens += u.outputTokens;
    this.#usage.cacheReadTokens = (this.#usage.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    this.#usage.cacheWriteTokens = (this.#usage.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    const c = costOf(u, this.opts.pilots[this.#pilotIndex]!.pricing);
    this.#cost += c;
    this.#emit({ type: "usage", at: this.#now(), usage: u, costUsd: round6(c), model });
    if (this.#cost >= this.opts.maxCostUsd) this.#interrupt("stop");
  }

  #onDeviceEvent(e: DeviceEvent): void {
    if (e.type === "emergency_stop") this.#estop(`emergency stop (${e.source})`);
    else if (e.type === "human_input") this.#onHuman();
  }

  #onHuman(): void {
    this.#lastHuman = this.#now();
    const s = this.sm.state;
    if (s === "planning" || s === "executing" || s === "confirming") this.#interrupt("paused");
  }

  #isEstopped(): boolean {
    return this.sm.state === "estopped";
  }

  #estop(reason: string): void {
    if (this.sm.state === "estopped") return;
    this.sm.to("estopped", reason);
    this.#interrupt("estop");
    this.#wakeResume();
  }

  #interrupt(reason: NonNullable<TurnCtl["reason"]>): void {
    const ctl = this.#turnCtl;
    if (!ctl || ctl.reason === "estop") return;
    ctl.reason = reason;
    ctl.abort.abort(reason);
  }

  async #waitForResume(): Promise<void> {
    const auto = this.opts.autoResumeAfterMs;
    await new Promise<void>((resolve) => {
      this.#resumeWaiters.push(resolve);
      if (auto !== undefined) {
        const check = () => {
          if (!this.#resumeWaiters.includes(resolve)) return;
          const quiet = this.#now() - this.#lastHuman;
          if (quiet >= auto) this.#wakeResume();
          else setTimeout(check, Math.max(10, auto - quiet));
        };
        setTimeout(check, auto);
      }
    });
  }

  #wakeResume(): void {
    for (const w of this.#resumeWaiters.splice(0)) w();
  }

  #emit(e: SessionEvent): void {
    try {
      this.opts.onEvent?.(e);
    } catch {
      // logging must never break a session
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message.split("\n")[0] ?? e.name;
  return String(e);
}

/** Element ids an action targets directly. */
function targetIds(a: Action): string[] {
  const ts: (Target | undefined)[] = [];
  if ("target" in a) ts.push(a.target as Target | undefined);
  if (a.type === "drag") ts.push(a.from, a.to);
  return ts.flatMap((t) => (t && t.kind === "element" ? [t.id] : []));
}

/**
 * Fast loop: has the screen moved away from what the model planned on? Another app in front, or an
 * element the action names gone or changed. Undefined = still matches.
 */
export function screenDrift(planned: Observation, live: Observation, a: Action): string | undefined {
  const was = planned.focusedApp?.name;
  const now = live.focusedApp?.name;
  if (was && now && was !== now) return `${now} came to the front instead of ${was}`;
  for (const id of targetIds(a)) {
    const before = planned.elements?.find((e) => e.id === id);
    const after = live.elements?.find((e) => e.id === id);
    if (before && !after) return `"${before.label}" is no longer on screen`;
    if (before && after && (before.role !== after.role || before.label !== after.label)) return `element ${id} is now "${after.label}", not "${before.label}"`;
  }
  return undefined;
}
