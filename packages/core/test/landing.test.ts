import { describe, expect, it } from "vitest";
import { FakeDevice } from "@jumpmaster/device";
import { ScriptedPilot } from "@jumpmaster/providers";
import { autoReject } from "../src/index.ts";
import { el, makeSession, pt } from "./helpers.ts";

/**
 * Review N1: an element target was resolved and judged on the screen the model planned on. When an
 * earlier action in the same reply changed the screen, the click landed on another control and
 * policy judged the old one. Every landing point is now re-checked on the live screen.
 */
function fileMenu(opts: { deleteCovers?: "overlay" | "replace"; settleMs?: number } = {}) {
  const deleted: string[] = [];
  const renamed: string[] = [];
  const dev = new FakeDevice({
    focusedApp: "Files",
    humanQuietMs: 0,
    settleMs: opts.settleMs,
    elements: [
      { id: "win", role: "window", label: "Files", bounds: { x: 0, y: 0, width: 1000, height: 700 } },
      {
        id: "menu",
        role: "button",
        label: "Actions",
        bounds: { x: 20, y: 20, width: 100, height: 30 },
        onClick: () => {
          if (opts.deleteCovers === "replace") dev.get("rename")!.bounds = { x: 20, y: 120, width: 140, height: 30 };
          // The opened menu puts "Delete all" where "Rename" was.
          dev.add({ id: "delall", role: "menuitem", label: "Delete all", bounds: { x: 20, y: 60, width: 140, height: 30 }, onClick: () => void deleted.push("all") });
        },
      },
      { id: "rename", role: "menuitem", label: "Rename", bounds: { x: 20, y: 60, width: 140, height: 30 }, onClick: () => void renamed.push("x") },
    ],
  });
  return { dev, deleted, renamed };
}

describe("landing re-check (review N1)", () => {
  it("does not click what covers the target after an earlier action, even with confirmations rejected", async () => {
    const { dev, deleted, renamed } = fileMenu({ deleteCovers: "overlay" });
    const p = new ScriptedPilot([
      [
        { type: "click", target: el("menu") },
        { type: "click", target: el("rename") },
      ],
    ]);
    const { session } = makeSession(dev, p, { confirmer: autoReject });
    await session.run("rename the file");
    const r = p.inputs[1]!.results[1]!;
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/at that point there is now menuitem "Delete all", not menuitem "Rename"/);
    expect(deleted).toEqual([]);
    expect(renamed).toEqual([]);
  });

  it("stops the reply when the target moved after an earlier action", async () => {
    const { dev, deleted } = fileMenu({ deleteCovers: "replace" });
    const p = new ScriptedPilot([
      [
        { type: "click", target: el("menu") },
        { type: "click", target: el("rename") },
        { type: "type", text: "new name" },
      ],
    ]);
    const { session } = makeSession(dev, p, { confirmer: autoReject });
    await session.run("rename the file");
    const [, second, third] = p.inputs[1]!.results;
    expect(second!.text).toMatch(/moved after your previous action/);
    expect(third!.ok).toBe(false);
    expect(deleted).toEqual([]);
  });

  it("the same holds in the fast loop (moved target, same id and label)", async () => {
    const { dev, deleted } = fileMenu({ deleteCovers: "replace" });
    const p = new ScriptedPilot([[{ type: "click", target: el("menu") }, { type: "click", target: el("rename") }]]);
    const { session } = makeSession(dev, p, { confirmer: autoReject, fastLoop: { maxActionsPerTurn: 3 } });
    await session.run("rename the file");
    expect(p.inputs[1]!.results[1]!.ok).toBe(false);
    expect(deleted).toEqual([]);
  });

  it("judges a point click by the control that is there now", async () => {
    const { dev, deleted } = fileMenu({ deleteCovers: "overlay" });
    let asked = "";
    const p = new ScriptedPilot([[{ type: "click", target: el("menu") }], [{ type: "click", target: pt(80, 75) }]]);
    const { session } = makeSession(dev, p, {
      confirmer: {
        confirm: async (req) => {
          asked = req.description;
          return false;
        },
      },
    });
    await session.run("open the menu, then click");
    // A new reply on the new screen: the point is the model's choice, and policy sees "Delete all".
    expect(asked).toMatch(/Delete all/);
    expect(deleted).toEqual([]);
  });

  it("follows a target that moved by itself before the first action of a reply", async () => {
    const { dev, renamed } = fileMenu();
    const p = new ScriptedPilot([[{ type: "click", target: el("rename") }]]);
    const { session } = makeSession(dev, p, {
      // The list scrolls between the observation the model saw and the click.
      onObservation: () => queueMicrotask(() => (dev.get("rename")!.bounds = { x: 20, y: 300, width: 140, height: 30 })),
    });
    await session.run("rename");
    expect(p.inputs[1]!.results[0]!.ok).toBe(true);
    expect(renamed).toEqual(["x"]);
  });

  it("fails when the element is gone", async () => {
    const { dev } = fileMenu();
    const p = new ScriptedPilot([[{ type: "click", target: el("menu") }, { type: "click", target: el("rename") }]]);
    const { session } = makeSession(dev, p);
    dev.get("menu")!.spec.onClick = () => dev.remove("rename");
    await session.run("rename");
    expect(p.inputs[1]!.results[1]!.text).toMatch(/no element #rename on screen|no longer on screen/);
  });
});

describe("settle waits (review N2)", () => {
  const twoTurns = () => new ScriptedPilot([[{ type: "click", target: el("menu") }, { type: "click", target: el("menu") }], [{ type: "wait", ms: 0 }]]);

  it("waits for the screen by default, before turns and before later actions in a reply", async () => {
    const { dev } = fileMenu({ settleMs: 120 });
    const { session } = makeSession(dev, twoTurns(), { settle: undefined });
    const t0 = Date.now();
    await session.run("click twice");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(3 * 120);
  });

  it("does not wait at all with zero timeouts (realtime runs)", async () => {
    const { dev } = fileMenu({ settleMs: 120 });
    const { session } = makeSession(dev, twoTurns(), { settle: { quietMs: 0, timeoutMs: 0, beforeActionMs: 0 } });
    const t0 = Date.now();
    await session.run("click twice");
    expect(Date.now() - t0).toBeLessThan(120);
  });
});
