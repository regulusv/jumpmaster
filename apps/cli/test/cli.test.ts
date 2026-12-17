import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { findChrome, JsonRpcDevice } from "@jumpmaster/device";
import { parseConfig } from "@jumpmaster/core";
import { stopSwitchProblem } from "../src/assemble.ts";
import { parseSeedsFile } from "../src/main.ts";
import { answerApproves, takeoverLine } from "../src/tty.ts";

const run = promisify(execFile);
const BIN = new URL("../bin/jumpmaster.mjs", import.meta.url).pathname;
const env = { ...process.env, ANTHROPIC_API_KEY: "", NO_COLOR: "1" };

describe("jumpmaster CLI", () => {
  it("lists the 32 basic and 8 realtime tasks, with seed-1 instructions", async () => {
    const { stdout } = await run("node", [BIN, "bench", "list"], { env });
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(40);
    expect(lines.filter((l) => l.includes("realtime"))).toHaveLength(8);
    expect(stdout).not.toContain("=>");
  });

  it("fails clearly without an API key", async () => {
    const cfg = join(await mkdtemp(join(tmpdir(), "jumpmaster-")), "none.toml");
    await expect(run("node", [BIN, "-c", cfg, "run", "-d", "fake", "hello"], { env })).rejects.toMatchObject({
      stderr: expect.stringContaining("needs ANTHROPIC_API_KEY"),
    });
  });

  it("serves the fake device over stdio (device protocol)", async () => {
    const dev = JsonRpcDevice.spawn("node", [BIN, "device", "serve-fake"]);
    const hello = await dev.hello();
    expect(hello.kind).toBe("fake");
    const obs = await dev.observe({ frame: false });
    expect(obs.elements?.some((e) => e.label === "Save note")).toBe(true);
    await dev.close();
  });

  it.skipIf(!findChrome())("runs a benchmark round with the reference pseudo-model and builds a leaderboard", async () => {
    const out = await mkdtemp(join(tmpdir(), "jumpmaster-runs-"));
    const args = ["bench", "run", "-m", "mock:reference", "--tasks", "T05,T17", "--runs", "1", "--seed", "42", "--out", out];
    const { stdout } = await run("node", [BIN, ...args], { env, timeout: 90_000 });
    expect(stdout).toContain("mock:reference");
    const board = JSON.parse(await readFile(join(out, "leaderboard.json"), "utf8"));
    // Listed for the local self-check, never placed in a tier.
    expect(board.entries[0]).toMatchObject({ model: "mock:reference", tier: null, successRate: 1, tasksSolved: 2 });
    expect(board.entries[0].incomplete).toContain("mock model");
    const records = (await readFile(join(out, "records.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(records).toHaveLength(2);
    // The seed is in the record, and --seed replays the same data.
    expect(records.map((r) => r.seedSet)).toEqual(["public", "public"]);
    const again = await mkdtemp(join(tmpdir(), "jumpmaster-runs-"));
    await run("node", [BIN, ...args.slice(0, -1), again], { env, timeout: 90_000 });
    const seeds2 = (await readFile(join(again, "records.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l).seed);
    expect(seeds2).toEqual(records.map((r) => r.seed));
  });

  it("reads a held-out seeds file", () => {
    expect(parseSeedsFile("# held out, not in the repo\n17 23,99\n\n4000000000 # big\n")).toEqual([17, 23, 99, 4000000000]);
    expect(() => parseSeedsFile("# nothing\n")).toThrow(/no seeds/);
    expect(() => parseSeedsFile("12 abc")).toThrow(/integer seed/);
  });
});

describe("confirmations wait for an answer (review finding 5)", () => {
  it("does not approve by silence unless the user opted into a countdown", () => {
    expect(parseConfig("").session.confirm_countdown_s).toBe(0);
    // Reflexes are on for interactive use by default; the fast loop is opt-in.
    expect(parseConfig("").session.reflexes).toBe(true);
    expect(parseConfig("").pilot.fast_loop).toBe(false);
    expect(answerApproves(undefined, undefined)).toBe(false);
    expect(answerApproves(undefined, 0)).toBe(false);
    expect(answerApproves("", undefined)).toBe(false);
    expect(answerApproves("  ", 5000)).toBe(false);
    expect(answerApproves("n", 5000)).toBe(false);
    expect(answerApproves("y", undefined)).toBe(true);
    expect(answerApproves("YES", undefined)).toBe(true);
    // Opted in with confirm_countdown_s = 5: silence until the timer runs out approves.
    expect(answerApproves(undefined, 5000)).toBe(true);
  });
});

describe("no stop switch, no real desktop (review finding 8)", () => {
  const ok = { emergencyStop: true, humanInputDetection: true };
  it("refuses macOS without e-stop or human-input detection", () => {
    expect(stopSwitchProblem("macos", ok)).toBeUndefined();
    expect(stopSwitchProblem("macos", { ...ok, emergencyStop: false })).toMatch(/emergency stop/);
    expect(stopSwitchProblem("macos", { ...ok, humanInputDetection: false })).toMatch(/touch the mouse/);
    expect(stopSwitchProblem("macos", { emergencyStop: false, humanInputDetection: false })).toMatch(/--allow-no-stop-switch/);
  });
  it("sandboxed devices need no stop switch", () => {
    expect(stopSwitchProblem("browser", { emergencyStop: false, humanInputDetection: false })).toBeUndefined();
    expect(stopSwitchProblem("fake", { emergencyStop: false, humanInputDetection: false })).toBeUndefined();
  });
});

describe("taking over (review round 3, P2)", () => {
  it("warns plainly when the device could not confirm the release", () => {
    expect(takeoverLine(true)).toMatchObject({ warning: false });
    const t = takeoverLine(false);
    expect(t.warning).toBe(true);
    expect(t.text).toMatch(/could not confirm.*let go.*stuck/);
  });
});
