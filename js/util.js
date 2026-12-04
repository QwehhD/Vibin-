/* Spicefy — small helpers shared across modules. */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Create an element with props and children in one call. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value") node.value = v;
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function msToTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function relTime(iso) {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "";
  const units = [
    [31536000000, "tahun"], [2592000000, "bulan"], [604800000, "minggu"],
    [86400000, "hari"], [3600000, "jam"], [60000, "menit"]
  ];
  for (const [ms, label] of units) {
    if (diff >= ms) return `${Math.floor(diff / ms)} ${label} lalu`;
  }
  return "baru saja";
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function debounce(fn, wait = 250) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function throttle(fn, wait = 200) {
  let last = 0, timer = null, pending = null;
  return (...args) => {
    pending = args;
    const now = Date.now();
    if (now - last >= wait) {
      last = now;
      fn(...pending);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        fn(...pending);
      }, wait - (now - last));
    }
  };
}

/** Run `tasks` (array of thunks returning promises) with a concurrency cap. */
export async function pool(tasks, limit = 8) {
  const results = new Array(tasks.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const i = cursor++;
      try { results[i] = await tasks[i](); }
      catch (err) { results[i] = null; }
    }
  });
  await Promise.all(workers);
  return results;
}

/** Minimal event emitter. */
export class Emitter {
  constructor() { this._map = new Map(); }
  on(name, fn) {
    if (!this._map.has(name)) this._map.set(name, new Set());
    this._map.get(name).add(fn);
    return () => this.off(name, fn);
  }
  off(name, fn) { this._map.get(name)?.delete(fn); }
  emit(name, payload) {
    for (const fn of this._map.get(name) ? [...this._map.get(name)] : []) {
      try { fn(payload); } catch (err) { console.error(`[spicefy] listener for "${name}" threw`, err); }
    }
    for (const fn of this._map.get("*") ? [...this._map.get("*")] : []) {
      try { fn(name, payload); } catch { /* ignore */ }
    }
  }
}

/* --- Colour helpers ------------------------------------------------------ */

export function hexToRgb(hex) {
  let h = String(hex || "").trim().replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export const rgbStr = (rgb) => (rgb ? rgb.join(", ") : "0, 0, 0");

export function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

export function luminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrastRatio(a, b) {
  const l1 = luminance(a), l2 = luminance(b);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** Push a colour toward readable contrast against `bg`. */
export function ensureContrast(rgb, bg, target = 3.2) {
  let out = [...rgb];
  let tries = 0;
  const lighten = luminance(bg) < 0.4;
  while (contrastRatio(out, bg) < target && tries++ < 40) {
    out = out.map((c) => (lighten ? Math.min(255, c + 7) : Math.max(0, c - 7)));
  }
  return out;
}

/* --- Misc ---------------------------------------------------------------- */

export function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function base62FromUri(uri) {
  const parts = String(uri || "").split(":");
  return parts[parts.length - 1] || "";
}

export function pickImage(images, minSize = 0) {
  if (!Array.isArray(images) || !images.length) return "";
  const sorted = [...images].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= minSize) || sorted[sorted.length - 1]).url || "";
}

export const artistNames = (artists) => (artists || []).map((a) => a.name).filter(Boolean).join(", ");

/** Safe JSON parse with fallback. */
export function tryJson(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

export const isMobileBrowser = () =>
  /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Mac/i.test(navigator.platform));

export function haptic(ms = 8) {
  try { navigator.vibrate?.(ms); } catch { /* ignore */ }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = el("textarea", { value: text, style: { position: "fixed", opacity: "0" } });
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  }
}
