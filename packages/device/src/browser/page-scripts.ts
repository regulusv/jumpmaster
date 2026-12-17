/**
 * Functions evaluated inside the page by the browser device. They must be self-contained:
 * Playwright serializes them with Function.prototype.toString().
 */

export interface PageAxElement {
  id: string;
  role: string;
  label: string;
  value?: string;
  bounds: { x: number; y: number; width: number; height: number };
  enabled: boolean;
  focused: boolean;
  secure: boolean;
  checked?: boolean;
  parent?: string;
}

/** Collect a flat accessibility summary of visible, meaningful elements. */
export function collectElements(args: { max: number; point?: { x: number; y: number } }): PageAxElement[] | PageAxElement | null {
  const w = window as unknown as { __jumpmasterSeq?: number; __jumpmasterIds?: WeakMap<Element, string> };
  w.__jumpmasterSeq ??= 0;
  w.__jumpmasterIds ??= new WeakMap();
  const ids = w.__jumpmasterIds;
  const idOf = (el: Element): string => {
    let id = ids.get(el);
    if (!id) {
      id = `e${++w.__jumpmasterSeq!}`;
      ids.set(el, id);
    }
    return id;
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const INTERACTIVE =
    'button, a[href], input, select, textarea, [role], [draggable="true"], [contenteditable="true"], [data-ax-role], [tabindex]:not([tabindex="-1"]), summary';
  const TEXTUAL = "h1, h2, h3, h4, p, label, li, td, th, output, legend, [data-ax-text], span, div";

  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute("data-ax-role") ?? el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "a") return "link";
    if (tag === "select") return "popupbutton";
    if (tag === "textarea") return "textarea";
    if (tag === "input") {
      const t = ((el as HTMLInputElement).type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "button" || t === "submit" || t === "reset") return "button";
      if (t === "hidden") return null;
      return "textfield";
    }
    if ((el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable) return "textarea";
    if (el.getAttribute("draggable") === "true") return "draggable";
    if (/^h[1-4]$/.test(tag)) return "heading";
    if (tag === "li") return "listitem";
    if (tag === "td" || tag === "th") return "cell";
    return null;
  };

  const ownText = (el: Element): string => {
    let s = "";
    for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) s += n.textContent ?? "";
    return s.replace(/\s+/g, " ").trim();
  };

  const labelOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      const t = labelledby
        .split(/\s+/)
        .map((i) => document.getElementById(i)?.textContent ?? "")
        .join(" ")
        .trim();
      if (t) return t;
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) return (labels[0]!.textContent ?? "").replace(/\s+/g, " ").trim();
    const ph = el.getAttribute("placeholder");
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && ((el as HTMLInputElement).type === "button" || (el as HTMLInputElement).type === "submit"))
      return (el as HTMLInputElement).value;
    const text = (el as HTMLElement).innerText ?? el.textContent ?? "";
    const t = text.replace(/\s+/g, " ").trim();
    if (t && tag !== "input" && tag !== "textarea" && tag !== "select") return t.length > 100 ? `${t.slice(0, 100)}…` : t;
    return ph ?? el.getAttribute("title") ?? el.getAttribute("alt") ?? el.getAttribute("name") ?? "";
  };

  const visible = (el: Element): DOMRect | null => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    if (r.right < 0 || r.bottom < 0 || r.left > vw || r.top > vh) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return null;
    if (el.closest('[aria-hidden="true"], [data-jumpmaster-overlay]')) return null;
    // Clip by scrolling/overflow-hidden ancestors, so items scrolled out of a list are not offered.
    let l = Math.max(r.left, 0), t = Math.max(r.top, 0), rr = Math.min(r.right, vw), b = Math.min(r.bottom, vh);
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (ps.overflowX === "visible" && ps.overflowY === "visible") continue;
      const pr = p.getBoundingClientRect();
      if (ps.overflowX !== "visible") (l = Math.max(l, pr.left)), (rr = Math.min(rr, pr.right));
      if (ps.overflowY !== "visible") (t = Math.max(t, pr.top)), (b = Math.min(b, pr.bottom));
    }
    if (rr - l < 1 || b - t < 1) return null;
    return new DOMRect(l, t, rr - l, b - t);
  };

  const describe = (el: Element, role: string, r: DOMRect): PageAxElement => {
    const input = el as HTMLInputElement;
    const tag = el.tagName.toLowerCase();
    const isField = tag === "input" || tag === "textarea" || tag === "select";
    const secure = tag === "input" && input.type === "password";
    let value: string | undefined;
    if (isField && input.type !== "checkbox" && input.type !== "radio") value = secure ? (input.value ? "••••" : "") : input.value;
    else if ((el as HTMLElement).isContentEditable) value = (el as HTMLElement).innerText;
    else if (el.getAttribute("aria-valuenow")) value = el.getAttribute("aria-valuenow")!;
    let parentEl = el.parentElement;
    let parent: string | undefined;
    while (parentEl) {
      const pid = ids.get(parentEl);
      if (pid) {
        parent = pid;
        break;
      }
      parentEl = parentEl.parentElement;
    }
    const checked =
      tag === "input" && (input.type === "checkbox" || input.type === "radio")
        ? input.checked
        : el.getAttribute("aria-checked") !== null
          ? el.getAttribute("aria-checked") === "true"
          : undefined;
    return {
      id: idOf(el),
      role,
      label: labelOf(el),
      value,
      bounds: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      enabled: !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true",
      focused: document.activeElement === el,
      secure,
      checked,
      parent,
    };
  };

  const classify = (el: Element): string | null => {
    const role = roleOf(el);
    if (role) return role;
    if (el.matches(TEXTUAL) && ownText(el)) return "statictext";
    return null;
  };

  if (args.point) {
    let el: Element | null = document.elementFromPoint(args.point.x, args.point.y);
    while (el && !el.matches(INTERACTIVE) && !classify(el)) el = el.parentElement;
    if (!el) return null;
    // prefer the nearest interactive ancestor over plain text
    let interactive: Element | null = el;
    while (interactive && !interactive.matches(INTERACTIVE)) interactive = interactive.parentElement;
    const chosen = interactive ?? el;
    const r = chosen.getBoundingClientRect();
    return describe(chosen, classify(chosen) ?? "group", r);
  }

  const out: PageAxElement[] = [];
  const all = document.body ? document.body.querySelectorAll("*") : [];
  for (const el of Array.from(all)) {
    if (out.length >= args.max) break;
    const role = classify(el);
    if (!role) continue;
    const r = visible(el);
    if (!r) continue;
    // statictext inside an interactive element is redundant
    if (role === "statictext" && el.parentElement?.closest(INTERACTIVE)) continue;
    out.push(describe(el, role, r));
  }
  return out;
}

/** Resolve after `quietMs` with no DOM mutations, or `timeoutMs`. */
export function waitQuiet(args: { quietMs: number; timeoutMs: number }): Promise<{ stable: boolean; waitedMs: number }> {
  return new Promise((resolve) => {
    const start = performance.now();
    let last = start;
    const mo = new MutationObserver(() => {
      last = performance.now();
    });
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const tick = () => {
      const now = performance.now();
      if (now - last >= args.quietMs) {
        mo.disconnect();
        resolve({ stable: true, waitedMs: Math.round(now - start) });
      } else if (now - start >= args.timeoutMs) {
        mo.disconnect();
        resolve({ stable: false, waitedMs: Math.round(now - start) });
      } else requestAnimationFrame(() => setTimeout(tick, 16));
    };
    requestAnimationFrame(() => setTimeout(tick, 16));
  });
}

/** Draw numbered marks over elements (set-of-marks). Returns nothing; call removeMarks after capture. */
export function drawMarks(marks: { id: string; x: number; y: number }[]): void {
  const layer = document.createElement("div");
  layer.setAttribute("data-jumpmaster-marks", "");
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  for (const m of marks) {
    const tag = document.createElement("div");
    tag.textContent = m.id;
    tag.style.cssText = `position:fixed;left:${m.x}px;top:${m.y}px;background:#d00;color:#fff;font:bold 11px/13px monospace;padding:0 2px;border-radius:2px`;
    layer.appendChild(tag);
  }
  document.documentElement.appendChild(layer);
}

export function removeMarks(): void {
  for (const el of Array.from(document.querySelectorAll("[data-jumpmaster-marks]"))) el.remove();
}

export function setOverlayHidden(hidden: boolean): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-jumpmaster-overlay]")))
    el.style.visibility = hidden ? "hidden" : "visible";
}

export function drawAnnotation(a: { shape: string; rect: { x: number; y: number; width: number; height: number }; text?: string; ttlMs: number }): void {
  const el = document.createElement("div");
  el.setAttribute("data-jumpmaster-overlay", "");
  const { x, y, width, height } = a.rect;
  const radius = a.shape === "circle" ? "50%" : "4px";
  el.style.cssText = `position:fixed;left:${x - 4}px;top:${y - 4}px;width:${width + 8}px;height:${height + 8}px;border:3px solid #ff6a00;border-radius:${radius};pointer-events:none;z-index:2147483646`;
  if (a.text) {
    const t = document.createElement("div");
    t.textContent = a.text;
    t.style.cssText = "position:absolute;top:-22px;left:0;background:#ff6a00;color:#fff;font:12px sans-serif;padding:2px 4px;white-space:nowrap";
    el.appendChild(t);
  }
  document.documentElement.appendChild(el);
  setTimeout(() => el.remove(), a.ttlMs);
}

export function activeIsSecure(): boolean {
  const a = document.activeElement as HTMLInputElement | null;
  return !!a && a.tagName === "INPUT" && a.type === "password";
}
