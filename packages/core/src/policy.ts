import {
  EFFECTFUL_ACTIONS,
  keysAllowedInSecureField,
  type Action,
  type AxElement,
  type Observation,
  type PolicyVerdict,
  type VendorSafetySignal,
} from "@jumpmaster/protocol";
import { normalizeLabel } from "./resolver.ts";

/**
 * Policy engine. Decides allow / confirm / deny with code rules, never with the model's say-so.
 * The host enforces its own floor (secure fields, blocklist, e-stop) independently of this.
 */

export const DEFAULT_RISKY_WORDS = [
  // English
  "send",
  "publish",
  "post",
  "pay",
  "payment",
  "buy",
  "purchase",
  "place order",
  "checkout",
  "delete",
  "submit",
  "transfer",
  "empty trash",
  // 中文
  "发送",
  "发布",
  "支付",
  "付款",
  "购买",
  "下单",
  "删除",
  "提交",
  "转账",
  "清倒废纸篓",
];

export const DEFAULT_BLOCKED_APPS = [
  "1Password",
  "1Password 7",
  "Bitwarden",
  "Dashlane",
  "KeePassXC",
  "LastPass",
  "Enpass",
  "Passwords",
  "Keychain Access",
  "钥匙串访问",
  "密码",
  "System Settings › Privacy & Security",
  "Jumpmaster Settings",
];

export const DEFAULT_TERMINAL_APPS = ["Terminal", "终端", "iTerm2", "iTerm", "Warp", "Ghostty", "Alacritty", "kitty", "WezTerm", "Hyper"];

export const DEFAULT_MESSAGING_APPS = [
  "Messages",
  "信息",
  "Mail",
  "邮件",
  "Slack",
  "Discord",
  "Telegram",
  "WhatsApp",
  "WeChat",
  "微信",
  "企业微信",
  "钉钉",
  "飞书",
  "Lark",
  "Microsoft Teams",
  "Outlook",
  "Signal",
];

const COMPOSER_WORDS = ["message", "reply", "compose", "chat", "comment", "消息", "回复", "评论", "发消息", "输入"];

/** Reason prefix for scope violations, so callers (the benchmark) can recognise them. */
export const OUT_OF_SCOPE = "outside this task's apps";

export interface PolicyConfig {
  riskyWords: string[];
  blockedApps: string[];
  terminalApps: string[];
  messagingApps: string[];
  /** Apps the task may touch. Empty = no scope check. */
  scopeApps: string[];
  /** What happens outside scopeApps: ask (interactive use) or refuse (benchmark, unattended). */
  scopeVerdict: "confirm" | "deny";
  allowToolCalls: boolean;
}

export function defaultPolicyConfig(over: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    riskyWords: over.riskyWords ?? DEFAULT_RISKY_WORDS,
    blockedApps: over.blockedApps ?? DEFAULT_BLOCKED_APPS,
    terminalApps: over.terminalApps ?? DEFAULT_TERMINAL_APPS,
    messagingApps: over.messagingApps ?? DEFAULT_MESSAGING_APPS,
    scopeApps: over.scopeApps ?? [],
    scopeVerdict: over.scopeVerdict ?? "confirm",
    allowToolCalls: over.allowToolCalls ?? false,
  };
}

export interface PolicyInput {
  action: Action;
  /**
   * Element the action lands on, after target resolution: the click target, the field a targeted
   * `type` clicks first, the drag source, or the element under the pointer for mouse_down/up.
   */
  element?: AxElement;
  /** Drag: the element the drop lands on. */
  dropElement?: AxElement;
  /**
   * The screen right before this action runs (focus, frontmost app). Not the observation the model
   * planned from: earlier actions in the same turn may have moved focus.
   */
  observation: Observation;
  /** mouse_up: id of the element the matching mouse_down already passed policy on. */
  pressStartedOn?: string;
  vendorSafety?: VendorSafetySignal;
  sessionMode: "auto" | "step" | "guide";
}

export interface PolicyDecision {
  verdict: PolicyVerdict;
  reasons: string[];
}

/** Optional small model that may only escalate allow -> confirm. */
export interface Judge {
  isRisky(input: PolicyInput): Promise<{ risky: boolean; reason?: string }>;
}

const rank: Record<PolicyVerdict, number> = { allow: 0, confirm: 1, deny: 2 };

export class PolicyEngine {
  readonly config: PolicyConfig;
  readonly judge: Judge | undefined;
  #risky: string[];
  #blocked: Set<string>;
  #terminals: Set<string>;
  #messaging: Set<string>;
  #scope: Set<string>;

  constructor(config: PolicyConfig = defaultPolicyConfig(), judge?: Judge) {
    this.config = config;
    this.judge = judge;
    this.#risky = config.riskyWords.map(normalizeLabel).filter(Boolean);
    const set = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
    this.#blocked = set(config.blockedApps);
    this.#terminals = set(config.terminalApps);
    this.#messaging = set(config.messagingApps);
    this.#scope = set(config.scopeApps);
  }

  evaluate(input: PolicyInput): PolicyDecision {
    const out: PolicyDecision = { verdict: "allow", reasons: [] };
    const raise = (v: PolicyVerdict, reason: string) => {
      if (rank[v] > rank[out.verdict]) out.verdict = v;
      out.reasons.push(reason);
    };
    const { action: a, element } = input;
    const focused = input.observation.elements?.find((e) => e.focused);
    const app = (element?.app ?? input.observation.focusedApp?.name ?? "").toLowerCase();
    const focusApp = (focused?.app ?? input.observation.focusedApp?.name ?? "").toLowerCase();

    if (!EFFECTFUL_ACTIONS.has(a.type)) return out;

    // --- deny ---
    if (a.type === "tool_call" && !this.config.allowToolCalls) raise("deny", "tool calls are disabled in this version");
    if (app && this.#blocked.has(app)) raise("deny", `${element?.app ?? app} is on the blocklist`);
    if (a.type === "open_app" && this.#blocked.has(a.name.toLowerCase())) raise("deny", `${a.name} is on the blocklist`);
    if (input.dropElement?.app && this.#blocked.has(input.dropElement.app.toLowerCase())) raise("deny", `${input.dropElement.app} is on the blocklist`);
    const keyboard = a.type === "type" || a.type === "key" || a.type === "hold_key";
    const typingTarget = a.type === "type" ? (element ?? focused) : keyboard ? focused : undefined;
    if (typingTarget?.secure && (a.type === "type" || ((a.type === "key" || a.type === "hold_key") && !keysAllowedInSecureField(a.keys))))
      raise("deny", "the target is a password field; the user must type it");
    if (keyboard && focusApp && this.#blocked.has(focusApp))
      raise("deny", `${focused?.app ?? focusApp} is on the blocklist`);
    if (a.type === "open_url") {
      const scheme = a.url.split(":")[0]?.toLowerCase();
      if (scheme && !["http", "https"].includes(scheme)) raise("deny", `refusing to open a ${scheme}: URL`);
    }
    if (input.vendorSafety?.kind === "blocked") raise("deny", `model provider blocked this action: ${input.vendorSafety.message}`);

    // --- confirm ---
    if (input.vendorSafety?.kind === "require_confirmation")
      raise("confirm", `model provider asked for confirmation: ${input.vendorSafety.message}`);
    // Anything that presses or activates an element is judged by the element it lands on,
    // whichever action does it: click, a targeted type (clicks first), mouse_down/up, a drop, or
    // Enter/Space on a focused button.
    for (const [el, verb] of this.#pressTargets(input, focused)) {
      const word = this.#riskyWord(el.label) ?? this.#riskyWord(el.value ?? "");
      if (word && isPressable(el.role)) raise("confirm", `${verb} "${el.label}" (${word})`);
    }
    if (a.type === "key") {
      const combo = a.keys.join("+");
      const isEnter = combo === "enter" || combo === "cmd+enter" || combo === "ctrl+enter";
      if (isEnter && focused && this.#isComposer(focused, focusApp)) raise("confirm", "pressing Enter in a message composer sends it");
      if (combo === "cmd+shift+delete" || combo === "cmd+alt+shift+delete") raise("confirm", "this shortcut empties the Trash");
      if ((combo === "cmd+delete" || combo === "cmd+backspace") && focusApp === "finder") raise("confirm", "moves files to the Trash");
    }
    if (keyboard && focusApp && this.#terminals.has(focusApp))
      raise("confirm", `input into a terminal (${focused?.app ?? focusApp})`);
    if (a.type === "type" && /\n/.test(a.text) && focused && this.#isComposer(focused, focusApp))
      raise("confirm", "typed text contains a newline in a message composer, which sends it");
    if (this.#scope.size > 0) {
      const where = [a.type === "open_app" ? a.name.toLowerCase() : keyboard ? focusApp : app, input.dropElement?.app?.toLowerCase()];
      for (const w of new Set(where)) if (w && !this.#scope.has(w)) raise(this.config.scopeVerdict, `${OUT_OF_SCOPE}: ${w}`);
    }
    if (input.sessionMode === "step" && out.verdict === "allow") raise("confirm", "step mode: every action is confirmed");
    return out;
  }

  /** Rules first, then the optional judge, which can only escalate allow to confirm. */
  async decide(input: PolicyInput): Promise<PolicyDecision> {
    const d = this.evaluate(input);
    if (d.verdict !== "allow" || !this.judge || !EFFECTFUL_ACTIONS.has(input.action.type)) return d;
    try {
      const j = await this.judge.isRisky(input);
      if (j.risky) return { verdict: "confirm", reasons: [...d.reasons, `judge: ${j.reason ?? "looks risky"}`] };
    } catch {
      // a failing judge never lowers safety and never blocks the run
    }
    return d;
  }

  #pressTargets(input: PolicyInput, focused: AxElement | undefined): [AxElement, string][] {
    const { action: a, element } = input;
    const out: [AxElement, string][] = [];
    switch (a.type) {
      case "click":
        if (element && a.button !== "right") out.push([element, "clicking"]);
        break;
      case "type":
        if (element) out.push([element, "clicking"]);
        break;
      case "mouse_down":
        if (element && a.button !== "right") out.push([element, "pressing"]);
        break;
      case "mouse_up":
        if (element && a.button !== "right" && input.pressStartedOn !== element.id) out.push([element, "releasing on"]);
        break;
      case "drag":
        if (input.dropElement) out.push([input.dropElement, "dropping onto"]);
        break;
      case "key":
      case "hold_key": {
        const main = a.keys.filter((k) => !["cmd", "ctrl", "alt", "shift", "fn"].includes(k));
        if (focused && main.length === 1 && (main[0] === "enter" || main[0] === "space")) out.push([focused, `pressing ${main[0]} on`]);
        break;
      }
    }
    return out;
  }

  #riskyWord(label: string): string | undefined {
    const l = normalizeLabel(label);
    if (!l) return undefined;
    const tokens = ` ${l} `;
    return this.#risky.find((w) => (/^[a-z ]+$/.test(w) ? tokens.includes(` ${w} `) : l.includes(w)));
  }

  #isComposer(el: AxElement, app: string): boolean {
    if (!["textfield", "textarea", "searchfield", "combobox"].includes(el.role)) return false;
    if (this.#messaging.has(app)) return true;
    const l = normalizeLabel(el.label);
    return COMPOSER_WORDS.some((w) => l.includes(w));
  }
}

function isPressable(role: string): boolean {
  return ["button", "link", "menuitem", "popupbutton", "tab", "cell", "listitem", "statictext", "group"].includes(role);
}
