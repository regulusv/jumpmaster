import type { Action } from "@jumpmaster/protocol";

/**
 * Local reflexes: short commands that need no judgement ("scroll down", "copy", "切换窗口") map
 * straight to actions in the core, without a model call. They still go through the policy engine
 * like any other action. Interactive use only: benchmark runs turn them off, because a leaderboard
 * row measures the model.
 *
 * Only a whole message matches. "save it as report.txt" is not a reflex; "save" is.
 */

export interface Reflex {
  /** What the user said, normalized. */
  text: string;
  /** Short name for logs and the model's note, e.g. "scroll down". */
  name: string;
  actions: Action[];
}

const key = (combo: string): Action => ({ type: "key", keys: combo.split("+"), repeat: 1 });
const scroll = (direction: "up" | "down"): Action => ({ type: "scroll", direction, amount: 5, modifiers: [] });

/** [name, patterns (whole message, case-insensitive), actions] */
const TABLE: [string, RegExp[], Action[]][] = [
  ["scroll down", [/^(scroll|page) down( (a bit|more|please))?$/, /^(向下|往下)(滚动?|翻页?)(一下|一点)?$/, /^下滚$/], [scroll("down")]],
  ["scroll up", [/^(scroll|page) up( (a bit|more|please))?$/, /^(向上|往上)(滚动?|翻页?)(一下|一点)?$/, /^上滚$/], [scroll("up")]],
  ["switch app", [/^(switch|next) app(lication)?$/, /^切换(应用|程序)$/], [key("cmd+tab")]],
  ["switch window", [/^(switch|next) window$/, /^切换窗口$/], [key("cmd+`")]],
  ["copy", [/^copy( (it|that|this))?$/, /^复制$/], [key("cmd+c")]],
  ["paste", [/^paste( (it|that|this))?$/, /^粘贴$/], [key("cmd+v")]],
  ["undo", [/^undo( (it|that))?$/, /^撤销$/], [key("cmd+z")]],
  ["redo", [/^redo$/, /^重做$/], [key("cmd+shift+z")]],
  ["select all", [/^select all$/, /^全选$/], [key("cmd+a")]],
  ["save", [/^save( (it|this|the file))?$/, /^保存$/], [key("cmd+s")]],
  ["find", [/^find$/, /^查找$/], [key("cmd+f")]],
  ["new tab", [/^(open a )?new tab$/, /^新(建)?标签页?$/], [key("cmd+t")]],
  ["close tab", [/^close (the )?tab$/, /^关闭标签页?$/], [key("cmd+w")]],
  ["go back", [/^(go )?back$/, /^(后退|返回)$/], [key("cmd+[")]],
  ["reload", [/^(reload|refresh)( the page)?$/, /^刷新(页面)?$/], [key("cmd+r")]],
  ["zoom in", [/^zoom in$/, /^放大$/], [key("cmd+=")]],
  ["zoom out", [/^zoom out$/, /^缩小$/], [key("cmd+-")]],
];

export function normalizeCommand(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s。.!！？?，,]+$/u, "")
    .replace(/^(please |请|帮我)/u, "")
    .replace(/\s+/g, " ");
}

/** The reflex for a whole message, or undefined when the model should handle it. */
export function matchReflex(text: string): Reflex | undefined {
  const t = normalizeCommand(text);
  if (!t || t.length > 40) return undefined;
  for (const [name, patterns, actions] of TABLE) {
    if (patterns.some((p) => p.test(t))) return { text: t, name, actions: actions.map((a) => structuredClone(a)) };
  }
  return undefined;
}

export const REFLEX_NAMES = TABLE.map(([n]) => n);
