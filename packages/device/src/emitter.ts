import type { DeviceEvent } from "@jumpmaster/protocol";

export class DeviceEventEmitter {
  #listeners = new Set<(e: DeviceEvent) => void>();

  on(listener: (e: DeviceEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(event: DeviceEvent): void {
    for (const l of [...this.#listeners]) {
      try {
        l(event);
      } catch {
        // a listener's failure must not break the device
      }
    }
  }
}

/**
 * Double-Escape detector shared by hosts: two human Esc presses within `windowMs`.
 * Synthetic (model-issued) Escapes must never be fed into this.
 */
export class DoubleEscapeDetector {
  #last = -Infinity;
  readonly windowMs: number;
  constructor(windowMs = 1000) {
    this.windowMs = windowMs;
  }
  /** Returns true when this press completes a double press. */
  press(at: number): boolean {
    const hit = at - this.#last <= this.windowMs;
    this.#last = hit ? -Infinity : at;
    return hit;
  }
}
