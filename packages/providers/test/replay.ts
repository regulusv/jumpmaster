import { Raster } from "@jumpmaster/device";
import type { Observation } from "@jumpmaster/protocol";

/**
 * Replay harness for adapter conformance tests: a fetch that answers each request with the next
 * recorded response and keeps every request body for assertions. No keys, no network.
 *
 * The fixtures in this folder were written from the vendors' documentation and SDK type
 * definitions (2026-12-16). Re-record them against the live APIs before a leaderboard run:
 * `JUMPMASTER_RECORD=1 pnpm test` is reserved for that and not implemented yet.
 */

export interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

export function sse(events: ({ event?: string; data: unknown } | string)[], opts: { done?: boolean } = {}): Response {
  const text =
    events
      .map((e) => (typeof e === "string" ? e : `${e.event ? `event: ${e.event}\n` : ""}data: ${JSON.stringify(e.data)}\n\n`))
      .join("") + (opts.done ? "data: [DONE]\n\n" : "");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function replayFetch(responses: (Response | (() => Response))[]) {
  const requests: Captured[] = [];
  let i = 0;
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v));
    let body: unknown = init?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // keep as string
      }
    }
    requests.push({ url, method: init?.method ?? "GET", headers, body });
    const r = responses[i++];
    if (!r) return new Response(JSON.stringify({ error: { message: "no more recorded responses" } }), { status: 500 });
    return typeof r === "function" ? r() : r;
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const PNG = new Raster(64, 40).toPng().toString("base64");

export function observation(over: Partial<Observation> = {}): Observation {
  return {
    id: "obs",
    timestamp: 0,
    display: { id: "main", bounds: { x: 0, y: 0, width: 1280, height: 800 }, scaleFactor: 2, primary: true },
    frame: { mime: "image/png", data: PNG, width: 1280, height: 800, region: { x: 0, y: 0, width: 1280, height: 800 }, marked: false },
    elements: [
      { id: "e1", role: "textfield", label: "Name", value: "", bounds: { x: 10, y: 10, width: 200, height: 20 }, enabled: true, focused: false, secure: false },
      { id: "e2", role: "button", label: "Save", bounds: { x: 10, y: 40, width: 60, height: 20 }, enabled: true, focused: false, secure: false },
    ],
    cursor: { x: 0, y: 0 },
    focusedApp: { name: "TextEdit" },
    changed: true,
    ...over,
  };
}

export const PNG_B64 = PNG;
