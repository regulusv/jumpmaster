import {
  EFFECTFUL_ACTIONS,
  type Action,
  type AxElement,
  type Observation,
  type PolicyVerdict,
  type VendorSafetySignal,
} from "@anydive/protocol";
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
  "AnyDive Settings",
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

export interface PolicyConfig {
  riskyWords: string[];
  blockedApps: string[];
  terminalApps: string[];
  messagingApps: string[];
  /** Apps the task may touch. Empty = no scope check. */
  scopeApps: string[];
  allowToolCalls: boolean;
}

export function defaultPolicyConfig(over: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    riskyWords: over.riskyWords ?? DEFAULT_RISKY_WORDS,
    blockedApps: over.blockedApps ?? DEFAULT_BLOCKED_APPS,
    terminalApps: over.terminalApps ?? DEFAULT_TERMINAL_APPS,
    messagingApps: over.messagingApps ?? DEFAULT_MESSAGING_APPS,
    scopeApps: over.scopeApps ?? [],
    allowToolCalls: over.allowToolCalls ?? false,
  };
}

export interface PolicyInput {
  action: Action;
  /** Element the action lands on, after target resolution. */
  element?: AxElement;
  observation: Observation;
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
    const typingTarget = a.type === "type" ? (element ?? focused) : a.type === "key" ? focused : undefined;
    if (typingTarget?.secure && (a.type === "type" || (a.type === "key" && a.keys.some((k) => k.length === 1))))
      raise("deny", "the target is a password field; the user must type it");
    if ((a.type === "type" || a.type === "key") && focusApp && this.#blocked.has(focusApp))
      raise("deny", `${focused?.app ?? focusApp} is on the blocklist`);
    if (a.type === "open_url") {
      const scheme = a.url.split(":")[0]?.toLowerCase();
      if (scheme && !["http", "https"].includes(scheme)) raise("deny", `refusing to open a ${scheme}: URL`);
    }
    if (input.vendorSafety?.kind === "blocked") raise("deny", `model provider blocked this action: ${input.vendorSafety.message}`);

    // --- confirm ---
    if (input.vendorSafety?.kind === "require_confirmation")
      raise("confirm", `model provider asked for confirmation: ${input.vendorSafety.message}`);
    if (a.type === "click" && a.button === "left" && element) {
      const word = this.#riskyWord(element.label) ?? this.#riskyWord(element.value ?? "");
      if (word && isPressable(element.role)) raise("confirm", `clicking "${element.label}" (${word})`);
    }
    if (a.type === "key") {
      const combo = a.keys.join("+");
      const isEnter = combo === "enter" || combo === "cmd+enter" || combo === "ctrl+enter";
      if (isEnter && focused && this.#isComposer(focused, focusApp)) raise("confirm", "pressing Enter in a message composer sends it");
      if (combo === "cmd+shift+delete" || combo === "cmd+alt+shift+delete") raise("confirm", "this shortcut empties the Trash");
      if ((combo === "cmd+delete" || combo === "cmd+backspace") && focusApp === "finder") raise("confirm", "moves files to the Trash");
    }
    if ((a.type === "type" || a.type === "key") && focusApp && this.#terminals.has(focusApp))
      raise("confirm", `input into a terminal (${focused?.app ?? focusApp})`);
    if (a.type === "type" && /\n/.test(a.text) && focused && this.#isComposer(focused, focusApp))
      raise("confirm", "typed text contains a newline in a message composer, which sends it");
    if (this.#scope.size > 0) {
      const where = a.type === "open_app" ? a.name.toLowerCase() : a.type === "type" || a.type === "key" ? focusApp : app;
      if (where && !this.#scope.has(where)) raise("confirm", `${where} is outside this task's apps`);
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
