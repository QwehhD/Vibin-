/* Spicefy — persistence layer.
   Settings live in localStorage (small, synchronous, read on boot);
   extension/theme payloads live in IndexedDB (can be hundreds of KB each). */

import { tryJson } from "./util.js";

const LS_PREFIX = "spicefy:";
const DB_NAME = "spicefy";
const DB_VERSION = 1;
const STORES = ["extensions", "themes", "snippets", "cache"];

/* --- Settings ------------------------------------------------------------ */

const DEFAULTS = {
  clientId: "",
  market: "",
  activeTab: "home",
  colorScheme: "spotify",
  activeThemeId: "",
  githubToken: "",
  showArchived: false,
  devConsole: true,
  confirmInstall: true,
  demoMode: true,
  enableWebPlaybackSdk: true,
  pollInterval: 3000,
  extensionOrder: [],
  acceptedRisk: false,
  locale: "id"
};

export const settings = {
  get(key) {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (raw === null) return structuredClone(DEFAULTS[key]);
    const parsed = tryJson(raw, undefined);
    return parsed === undefined ? raw : parsed;
  },
  set(key, value) {
    try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); }
    catch (err) { console.warn("[spicefy] settings.set failed", err); }
    return value;
  },
  remove(key) { localStorage.removeItem(LS_PREFIX + key); },
  all() {
    const out = {};
    for (const key of Object.keys(DEFAULTS)) out[key] = this.get(key);
    return out;
  },
  reset() {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(LS_PREFIX)) localStorage.removeItem(key);
    }
  }
};

/* --- IndexedDB ----------------------------------------------------------- */

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB tidak tersedia"));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB terkunci oleh tab lain"));
  });
  return dbPromise;
}

async function tx(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    let result;
    try { result = fn(store); } catch (err) { reject(err); return; }
    t.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("transaksi dibatalkan"));
  });
}

/** A tiny keyed collection backed by one IndexedDB object store. */
function collection(name) {
  return {
    async all() {
      try { return (await tx(name, "readonly", (s) => s.getAll())) || []; }
      catch (err) { console.warn(`[spicefy] ${name}.all failed`, err); return []; }
    },
    async get(id) {
      try { return (await tx(name, "readonly", (s) => s.get(id))) || null; }
      catch { return null; }
    },
    async put(record) {
      await tx(name, "readwrite", (s) => s.put(record));
      return record;
    },
    async remove(id) {
      await tx(name, "readwrite", (s) => s.delete(id));
    },
    async clear() {
      await tx(name, "readwrite", (s) => s.clear());
    }
  };
}

export const extensionsStore = collection("extensions");
export const themesStore = collection("themes");
export const snippetsStore = collection("snippets");
const cacheStore = collection("cache");

/* --- TTL cache ----------------------------------------------------------- */

export const cache = {
  async get(key) {
    const hit = await cacheStore.get(key);
    if (!hit) return null;
    if (hit.expires && hit.expires < Date.now()) {
      cacheStore.remove(key).catch(() => {});
      return null;
    }
    return hit.value;
  },
  async set(key, value, ttlMs = 6 * 60 * 60 * 1000) {
    try { await cacheStore.put({ id: key, value, expires: Date.now() + ttlMs }); }
    catch (err) { console.warn("[spicefy] cache.set failed", err); }
    return value;
  },
  async clear() { await cacheStore.clear(); }
};

/* --- Namespaced storage for extensions ----------------------------------- */
/* Mirrors Spicetify.LocalStorage but keeps each extension in its own prefix,
   so one extension cannot clobber another's keys or the app's settings. */

export function namespacedStorage(ns) {
  const p = `spicefy:ext:${ns}:`;
  return {
    get: (k) => localStorage.getItem(p + k),
    set: (k, v) => localStorage.setItem(p + k, String(v)),
    remove: (k) => localStorage.removeItem(p + k),
    clear: () => {
      for (const k of Object.keys(localStorage)) if (k.startsWith(p)) localStorage.removeItem(k);
    },
    keys: () => Object.keys(localStorage).filter((k) => k.startsWith(p)).map((k) => k.slice(p.length))
  };
}

/* --- Export / import ------------------------------------------------------ */

export async function exportConfig() {
  const [exts, themes, snips] = await Promise.all([
    extensionsStore.all(), themesStore.all(), snippetsStore.all()
  ]);
  return {
    app: "spicefy",
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: settings.all(),
    extensions: exts,
    themes,
    snippets: snips
  };
}

export async function importConfig(payload, { merge = true } = {}) {
  if (!payload || payload.app !== "spicefy") throw new Error("Berkas konfigurasi tidak dikenali");
  if (!merge) {
    await Promise.all([extensionsStore.clear(), themesStore.clear(), snippetsStore.clear()]);
  }
  // Never restore secrets from an imported file.
  const incoming = { ...(payload.settings || {}) };
  delete incoming.githubToken;
  for (const [k, v] of Object.entries(incoming)) settings.set(k, v);
  for (const e of payload.extensions || []) await extensionsStore.put(e);
  for (const t of payload.themes || []) await themesStore.put(t);
  for (const s of payload.snippets || []) await snippetsStore.put(s);
  return {
    extensions: (payload.extensions || []).length,
    themes: (payload.themes || []).length,
    snippets: (payload.snippets || []).length
  };
}

export async function wipeEverything() {
  await Promise.all([extensionsStore.clear(), themesStore.clear(), snippetsStore.clear(), cacheStore.clear()]);
  settings.reset();
}

export { DEFAULTS };
