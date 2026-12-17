import { ActionSchema, parseKeyCombo, type Action, type CoordinateSpace, type Target } from "@jumpmaster/protocol";

/**
 * Canonical action tools for models without a native computer-use tool (vision and text modes).
 * One JSON-schema function per action. The same shapes are accepted as JSON in text.
 */

export interface FunctionTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const target = (withPoint: boolean) =>
  withPoint
    ? {
        x: { type: "number", description: "x coordinate" },
        y: { type: "number", description: "y coordinate" },
        element: { type: "string", description: "element id from the element list (alternative to x/y)" },
        expect: { type: "string", description: "label of what you expect to hit; checked before acting" },
      }
    : {
        element: { type: "string", description: "element id from the element list" },
        expect: { type: "string", description: "label of what you expect to hit; checked before acting" },
      };

export function canonicalTools(mode: "vision" | "text"): FunctionTool[] {
  const p = mode === "vision";
  const obj = (props: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties: props,
    required,
    additionalProperties: false,
  });
  return [
    {
      name: "click",
      description: "Click on a target.",
      parameters: obj(
        {
          ...target(p),
          button: { type: "string", enum: ["left", "right", "middle"] },
          count: { type: "integer", minimum: 1, maximum: 3, description: "2 = double click" },
          modifiers: { type: "array", items: { type: "string", enum: ["cmd", "ctrl", "alt", "shift"] } },
        },
        p ? [] : ["element"],
      ),
    },
    {
      name: "type_text",
      description: "Type text. If a target is given it is clicked first to focus it.",
      parameters: obj({ text: { type: "string" }, ...target(p) }, ["text"]),
    },
    {
      name: "press_keys",
      description: 'Press a key or chord, e.g. "enter", "cmd+s", "ctrl+shift+t", "escape".',
      parameters: obj({ keys: { type: "string" }, repeat: { type: "integer", minimum: 1, maximum: 50 } }, ["keys"]),
    },
    {
      name: "scroll",
      description: "Scroll at a target (or the pointer).",
      parameters: obj(
        { direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 30 }, ...target(p) },
        ["direction"],
      ),
    },
    {
      name: "drag",
      description: "Drag from one target to another.",
      parameters: obj(
        p
          ? {
              from_x: { type: "number" },
              from_y: { type: "number" },
              to_x: { type: "number" },
              to_y: { type: "number" },
              from_element: { type: "string" },
              to_element: { type: "string" },
              expect: { type: "string" },
            }
          : { from_element: { type: "string" }, to_element: { type: "string" } },
        p ? [] : ["from_element", "to_element"],
      ),
    },
    { name: "wait", description: "Wait for the screen to change, or a number of seconds.", parameters: obj({ seconds: { type: "number", minimum: 0, maximum: 30 } }) },
    { name: "open_app", description: "Open or switch to an application by name.", parameters: obj({ name: { type: "string" } }, ["name"]) },
    { name: "open_url", description: "Open a URL in the browser.", parameters: obj({ url: { type: "string" } }, ["url"]) },
    { name: "ask_user", description: "Ask the user a question when you need information only they have.", parameters: obj({ question: { type: "string" } }, ["question"]) },
    {
      name: "done",
      description: "Finish the task. Call this alone when the task is complete or cannot be completed.",
      parameters: obj({ success: { type: "boolean" }, summary: { type: "string" } }, ["success", "summary"]),
    },
  ];
}

export class CanonicalParseError extends Error {}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
}

function pickTarget(args: Record<string, unknown>, space: CoordinateSpace, prefix = ""): Target | undefined {
  const el = args[`${prefix}element`] ?? args[`${prefix}element_id`] ?? args[`${prefix}id`];
  if (typeof el === "string" || typeof el === "number") return { kind: "element", id: String(el).replace(/^\[|\]$/g, "") };
  const x = num(args[`${prefix}x`]);
  const y = num(args[`${prefix}y`]);
  if (x !== undefined && y !== undefined) return { kind: "point", x, y, space };
  return undefined;
}

/** Convert one canonical tool call (name + args) into canonical actions. */
export function parseCanonicalCall(name: string, rawArgs: unknown, space: CoordinateSpace): Action[] {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const expect = typeof args.expect === "string" && args.expect ? args.expect : undefined;
  const need = (t: Target | undefined, what: string): Target => {
    if (!t) throw new CanonicalParseError(`${name} needs ${what}`);
    return t;
  };
  const n = name.replace(/^computer[._]/, "");
  switch (n) {
    case "click":
    case "double_click":
    case "right_click": {
      const count = n === "double_click" ? 2 : (num(args.count) ?? 1);
      const button = n === "right_click" ? "right" : ((args.button as string) ?? "left");
      return [
        ActionSchema.parse({
          type: "click",
          target: need(pickTarget(args, space), "x/y or element"),
          button,
          count,
          modifiers: Array.isArray(args.modifiers) ? (args.modifiers as string[]).map((m) => parseKeyCombo(m)[0]) : [],
          expect,
        }),
      ];
    }
    case "type":
    case "type_text": {
      if (typeof args.text !== "string") throw new CanonicalParseError("type_text needs text");
      return [ActionSchema.parse({ type: "type", text: args.text, target: pickTarget(args, space), expect })];
    }
    case "key":
    case "press_keys":
    case "press_key":
    case "hotkey": {
      const keys = args.keys ?? args.key ?? args.combo;
      if (typeof keys !== "string" && !Array.isArray(keys)) throw new CanonicalParseError("press_keys needs keys");
      return [ActionSchema.parse({ type: "key", keys: parseKeyCombo(keys as string | string[]), repeat: num(args.repeat) ?? 1 })];
    }
    case "scroll":
      return [
        ActionSchema.parse({
          type: "scroll",
          direction: args.direction ?? "down",
          amount: Math.min(100, Math.max(1, Math.round(num(args.amount) ?? 3))),
          target: pickTarget(args, space),
        }),
      ];
    case "drag": {
      const from = need(pickTarget(args, space, "from_"), "a start");
      const to = need(pickTarget(args, space, "to_"), "an end");
      return [ActionSchema.parse({ type: "drag", from, to, expect })];
    }
    case "wait": {
      const s = num(args.seconds);
      return [ActionSchema.parse(s !== undefined ? { type: "wait", ms: Math.round(s * 1000) } : { type: "wait" })];
    }
    case "open_app":
      return [ActionSchema.parse({ type: "open_app", name: String(args.name ?? args.app ?? "") })];
    case "open_url":
    case "navigate":
      return [ActionSchema.parse({ type: "open_url", url: String(args.url ?? "") })];
    case "ask_user":
      return [ActionSchema.parse({ type: "ask_user", question: String(args.question ?? "") })];
    case "say":
      return [ActionSchema.parse({ type: "say", text: String(args.text ?? "") })];
    case "done":
    case "finish":
      return [ActionSchema.parse({ type: "done", success: args.success !== false, summary: String(args.summary ?? "") })];
    default:
      throw new CanonicalParseError(`unknown action "${name}"`);
  }
}

/**
 * Extract JSON action objects from free text (models without function calling).
 * Accepts {"action": "click", ...}, {"actions": [...]}, or a fenced ```json block.
 */
export function extractJsonActions(text: string): { name: string; args: Record<string, unknown> }[] {
  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1]!);
  if (candidates.length === 0) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  }
  const out: { name: string; args: Record<string, unknown> }[] = [];
  for (const c of candidates) {
    let v: unknown;
    try {
      v = JSON.parse(c);
    } catch {
      continue;
    }
    const items = Array.isArray(v) ? v : Array.isArray((v as { actions?: unknown }).actions) ? (v as { actions: unknown[] }).actions : [v];
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      const o = it as Record<string, unknown>;
      const name = (o.action ?? o.name ?? o.type) as string | undefined;
      if (typeof name !== "string") continue;
      const args = (o.args && typeof o.args === "object" ? o.args : o) as Record<string, unknown>;
      out.push({ name, args });
    }
  }
  return out;
}

export function jsonInTextInstructions(mode: "vision" | "text"): string {
  const tools = canonicalTools(mode)
    .map((t) => `- ${t.name}: ${t.description} Args: ${Object.keys((t.parameters as { properties: object }).properties).join(", ") || "none"}`)
    .join("\n");
  return `Reply with one JSON object per turn, in a \`\`\`json block: {"actions": [{"action": "<name>", ...args}]}.\nAvailable actions:\n${tools}`;
}
