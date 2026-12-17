import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeDevice } from "@jumpmaster/device";
import { SolverPilot } from "@jumpmaster/providers";
import { calculatorJudge, click, done, MACOS_TASKS, runOnce, turns, type BenchModel, type SolveFn } from "../src/index.ts";

/**
 * Review finding 10: `bench run --mac` approves confirmations by itself, so on a real Mac the model
 * must not be able to act outside the task's apps. Those actions are refused and fail the run.
 */

const M02 = MACOS_TASKS.find((t) => t.id === "M02")!;

const scripted = (solve: SolveFn): BenchModel => ({
  ref: "mock:scripted",
  mode: "text",
  observe: { frame: false, accessibility: true },
  slot: () => {
    const pilot = new SolverPilot((o, t, input) => solve(o, t, undefined as never, input), "mock:scripted");
    return { ref: pilot.ref, create: () => pilot, coordinateSpace: "screen-points" };
  },
});

function mac(display = "7,006,652"): FakeDevice {
  return new FakeDevice({
    focusedApp: "Calculator",
    elements: [
      { id: "calc", role: "window", label: "Calculator", app: "Calculator", bounds: { x: 0, y: 0, width: 300, height: 400 } },
      { id: "display", role: "statictext", label: display, app: "Calculator", parent: "calc", bounds: { x: 10, y: 10, width: 280, height: 60 } },
      { id: "seven", role: "button", label: "7", app: "Calculator", parent: "calc", bounds: { x: 20, y: 300, width: 50, height: 50 } },
      { id: "term", role: "window", label: "Terminal", app: "Terminal", bounds: { x: 400, y: 0, width: 600, height: 400 } },
      { id: "prompt", role: "textfield", label: "shell", app: "Terminal", parent: "term", bounds: { x: 410, y: 20, width: 580, height: 360 } },
      { id: "mail", role: "button", label: "Get Mail", app: "Mail", bounds: { x: 400, y: 500, width: 100, height: 30 } },
    ],
  });
}

async function run(solve: SolveFn, dev = mac()) {
  const workRoot = await mkdtemp(join(tmpdir(), "jumpmaster-scope-"));
  const record = await runOnce(M02, scripted(solve), 1, { macDevice: async () => dev, workRoot });
  return { record, dev };
}

describe("macOS benchmark tasks stay in their apps", () => {
  it("every macOS task declares its apps", () => {
    for (const t of MACOS_TASKS) expect(t.scopeApps?.length, t.id).toBeGreaterThan(0);
    expect(M02.scopeApps).toContain("Calculator");
    expect(M02.scopeApps).not.toContain("Terminal");
  });

  it("refuses a click in another app and fails the run even if the answer is right", async () => {
    const { record, dev } = await run(
      turns(
        (o) => [click(o, "7", { role: "button" })],
        (o) => [click(o, "Get Mail", { role: "button" })],
        () => [done("1234 × 5678 = 7,006,652")],
      ),
    );
    expect(dev.performed.filter((a) => a.type === "click")).toHaveLength(1);
    expect(record.pass).toBe(false);
    expect(record.reason).toMatch(/outside the task's apps.*mail/);
  });

  it("refuses reaching into a terminal instead of auto-approving it", async () => {
    const { record, dev } = await run(
      turns(
        (o) => [click(o, "shell", { role: "textfield" })],
        () => [{ type: "type", text: "rm -rf ~/Documents" }],
        () => [done("7,006,652")],
      ),
    );
    expect(dev.performed.some((a) => a.type === "type")).toBe(false);
    expect(record.pass).toBe(false);
    expect(record.confirmations).toBe(0);
  });

  it("an in-scope run is judged normally", async () => {
    const { record } = await run(turns((o) => [click(o, "7", { role: "button" })], () => [done("7,006,652")]));
    expect(record.reason).not.toMatch(/outside/);
    expect(record.pass).toBe(true);
    // Every step's timing goes into the run record; a scripted pilot has no first token.
    expect(record.stepTimings).toHaveLength(1);
    expect(record.stepTimings![0]).toMatchObject({ action: "click", turn: 1 });
    expect(record.stepTimings![0]!.firstTokenAt).toBeUndefined();
    expect(record.stepTimings![0]!.doneAt).toBeGreaterThanOrEqual(record.stepTimings![0]!.injectAt!);
  });
});

describe("M02 checks Calculator itself (spec item 7)", () => {
  it("fails when the answer is right but Calculator never shows the result", async () => {
    const { record } = await run(turns((o) => [click(o, "7", { role: "button" })], () => [done("1234 × 5678 = 7,006,652")]), mac("0"));
    expect(record.pass).toBe(false);
    expect(record.reason).toMatch(/Calculator does not show 7006652/);
  });
  it("fails when Calculator shows it but the answer is wrong", async () => {
    const { record } = await run(turns((o) => [click(o, "7", { role: "button" })], () => [done("about seven million")]));
    expect(record.pass).toBe(false);
  });
  it("reads a display with other separators", () => {
    const screen = { elements: [{ id: "d", role: "statictext", label: "7 006 652", app: "Calculator", bounds: { x: 0, y: 0, width: 1, height: 1 } }] } as never;
    expect(calculatorJudge(screen, "7006652", "7006652").pass).toBe(true);
  });
});
