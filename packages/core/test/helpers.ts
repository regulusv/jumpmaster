import { FakeDevice, type FakeElementSpec } from "@jumpmaster/device";
import type { Pilot, SessionEvent } from "@jumpmaster/protocol";
import { ScriptedPilot, type ScriptStep } from "@jumpmaster/providers";
import { autoApprove, PolicyEngine, Session, type Confirmer, type SessionOptions } from "../src/index.ts";

/** A small desktop: a compose window with To/Subject/Body, a Send button, a password field. */
export function mailDesktop(extra: FakeElementSpec[] = []) {
  const sent: string[] = [];
  const dev = new FakeDevice({
    focusedApp: "Mail",
    blocklist: ["1Password"],
    humanQuietMs: 200,
    elements: [
      { id: "win", role: "window", label: "New Message", bounds: { x: 100, y: 100, width: 800, height: 500 } },
      { id: "to", role: "textfield", label: "To", bounds: { x: 120, y: 140, width: 400, height: 24 } },
      { id: "subject", role: "textfield", label: "Subject", bounds: { x: 120, y: 180, width: 400, height: 24 } },
      { id: "body", role: "textarea", label: "Message body", bounds: { x: 120, y: 220, width: 700, height: 300 } },
      {
        id: "send",
        role: "button",
        label: "Send",
        bounds: { x: 800, y: 540, width: 80, height: 30 },
        onClick: (ctx) => sent.push(`${ctx.get("to")?.value}|${ctx.get("subject")?.value}`),
      },
      { id: "save", role: "button", label: "Save Draft", bounds: { x: 700, y: 540, width: 90, height: 30 } },
      { id: "pw", role: "textfield", label: "Password", secure: true, bounds: { x: 120, y: 560, width: 200, height: 24 } },
      { id: "vault", role: "button", label: "Unlock", app: "1Password", bounds: { x: 1000, y: 100, width: 100, height: 30 } },
      ...extra,
    ],
  });
  return { dev, sent };
}

export function makeSession(
  dev: FakeDevice,
  steps: ScriptStep[] | Pilot,
  over: Partial<SessionOptions> & { confirmer?: Confirmer } = {},
): { session: Session; events: SessionEvent[]; pilot: Pilot } {
  const events: SessionEvent[] = [];
  const pilot = Array.isArray(steps) ? new ScriptedPilot(steps) : steps;
  const session = new Session({
    device: dev,
    pilots: [{ ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" }],
    drivingMode: "native",
    policy: new PolicyEngine(),
    confirmer: autoApprove,
    observe: { maxLongEdge: 640 },
    settle: { quietMs: 1, timeoutMs: 10 },
    onEvent: (e) => events.push(e),
    ...over,
  });
  return { session, events, pilot };
}

export const pt = (x: number, y: number) => ({ kind: "point" as const, x, y, space: "screen-points" as const });
export const el = (id: string) => ({ kind: "element" as const, id });
