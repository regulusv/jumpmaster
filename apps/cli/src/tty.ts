import { createInterface } from "node:readline";
import type { Confirmer, ConfirmRequest } from "@jumpmaster/core";
import { describeAction, type SessionEvent } from "@jumpmaster/protocol";

/** Terminal UI: event printer and confirmer. Plain text, no colors when not a TTY. */

const tty = process.stdout.isTTY;
const c = (code: number, s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = (s: string) => c(2, s);
export const bold = (s: string) => c(1, s);
export const red = (s: string) => c(31, s);
export const green = (s: string) => c(32, s);
export const yellow = (s: string) => c(33, s);

/**
 * What the user sees when they take over. If the device could not confirm that the agent let go
 * of its keys and mouse buttons (e.g. a host on device protocol 1.0), say so plainly: a button
 * might still be down (review round 3, P2).
 */
export function takeoverLine(released: boolean): { text: string; warning: boolean } {
  return released
    ? { text: "✋ You took over. The agent let go of its keys and mouse buttons and dropped the rest of its plan; it will look again when you stop.", warning: false }
    : {
        text: "⚠ You took over, but the computer could not confirm that the agent let go of its keys and mouse buttons. If a key or mouse button seems stuck, press and release it. The agent dropped the rest of its plan and will look again when you stop.",
        warning: true,
      };
}

export function printEvent(e: SessionEvent, verbose = false): void {
  switch (e.type) {
    case "human_takeover": {
      const t = takeoverLine(e.released);
      console.log(t.warning ? red(t.text) : yellow(t.text));
      break;
    }
    case "session_start":
      console.log(dim(`▶ ${e.pilot} · mode ${e.mode} · ${e.device}`));
      break;
    case "mode_downgrade":
      console.log(yellow(`↓ mode ${e.from} → ${e.to}: ${e.reason}`));
      break;
    case "model_text":
      console.log(`💬 ${e.text}`);
      break;
    case "action_proposed":
      console.log(`→ ${describeAction(e.action)}`);
      break;
    case "policy":
      if (e.verdict !== "allow") console.log((e.verdict === "deny" ? red : yellow)(`  ${e.verdict}: ${e.reasons.join("; ")}`));
      break;
    case "action_result":
      if (!e.ok) console.log(red(`  ✗ ${e.message ?? "failed"}`));
      else if (verbose) console.log(dim(`  ✓ ${e.ms}ms`));
      break;
    case "model_turn_end":
      if (verbose) console.log(dim(`  turn ${e.turn}: ${e.latencyMs}ms (${e.reason})`));
      break;
    case "pilot_fallback":
      console.log(yellow(`⇄ ${e.from} → ${e.to}: ${e.reason}`));
      break;
    case "refusal":
      console.log(yellow(`⊘ model declined: ${e.message}`));
      break;
    case "error":
      console.log(red(`! ${e.message}`));
      break;
    case "state":
      if (e.to === "paused") console.log(yellow(`⏸ paused${e.reason ? `: ${e.reason}` : ""}`));
      if (e.to === "estopped") console.log(red(`■ emergency stop${e.reason ? `: ${e.reason}` : ""}`));
      break;
    default:
      break;
  }
}

function question(prompt: string, signal: AbortSignal, timeoutMs?: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let done = false;
    const finish = (v: string | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      rl.close();
      resolve(v);
    };
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(undefined), timeoutMs);
    signal.addEventListener("abort", () => finish(""), { once: true });
    rl.question(prompt, (a) => finish(a));
  });
}

/**
 * How an answer to "Allow?" is read. undefined = the countdown ran out with no input, which
 * approves only when the user opted into a countdown. Typed input approves only as y/yes.
 */
export function answerApproves(answer: string | undefined, countdownMs: number | undefined): boolean {
  if (answer === undefined) return !!countdownMs && countdownMs > 0;
  const t = answer.trim().toLowerCase();
  return t === "y" || t === "yes";
}

/**
 * Asks before risky actions and waits for an explicit answer; empty input or anything but y/yes
 * rejects. Only if the user opted in with confirm_countdown_s > 0 does silence approve after the
 * countdown. Without a TTY every confirmation is rejected unless --yes.
 */
export function ttyConfirmer(opts: { yes?: boolean } = {}): Confirmer {
  return {
    async confirm(req: ConfirmRequest, signal: AbortSignal): Promise<boolean> {
      console.log(yellow(`? ${req.description}`));
      for (const r of req.reasons) console.log(yellow(`  · ${r}`));
      if (opts.yes) {
        console.log(dim("  approved (--yes)"));
        return true;
      }
      if (!process.stdin.isTTY) {
        console.log(red("  rejected: no terminal to ask (use --yes to approve all)"));
        return false;
      }
      const secs = req.countdownMs ? Math.round(req.countdownMs / 1000) : undefined;
      const a = await question(secs ? `  Allow? [y/N] (auto-yes in ${secs}s, opted in) ` : "  Allow? [y/N] ", signal, req.countdownMs || undefined);
      const ok = answerApproves(a, req.countdownMs);
      if (ok && a === undefined) console.log(dim("  approved (countdown you opted into)"));
      return ok;
    },
    async ask(q: string, signal: AbortSignal): Promise<string | undefined> {
      if (!process.stdin.isTTY) return undefined;
      const a = await question(`❓ ${q}\n> `, signal);
      return a?.trim() || undefined;
    },
  };
}
