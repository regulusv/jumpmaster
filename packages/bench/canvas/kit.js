// AnyDive practice canvas helpers. Each page keeps its observable state in window.__state;
// judges read it after a run. Models never see this object.
window.__state = window.__state || {};
window.__events = [];
function log(type, data) { window.__events.push({ type, data, t: Date.now() }); }
function params() { return Object.fromEntries(new URLSearchParams(location.search)); }
function $(sel, root) { return (root || document).querySelector(sel); }
function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
function toast(text) {
  const t = el("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}
// Accessible custom select (native <select> popups do not render in headless screenshots).
function makeSelect(id, label, options, value, onChange) {
  const wrap = el("div", { class: "select" });
  const lab = el("label", { id: id + "-label" }, label);
  const btn = el("button", { id, type: "button", "aria-haspopup": "listbox", "aria-labelledby": id + "-label " + id }, value || "Choose…");
  const list = el("ul", { role: "listbox", class: "hidden", "aria-label": label });
  for (const o of options) {
    list.append(el("li", { role: "option", "aria-selected": String(o === value), onclick: () => {
      btn.textContent = o; list.classList.add("hidden");
      for (const li of $$("li", list)) li.setAttribute("aria-selected", String(li.textContent === o));
      onChange(o);
    } }, o));
  }
  btn.addEventListener("click", () => list.classList.toggle("hidden"));
  btn.addEventListener("keydown", (e) => {
    if (e.key.length === 1) {
      const hit = options.find((o) => o.toLowerCase().startsWith(e.key.toLowerCase()));
      if (hit) { btn.textContent = hit; onChange(hit); }
    }
  });
  wrap.append(btn, list);
  return [lab, wrap];
}
