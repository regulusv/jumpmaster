/**
 * Canonical key names. Every adapter maps its vendor's key vocabulary to these,
 * and every device maps these to its platform's key codes.
 *
 * Canonical names are lowercase. Modifiers: `cmd`, `ctrl`, `alt`, `shift`, `fn`.
 * Named keys: enter, escape, tab, backspace, delete, space, up, down, left, right,
 * home, end, pageup, pagedown, f1..f24, capslock, insert.
 * Anything else is a single printable character ("a", "1", "/").
 */
export const MODIFIER_KEYS = ["cmd", "ctrl", "alt", "shift", "fn"] as const;
export type ModifierKey = (typeof MODIFIER_KEYS)[number];

const NAMED_KEYS = new Set([
  "enter",
  "escape",
  "tab",
  "backspace",
  "delete",
  "space",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "capslock",
  "insert",
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
  ...MODIFIER_KEYS,
]);

const ALIASES: Record<string, string> = {
  // modifiers
  command: "cmd",
  meta: "cmd",
  super: "cmd",
  win: "cmd",
  windows: "cmd",
  os: "cmd",
  control: "ctrl",
  ctl: "ctrl",
  option: "alt",
  opt: "alt",
  altgr: "alt",
  shift_l: "shift",
  shift_r: "shift",
  control_l: "ctrl",
  control_r: "ctrl",
  alt_l: "alt",
  alt_r: "alt",
  super_l: "cmd",
  super_r: "cmd",
  meta_l: "cmd",
  meta_r: "cmd",
  // enter
  return: "enter",
  kp_enter: "enter",
  ret: "enter",
  // escape
  esc: "escape",
  // backspace / delete
  back_space: "backspace",
  bksp: "backspace",
  del: "delete",
  forwarddelete: "delete",
  // arrows
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  up_arrow: "up",
  down_arrow: "down",
  left_arrow: "left",
  right_arrow: "right",
  // paging
  page_up: "pageup",
  page_down: "pagedown",
  prior: "pageup",
  next: "pagedown",
  pgup: "pageup",
  pgdn: "pagedown",
  caps_lock: "capslock",
  spacebar: "space",
  " ": "space",
  // symbols that xdotool spells out
  minus: "-",
  plus: "+",
  equal: "=",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  apostrophe: "'",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
};

export class UnknownKeyError extends Error {
  readonly key: string;
  constructor(key: string) {
    super(`unknown key: ${JSON.stringify(key)}`);
    this.key = key;
  }
}

/** Normalize one key name from any vendor vocabulary to the canonical name. */
export function normalizeKey(raw: string): string {
  if (raw.length === 1) return raw === " " ? "space" : raw.toLowerCase();
  const k = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const compact = k.replace(/_/g, "");
  if (NAMED_KEYS.has(k)) return k;
  if (NAMED_KEYS.has(compact)) return compact;
  if (ALIASES[k]) return ALIASES[k];
  if (ALIASES[compact]) return ALIASES[compact];
  if (/^key[a-z]$/.test(compact)) return compact.slice(3); // "KeyA" (DOM code)
  if (/^digit[0-9]$/.test(compact)) return compact.slice(5);
  throw new UnknownKeyError(raw);
}

/**
 * Parse a combination such as "ctrl+shift+t", "cmd+Return" or an array such as ["CTRL", "C"].
 * A lone "+" is kept as the plus key.
 */
export function parseKeyCombo(combo: string | readonly string[]): string[] {
  const parts =
    typeof combo === "string" ? (combo === "+" ? ["+"] : combo.split(/\+(?!$)/).filter((p) => p.length > 0)) : [...combo];
  return parts.map(normalizeKey);
}

export function isModifier(key: string): key is ModifierKey {
  return (MODIFIER_KEYS as readonly string[]).includes(key);
}

/** Keys that move focus or submit but never put characters into a field. */
const FIELD_SAFE_KEYS = new Set(["tab", "escape", "enter", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"]);

/**
 * Whether a key chord may be sent while a password field has focus. Every host and the policy use
 * this one rule: only navigation keys pass. Letters, digits, space, paste (cmd+v), backspace and
 * anything else are refused, whatever the modifiers.
 */
export function keysAllowedInSecureField(keys: readonly string[]): boolean {
  return keys.every((k) => isModifier(k) || FIELD_SAFE_KEYS.has(k));
}
