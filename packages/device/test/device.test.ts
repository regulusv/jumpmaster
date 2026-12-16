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
    expect(hello.protocolVersion).toBe("1.0.0");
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
    const dev = await BrowserDevice.launch({ sites: { "http://t.anydive.test": new URL("./fixtures/", import.meta.url).pathname }, startUrl: "http://t.anydive.test/login.html", width: 640, height: 400 });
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
});
