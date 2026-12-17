import type { SessionState } from "@jumpmaster/protocol";

const ALLOWED: Record<SessionState, SessionState[]> = {
  idle: ["listening", "planning"],
  listening: ["planning", "idle"],
  planning: ["executing", "planning", "paused", "done"],
  executing: ["planning", "executing", "confirming", "paused", "done"],
  confirming: ["executing", "planning", "paused", "done"],
  paused: ["planning", "done", "idle"],
  done: ["idle"],
  estopped: ["idle"],
};

export class IllegalTransitionError extends Error {}

/**
 * Session state machine (eight states). Three rules hold in any state:
 * real human input -> paused; double Esc -> estopped; new instruction -> replan.
 * `estopped` is reachable from every state and only left by the user clearing it.
 */
export class SessionStateMachine {
  #state: SessionState = "idle";
  #listeners = new Set<(from: SessionState, to: SessionState, reason?: string) => void>();

  get state(): SessionState {
    return this.#state;
  }

  can(to: SessionState): boolean {
    if (to === "estopped") return this.#state !== "estopped";
    return ALLOWED[this.#state].includes(to);
  }

  to(next: SessionState, reason?: string): void {
    if (next === this.#state && next !== "planning" && next !== "executing") return;
    if (!this.can(next)) throw new IllegalTransitionError(`illegal transition ${this.#state} -> ${next}`);
    const from = this.#state;
    this.#state = next;
    for (const l of this.#listeners) l(from, next, reason);
  }

  onChange(listener: (from: SessionState, to: SessionState, reason?: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
