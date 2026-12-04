/* Spicefy — extension manager.

   Extensions are plain classic scripts, exactly as Spicetify loads them on the
   desktop. They are injected into the page with a `//# sourceURL` marker so
   stack traces and runtime errors can be attributed back to the extension that
   caused them. */

import { extensionsStore, settings } from "./store.js";
import { bus, setCurrentExtension, ensureReact, track } from "./spicetify.js";
import { uid, Emitter } from "./util.js";

export const extEvents = new Emitter();

const MARKER = "spicefy-ext";
const running = new Map();   // id -> { script, errors: [] }
export const runtimeErrors = [];

/* --- Static analysis ------------------------------------------------------ */

const SIGNALS = [
  { key: "network", label: "Akses jaringan", re: /\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|CosmosAsync\.(get|post|put|del)/, tone: "warn",
    why: "Ekstensi ini mengirim permintaan ke internet." },
  { key: "token", label: "Membaca token Spotify", re: /accessToken|Session\s*\.\s*accessToken|Authorization/, tone: "warn",
    why: "Ekstensi ini bisa membaca token akses akun Spotify kamu." },
  { key: "storage", label: "Penyimpanan lokal", re: /localStorage|LocalStorage|indexedDB/, tone: "info",
    why: "Menyimpan pengaturannya sendiri di perangkat." },
  { key: "dom", label: "Menulis HTML langsung", re: /innerHTML\s*=|insertAdjacentHTML|document\.write/, tone: "info",
    why: "Menyisipkan markup ke halaman." },
  { key: "eval", label: "Eksekusi kode dinamis", re: /\beval\s*\(|new\s+Function\s*\(/, tone: "err",
    why: "Menjalankan kode yang dibuat saat berjalan — periksa sumbernya baik-baik." }
];

const UNSUPPORTED_HINTS = [
  { re: /Spicetify\.GraphQL/, what: "Spicetify.GraphQL", note: "GraphQL internal Spotify tidak ada di web publik." },
  { re: /Spicetify\.(BridgeAPI|LiveAPI|CosmosAPI)\b/, what: "BridgeAPI / LiveAPI / CosmosAPI", note: "API lama khusus klien desktop." },
  { re: /["'`](sp|hm|wg):\/\//, what: "Endpoint sp:// hm:// wg://", note: "Transport internal desktop; hanya sebagian dipetakan ke Web API." },
  { re: /Spicetify\.Mousetrap/, what: "Spicetify.Mousetrap", note: "Tidak disertakan; pakai Spicetify.Keyboard." },
  { re: /Spicetify\.Tippy/, what: "Spicetify.Tippy", note: "Tooltip memakai atribut title bawaan." },
  { re: /Platform\.UpdateAPI|Platform\.(Enhance|Ads|Offline)/, what: "Platform API desktop", note: "Tidak tersedia di luar klien desktop." },
  { re: /getAudioData|audio-features|audio-analysis/, what: "Audio features / analysis", note: "Spotify membatasi endpoint ini untuk aplikasi baru sejak Nov 2024." },
  { re: /ReactComponent\.(Cards|PanelSkeleton|PlaylistMenu|AlbumMenu|TrackMenu)/, what: "Komponen React internal Spotify", note: "Diganti komponen sederhana; tampilannya akan berbeda." }
];

export function analyze(code = "") {
  const src = String(code);
  const permissions = SIGNALS.filter((s) => s.re.test(src)).map(({ key, label, tone, why }) => ({ key, label, tone, why }));
  const unsupported = UNSUPPORTED_HINTS.filter((u) => u.re.test(src)).map(({ what, note }) => ({ what, note }));
  const needsReact = /Spicetify\.React|Spicetify\.ReactDOM|ReactComponent/.test(src);
  const usesTopbar = /Spicetify\.Topbar/.test(src);
  const usesPlaybar = /Spicetify\.Playbar/.test(src);
  const usesMenu = /Spicetify\.Menu/.test(src);
  const usesContext = /Spicetify\.ContextMenu/.test(src);

  let verdict = "ok";
  if (unsupported.length >= 3) verdict = "poor";
  else if (unsupported.length) verdict = "partial";

  return {
    bytes: src.length,
    lines: src.split("\n").length,
    permissions,
    unsupported,
    needsReact,
    surfaces: { usesTopbar, usesPlaybar, usesMenu, usesContext },
    verdict
  };
}

/* --- Error attribution ---------------------------------------------------- */

function recordError(extId, extName, error, where = "runtime") {
  const entry = {
    id: uid("err"),
    extId,
    extension: extName,
    message: error?.message || String(error),
    stack: error?.stack || "",
    where,
    at: Date.now()
  };
  runtimeErrors.unshift(entry);
  if (runtimeErrors.length > 100) runtimeErrors.pop();
  running.get(extId)?.errors.push(entry);
  extEvents.emit("error", entry);
  return entry;
}

window.addEventListener("error", (event) => {
  const file = event.filename || "";
  if (!file.includes(MARKER)) return;
  const id = file.split("/")[2] || "";
  const rec = running.get(id);
  recordError(id, rec?.name || id, event.error || new Error(event.message), "uncaught");
});

bus.on("exterror", ({ extension, error, where }) => {
  const found = [...running.entries()].find(([, v]) => v.name === extension);
  recordError(found?.[0] || "?", extension || "?", error, where);
});

/* --- CRUD ----------------------------------------------------------------- */

export async function list() {
  const all = await extensionsStore.all();
  const order = settings.get("extensionOrder") || [];
  return all.sort((a, b) => {
    const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    if (ia === -1 && ib === -1) return (a.installedAt || 0) - (b.installedAt || 0);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

export async function install({ name, code, source = "manual", url = "", repo = "", author = "", description = "", version = "", enabled = true }) {
  if (!code || !String(code).trim()) throw new Error("Kode ekstensi kosong.");
  const id = uid("ext");
  const record = {
    id,
    name: name || `Ekstensi ${id.slice(-4)}`,
    code: String(code),
    source, url, repo, author, description, version,
    enabled,
    installedAt: Date.now(),
    updatedAt: Date.now(),
    analysis: analyze(code)
  };
  await extensionsStore.put(record);
  const order = settings.get("extensionOrder") || [];
  settings.set("extensionOrder", [...order, id]);
  extEvents.emit("change", { type: "install", record });
  if (enabled) await run(record);
  return record;
}

export async function update(id, patch) {
  const record = await extensionsStore.get(id);
  if (!record) throw new Error("Ekstensi tidak ditemukan.");
  const next = { ...record, ...patch, updatedAt: Date.now() };
  if (patch.code) next.analysis = analyze(patch.code);
  await extensionsStore.put(next);
  extEvents.emit("change", { type: "update", record: next });
  return next;
}

export async function remove(id) {
  stop(id);
  await extensionsStore.remove(id);
  settings.set("extensionOrder", (settings.get("extensionOrder") || []).filter((x) => x !== id));
  extEvents.emit("change", { type: "remove", id });
}

export async function setEnabled(id, enabled) {
  const record = await update(id, { enabled });
  if (enabled) await run(record);
  else stop(id);
  return record;
}

export async function reorder(ids) {
  settings.set("extensionOrder", ids);
  extEvents.emit("change", { type: "reorder", ids });
}

export const isRunning = (id) => running.has(id);
export const errorsFor = (id) => running.get(id)?.errors || [];

/* --- Execution ------------------------------------------------------------ */

/**
 * Inject an extension into the page.
 * Returns { ok, error }. A failed extension never stops the others.
 */
export async function run(record) {
  if (running.has(record.id)) return { ok: true, already: true };
  if (!record.enabled) return { ok: false, error: new Error("dinonaktifkan") };

  const analysis = record.analysis || analyze(record.code);
  if (analysis.needsReact) {
    try { await ensureReact(); }
    catch { /* ensureReact already logs a compat entry */ }
  }

  const slug = String(record.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "extension";
  const sourceUrl = `${MARKER}://${record.id}/${slug}.js`;
  const script = document.createElement("script");
  script.type = "text/javascript";
  script.dataset.spicefyExtension = record.id;
  script.textContent = `${record.code}\n//# sourceURL=${sourceUrl}`;

  running.set(record.id, { script, name: record.name, errors: [], startedAt: Date.now() });
  setCurrentExtension(record.name);

  let error = null;
  const onError = (event) => {
    if ((event.filename || "").includes(record.id)) {
      error = event.error || new Error(event.message);
    }
  };
  window.addEventListener("error", onError);
  try {
    document.head.append(script);
  } catch (err) {
    error = err;
  } finally {
    window.removeEventListener("error", onError);
    setCurrentExtension("app");
  }

  if (error) {
    recordError(record.id, record.name, error, "load");
    track(`Ekstensi "${record.name}" gagal dimuat`, "missing", error.message);
    extEvents.emit("change", { type: "run", id: record.id, ok: false });
    return { ok: false, error };
  }

  track(`Ekstensi "${record.name}" dimuat`, "ok");
  extEvents.emit("change", { type: "run", id: record.id, ok: true });
  return { ok: true };
}

/**
 * Remove an extension's script tag and every UI surface it registered.
 * JavaScript cannot truly unload a script, so timers and listeners an
 * extension set up may survive until reload — the UI says so.
 */
export function stop(id) {
  const rec = running.get(id);
  if (!rec) return false;
  rec.script?.remove();
  running.delete(id);

  // Pull this extension's registrations back out of the shared registries.
  import("./spicetify.js").then(({ registries }) => {
    for (const key of ["topbar", "playbar", "menu", "contextMenu"]) {
      const arr = registries[key];
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].owner === rec.name) {
          arr[i].element?.remove?.();
          arr.splice(i, 1);
        }
      }
    }
    bus.emit("registry", "all");
  });

  extEvents.emit("change", { type: "stop", id });
  return true;
}

/** Run every enabled extension, in the user's chosen order. */
export async function runAll() {
  const all = await list();
  const enabled = all.filter((e) => e.enabled);
  window.__spicefyExtensionNames = enabled.map((e) => e.name);
  const results = [];
  for (const ext of enabled) {
    results.push({ name: ext.name, ...(await run(ext)) });
  }
  extEvents.emit("ready", results);
  return results;
}

/** Hard reload — the only reliable way to fully unload extension code. */
export function reloadApp() {
  location.reload();
}
