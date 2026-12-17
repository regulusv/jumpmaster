import { FakeDevice } from "@jumpmaster/device";
import type { Device } from "@jumpmaster/protocol";
import { GeminiLivePilot, live, ModelRegistry, observeOptionsFor, pilotSlot, RecordedLive, type Transcriber } from "@jumpmaster/providers";
import type { Drive } from "./controller.ts";

/**
 * Offline demo: a small fake desktop and a replayed Gemini Live model. No API key, no Mac, no
 * network. It shows the whole loop (live view, markers, narration, activity, stop, takeover)
 * and is what the Linux tests and screenshots use. The replay ignores what you type.
 */

export function demoDevice(): Device {
  return new FakeDevice({
    focusedApp: "Notes",
    width: 1280,
    height: 800,
    settleMs: 80,
    elements: [
      { id: "win", role: "window", label: "Notes", bounds: { x: 80, y: 60, width: 1000, height: 640 } },
      { id: "title", role: "textfield", label: "Title", bounds: { x: 110, y: 110, width: 520, height: 30 } },
      { id: "body", role: "textarea", label: "Note body", bounds: { x: 110, y: 160, width: 940, height: 440 } },
      { id: "save", role: "button", label: "Save note", bounds: { x: 950, y: 640, width: 100, height: 34 } },
      { id: "trash", role: "button", label: "Delete note", bounds: { x: 830, y: 640, width: 110, height: 34 } },
    ],
  });
}

export function demoScript() {
  return [
    [live.say("I'll write the title first."), live.call("c1", "type_text", { element: "title", text: "Shopping list" }), live.usage(1800, 24)],
    [live.say("Now the items."), live.call("c2", "type_text", { element: "body", text: "milk, eggs, coffee" })],
    [live.say("Saving the note."), live.call("c3", "click", { element: "save", expect: "Save note" })],
    [live.say("Done, the note is saved."), live.call("c4", "done", { success: true, summary: "Wrote a shopping list note and saved it." }), live.end()],
  ];
}

export function demoDrive(delayMs = 700): (environment: string) => Promise<Drive> {
  return async (environment) => {
    const caps = new ModelRegistry().resolve("gemini:gemini-3.8-live");
    const base = pilotSlot({ capabilities: caps, mode: "stream", reasoning: "default", environment });
    return {
      primary: caps,
      mode: "stream",
      observe: observeOptionsFor(caps, "stream"),
      slots: [
        {
          ...base,
          ref: `${caps.ref} (replay)`,
          create: () => new GeminiLivePilot({ capabilities: caps, mode: "stream", reasoning: "default", environment }, { connect: new RecordedLive(demoScript(), delayMs).connect }),
        },
      ],
    };
  };
}

/** The demo's "speech to text": returns a fixed sentence. */
export const demoTranscriber: Transcriber = {
  ref: "demo",
  transcribe: async () => "Write a shopping list note and save it",
};
