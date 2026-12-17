import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { BrowserDevice, FakeDevice, findChrome, JsonRpcDevice, serveDevice } from "../src/index.ts";

const scene = () =>
  new FakeDevice({
    focusedApp: "Notes",
    blocklist: ["1Password"],
    humanQuietMs: 100,
    elements: [
      { id: "title", role: "textfield", label: "Title", bounds: { x: 10, y: 10, width: 200, height: 24 } },
      { id: "pw", role: "textfield", label: "Password", secure: true, bounds: { x: 10, y: 50, width: 200, height: 24 } },
      { id: "vault", role: "button", label: "Unlock", app: "1Password", bounds: { x: 300, y: 10, width: 80, height: 24 } },
    ],
  });

describe("JSON-RPC device protocol", () => {
  it("round-trips hello, observe, perform and refusals over stdio framing", async () => {
    const fake = scene();
    const toHost = new PassThrough();
    const fromHost = new PassThrough();
    void serveDevice(fake, toHost, fromHost);
    const dev = new JsonRpcDevice(fromHost, toHost);
    const hello = await dev.hello();
    expect(hello.protocolVersion).toBe("1.1.0");
    const obs = await dev.observe({ maxLongEdge: 320 });
    expect(obs.frame?.width).toBeLessThanOrEqual(320);
    expect(obs.elements?.map((e) => e.label)).not.toContain("Unlock"); // blocklisted app is invisible
    expect(await dev.perform({ type: "click", at: { x: 20, y: 20 } })).toMatchObject({ ok: true });
    expect(await dev.perform({ type: "click", at: { x: 20, y: 60 } })).toMatchObject({ ok: true });
    expect(await dev.perform({ type: "type", text: "hunter2" })).toMatchObject({ ok: false, code: "secure_field" });
    expect(await dev.perform({ type: "click", at: { x: 320, y: 20 } })).toMatchObject({ ok: false, code: "blocked_app" });
    expect(await dev.perform({ type: "click", at: { x: 99999, y: 20 } })).toMatchObject({ ok: false, code: "out_of_bounds" });
    await dev.close();
  });

  it("forwards emergency stop events and refuses input until cleared", async () => {
    const fake = scene();
    const toHost = new PassThrough();
    const fromHost = new PassThrough();
    void serveDevice(fake, toHost, fromHost);
    const dev = new JsonRpcDevice(fromHost, toHost);
    await dev.hello();
    const seen: string[] = [];
    dev.onEvent((e) => seen.push(e.type));
    fake.triggerEmergencyStop();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toContain("emergency_stop");
    expect(await dev.perform({ type: "key", keys: ["enter"] })).toMatchObject({ ok: false, code: "estopped" });
    await dev.clearEmergencyStop();
    expect(await dev.perform({ type: "key", keys: ["enter"] })).toMatchObject({ ok: true });
    await dev.close();
  });
});

describe.skipIf(!findChrome())("browser device", () => {
  it("serves local sites hermetically and refuses password typing", async () => {
    const dev = await BrowserDevice.launch({ sites: { "http://t.jumpmaster.test": new URL("./fixtures/", import.meta.url).pathname }, startUrl: "http://t.jumpmaster.test/login.html", width: 640, height: 400 });
    try {
      const obs = await dev.observe({ maxLongEdge: 640 });
      const pw = obs.elements!.find((e) => e.secure)!;
      expect(pw).toBeDefined();
      const c = { x: pw.bounds.x + 5, y: pw.bounds.y + 5 };
      expect(await dev.perform({ type: "click", at: c })).toMatchObject({ ok: true });
      expect(await dev.perform({ type: "type", text: "secret" })).toMatchObject({ ok: false, code: "secure_field" });
      // Anything outside the served origin is blocked (benchmark runs are offline).
      const status = await dev.inspect(() => fetch("https://example.com").then(() => "reached", () => "blocked"));
      expect(status).toBe("blocked");
    } finally {
      await dev.close();
    }
  });

  it("simulated user input: the device refuses input while the user is active, release_all lets go, a held key stops early", async () => {
    const dev = await BrowserDevice.launch({ sites: { "http://t.jumpmaster.test": new URL("./fixtures/", import.meta.url).pathname }, startUrl: "http://t.jumpmaster.test/login.html", width: 640, height: 400, humanQuietMs: 300 });
    try {
      const seen: string[] = [];
      dev.onEvent((e) => seen.push(e.type));
      expect(await dev.perform({ type: "mouse_down", button: "left" })).toMatchObject({ ok: true });
      expect([...dev.buttonsDown]).toEqual(["left"]);
      let played = false;
      const user = dev.simulateHumanInput(async (page) => {
        await page.mouse.move(10, 10);
        played = true;
      });
      // The user is active at once: synthetic input is refused, but letting go is always allowed.
      expect(await dev.perform({ type: "click", at: { x: 20, y: 20 } })).toMatchObject({ ok: false, code: "human_active" });
      expect(await dev.perform({ type: "release_all" })).toMatchObject({ ok: true });
      expect([...dev.buttonsDown]).toEqual([]);
      await user;
      expect(played).toBe(true);
      expect(seen.filter((t) => t === "human_input")).toHaveLength(2);
      await new Promise((r) => setTimeout(r, 350));
      // A held key is let go as soon as the user takes over.
      const hold = dev.perform({ type: "hold_key", keys: ["shift"], durationMs: 3000 });
      await new Promise((r) => setTimeout(r, 100));
      const t0 = Date.now();
      void dev.simulateHumanInput();
      expect(await hold).toMatchObject({ ok: false, code: "human_active" });
      expect(Date.now() - t0).toBeLessThan(500);
      expect([...dev.keysDown]).toEqual([]);
    } finally {
      await dev.close();
    }
  });
});
