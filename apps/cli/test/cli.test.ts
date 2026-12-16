import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { findChrome, JsonRpcDevice } from "@anydive/device";

const run = promisify(execFile);
const BIN = new URL("../bin/anydive.mjs", import.meta.url).pathname;
const env = { ...process.env, ANTHROPIC_API_KEY: "", NO_COLOR: "1" };

describe("anydive CLI", () => {
  it("lists the 30 tasks", async () => {
    const { stdout } = await run("node", [BIN, "bench", "list"], { env });
    expect(stdout.trim().split("\n")).toHaveLength(30);
  });

  it("fails clearly without an API key", async () => {
    const cfg = join(await mkdtemp(join(tmpdir(), "anydive-")), "none.toml");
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
    const out = await mkdtemp(join(tmpdir(), "anydive-runs-"));
    const { stdout } = await run("node", [BIN, "bench", "run", "-m", "mock:reference", "--tasks", "T05,T17", "--runs", "1", "--out", out], { env, timeout: 90_000 });
    expect(stdout).toContain("mock:reference");
    const board = JSON.parse(await readFile(join(out, "leaderboard.json"), "utf8"));
    expect(board.entries[0]).toMatchObject({ model: "mock:reference", successRate: 1, tasksSolved: 2 });
    const records = (await readFile(join(out, "records.jsonl"), "utf8")).trim().split("\n");
    expect(records).toHaveLength(2);
  });
});
