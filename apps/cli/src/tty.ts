import { createInterface } from "node:readline";
import type { Confirmer, ConfirmRequest } from "@anydive/core";
import { describeAction, type SessionEvent } from "@anydive/protocol";

/** Terminal UI: event printer and confirmer. Plain text, no colors when not a TTY. */

const tty = process.stdout.isTTY;
const c = (code: number, s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = (s: string) => c(2, s);
export const bold = (s: string) => c(1, s);
export const red = (s: string) => c(31, s);
export const green = (s: string) => c(32, s);
export const yellow = (s: string) => c(33, s);

export function printEvent(e: SessionEvent, verbose = false): void {
  switch (e.type) {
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
 * Asks before risky actions. With a countdown (confirm_countdown_s > 0) silence approves, like the
 * app's banner; typing n rejects. Without a TTY every confirmation is rejected unless --yes.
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
      const a = await question(secs ? `  Allow? [Y/n] (yes in ${secs}s) ` : "  Allow? [y/N] ", signal, req.countdownMs || undefined);
      if (a === undefined) {
        console.log(dim("  approved (countdown)"));
        return true;
      }
      const t = a.trim().toLowerCase();
      return secs ? t !== "n" && t !== "no" : t === "y" || t === "yes";
    },
    async ask(q: string, signal: AbortSignal): Promise<string | undefined> {
      if (!process.stdin.isTTY) return undefined;
      const a = await question(`❓ ${q}\n> `, signal);
      return a?.trim() || undefined;
    },
  };
}
