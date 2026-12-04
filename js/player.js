/* Spicefy — playback abstraction.

   Three back-ends behind one surface:
     demo    — a virtual clock over the bundled catalogue (no account, no network)
     connect — a real Spotify device driven through the Web API (works on phones)
     sdk     — this browser as a Connect device via the Web Playback SDK
               (Premium + desktop browser only; Spotify does not support the
               SDK on mobile browsers, so Spicefy falls back to `connect`.)
*/

import { api, session, ApiError } from "./api.js";
import * as demo from "./demo.js";
import { Emitter, pickImage, artistNames, isMobileBrowser } from "./util.js";
import { settings } from "./store.js";

export const player = new Emitter();

export const state = {
  mode: "demo",
  track: null,
  context: null,
  isPaused: true,
  position: 0,
  duration: 0,
  volume: 0.7,
  muted: false,
  shuffle: false,
  repeat: 0,           // 0 off, 1 context, 2 track
  hearted: false,
  device: null,
  devices: [],
  queue: [],
  history: [],
  lastSync: 0,
  error: null
};

let ticker = null;
let pollTimer = null;
let demoQueue = [];
let demoIndex = 0;
let sdkPlayer = null;
let sdkDeviceId = null;

/* --- Helpers -------------------------------------------------------------- */

const trackDuration = (t) => t?.duration_ms || t?.duration?.milliseconds || 0;

function emitState(reason = "state") {
  player.emit("statechange", { reason, state });
}

function setTrack(track, { silent = false } = {}) {
  const prevUri = state.track?.uri;
  state.track = track || null;
  state.duration = trackDuration(track);
  if (!silent && track?.uri !== prevUri) {
    player.emit("songchange", { track, state });
    refreshHeart();
  }
}

async function refreshHeart() {
  if (!state.track) { state.hearted = false; return; }
  if (state.mode === "demo" || !session.isLoggedIn) return;
  const id = state.track.id || state.track.uri?.split(":").pop();
  if (!id || state.track.type === "episode") return;
  try {
    const [saved] = await api.containsTracks(id);
    if (state.hearted !== saved) {
      state.hearted = !!saved;
      emitState("heart");
    }
  } catch { /* non-fatal */ }
}

/* --- Ticker (smooth local progress between syncs) ------------------------- */

function startTicker() {
  stopTicker();
  let last = performance.now();
  ticker = setInterval(() => {
    const now = performance.now();
    const delta = now - last;
    last = now;
    if (state.isPaused || !state.track) return;

    state.position = Math.min(state.position + delta, state.duration || Infinity);
    player.emit("onprogress", state.position);

    if (state.duration && state.position >= state.duration - 40) {
      if (state.mode === "demo") demoAdvance();
    }
  }, 250);
}

function stopTicker() {
  if (ticker) clearInterval(ticker);
  ticker = null;
}

/* --- Demo back-end -------------------------------------------------------- */

function demoLoad(list, startIndex = 0, contextLabel = "Katalog demo", contextUri = "spicefy:demo") {
  demoQueue = list.slice();
  demoIndex = Math.max(0, Math.min(startIndex, demoQueue.length - 1));
  state.context = { uri: contextUri, name: contextLabel };
  state.queue = demoQueue.slice(demoIndex + 1, demoIndex + 21);
  setTrack(demoQueue[demoIndex]);
  state.position = 0;
}

function demoAdvance(direction = 1) {
  if (!demoQueue.length) return;
  if (state.repeat === 2 && direction > 0) {
    state.position = 0;
    emitState("repeat-track");
    return;
  }
  let next = demoIndex + direction;
  if (state.shuffle && direction > 0) next = Math.floor(Math.random() * demoQueue.length);
  if (next >= demoQueue.length) {
    if (state.repeat === 1) next = 0;
    else { state.isPaused = true; next = demoQueue.length - 1; player.emit("onplaypause", state); }
  }
  if (next < 0) next = 0;
  demoIndex = next;
  state.position = 0;
  state.queue = demoQueue.slice(demoIndex + 1, demoIndex + 21);
  setTrack(demoQueue[demoIndex]);
  emitState("advance");
}

/* --- Connect back-end ----------------------------------------------------- */

function normalizeFromApi(payload) {
  if (!payload) return;
  const item = payload.item;
  state.device = payload.device || state.device;
  state.isPaused = !payload.is_playing;
  state.position = payload.progress_ms || 0;
  state.shuffle = !!payload.shuffle_state;
  state.repeat = payload.repeat_state === "track" ? 2 : payload.repeat_state === "context" ? 1 : 0;
  state.context = payload.context ? { uri: payload.context.uri, name: payload.context.type } : null;
  if (payload.device && typeof payload.device.volume_percent === "number") {
    state.volume = payload.device.volume_percent / 100;
  }
  state.lastSync = Date.now();
  if (item) setTrack(item);
}

async function pollOnce() {
  if (!session.isLoggedIn) return;
  try {
    const data = await api.playerState();
    if (!data) {
      // Nothing is playing anywhere; keep the last known track but mark paused.
      state.isPaused = true;
      state.device = null;
      emitState("idle");
      return;
    }
    normalizeFromApi(data);
    emitState("poll");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    state.error = err.message;
  }
}

function startPolling() {
  stopPolling();
  const interval = Math.max(1500, Number(settings.get("pollInterval")) || 3000);
  pollTimer = setInterval(() => {
    if (document.hidden) return;
    pollOnce();
  }, interval);
  pollOnce();
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

const activeDeviceId = () => (state.mode === "sdk" ? sdkDeviceId : state.device?.id) || undefined;

/* --- Web Playback SDK (optional, desktop + Premium) ----------------------- */

export async function initWebPlaybackSdk() {
  if (!settings.get("enableWebPlaybackSdk")) return { ok: false, reason: "dimatikan di pengaturan" };
  if (!session.isLoggedIn) return { ok: false, reason: "belum login" };
  if (isMobileBrowser()) return { ok: false, reason: "Spotify tidak mendukung Web Playback SDK di browser mobile" };
  if (session.product !== "premium") return { ok: false, reason: "butuh akun Premium" };
  if (sdkPlayer) return { ok: true, deviceId: sdkDeviceId };

  await new Promise((resolve, reject) => {
    if (window.Spotify?.Player) return resolve();
    window.onSpotifyWebPlaybackSDKReady = resolve;
    const s = document.createElement("script");
    s.src = "https://sdk.scdn.co/spotify-player.js";
    s.async = true;
    s.onerror = () => reject(new Error("Gagal memuat Web Playback SDK"));
    document.head.append(s);
    setTimeout(() => reject(new Error("Web Playback SDK timeout")), 15000);
  });

  sdkPlayer = new window.Spotify.Player({
    name: "Spicefy",
    getOAuthToken: (cb) => cb(session.accessToken),
    volume: state.volume
  });

  sdkPlayer.addListener("player_state_changed", (s) => {
    if (!s) return;
    state.isPaused = s.paused;
    state.position = s.position;
    state.shuffle = s.shuffle;
    state.repeat = s.repeat_mode;
    const t = s.track_window?.current_track;
    if (t) {
      setTrack({
        id: t.id,
        uri: t.uri,
        name: t.name,
        type: t.type || "track",
        duration_ms: t.duration_ms,
        artists: t.artists,
        album: t.album
      });
    }
    state.queue = (s.track_window?.next_tracks || []).slice(0, 20);
    state.lastSync = Date.now();
    emitState("sdk");
  });

  const ready = await new Promise((resolve) => {
    sdkPlayer.addListener("ready", ({ device_id }) => resolve(device_id));
    sdkPlayer.addListener("initialization_error", () => resolve(null));
    sdkPlayer.addListener("authentication_error", () => resolve(null));
    sdkPlayer.addListener("account_error", () => resolve(null));
    sdkPlayer.connect();
    setTimeout(() => resolve(null), 12000);
  });

  if (!ready) {
    sdkPlayer = null;
    return { ok: false, reason: "perangkat SDK gagal siap" };
  }
  sdkDeviceId = ready;
  state.mode = "sdk";
  await api.transfer(ready, !state.isPaused).catch(() => {});
  return { ok: true, deviceId: ready };
}

/* --- Public control surface ---------------------------------------------- */

export async function init() {
  state.volume = Number(settings.get("volume") ?? 0.7) || 0.7;
  if (session.isLoggedIn) {
    await setMode("connect");
  } else {
    await setMode("demo");
  }
  startTicker();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.mode !== "demo") pollOnce();
  });
  return state;
}

export async function setMode(mode) {
  state.mode = mode;
  stopPolling();
  if (mode === "demo") {
    state.devices = demo.DEVICES;
    state.device = demo.DEVICES[0];
    demoLoad(demo.TRACKS, 0, "Katalog demo Spicefy");
    state.isPaused = true;
    emitState("mode");
    return;
  }
  await refreshDevices();
  startPolling();
  emitState("mode");
}

export async function refreshDevices() {
  if (state.mode === "demo") { state.devices = demo.DEVICES; return state.devices; }
  try {
    const data = await api.devices();
    state.devices = data?.devices || [];
    const active = state.devices.find((d) => d.is_active);
    if (active) state.device = active;
    emitState("devices");
    return state.devices;
  } catch {
    state.devices = [];
    return [];
  }
}

export async function transferTo(deviceId, play = true) {
  if (state.mode === "demo") return;
  await api.transfer(deviceId, play);
  await new Promise((r) => setTimeout(r, 600));
  await refreshDevices();
  await pollOnce();
}

export async function play(uriOrPayload, context) {
  if (state.mode === "demo") {
    if (typeof uriOrPayload === "string") {
      const idx = demoQueue.findIndex((t) => t.uri === uriOrPayload);
      if (idx >= 0) { demoIndex = idx; state.position = 0; setTrack(demoQueue[idx]); }
      else {
        const t = demo.byUri(uriOrPayload);
        if (t?.type === "track") { demoLoad([t, ...demo.TRACKS], 0, context?.name || "Demo"); }
      }
    }
    state.isPaused = false;
    player.emit("onplaypause", state);
    emitState("play");
    return;
  }

  let payload = uriOrPayload;
  if (typeof uriOrPayload === "string") {
    const uri = uriOrPayload;
    payload = /:(track|episode):/.test(uri) ? { uris: [uri] } : { context_uri: uri };
    if (context?.uri && /:(track|episode):/.test(uri)) {
      payload = { context_uri: context.uri, offset: { uri } };
    }
  }
  try {
    await api.play(payload, activeDeviceId());
    state.isPaused = false;
    setTimeout(pollOnce, 500);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      throw new Error("Tidak ada perangkat Spotify yang aktif. Buka Spotify di HP/desktop lalu pilih perangkat.");
    }
    throw err;
  }
}

export function playContext(contextUri, offsetUri) {
  if (state.mode === "demo") {
    const ctx = demo.byUri(contextUri);
    let list = demo.TRACKS;
    let label = "Demo";
    if (ctx?.type === "playlist") { list = ctx.tracks.items.map((i) => i.track); label = ctx.name; }
    else if (ctx?.type === "album") { list = ctx.tracks; label = ctx.name; }
    else if (ctx?.type === "artist") {
      list = demo.TRACKS.filter((t) => t.artists.some((a) => a.uri === ctx.uri));
      label = ctx.name;
    }
    const start = offsetUri ? Math.max(0, list.findIndex((t) => t.uri === offsetUri)) : 0;
    demoLoad(list, start, label, contextUri);
    state.isPaused = false;
    player.emit("onplaypause", state);
    emitState("play");
    return Promise.resolve();
  }
  const payload = { context_uri: contextUri };
  if (offsetUri) payload.offset = { uri: offsetUri };
  return play(payload);
}

export async function pause() {
  if (state.mode === "demo") {
    state.isPaused = true;
    player.emit("onplaypause", state);
    emitState("pause");
    return;
  }
  await api.pause(activeDeviceId()).catch(() => {});
  state.isPaused = true;
  player.emit("onplaypause", state);
  emitState("pause");
}

export async function resume() {
  if (state.mode === "demo") {
    state.isPaused = false;
    player.emit("onplaypause", state);
    emitState("play");
    return;
  }
  await api.play(undefined, activeDeviceId()).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new Error("Tidak ada perangkat aktif.");
  });
  state.isPaused = false;
  player.emit("onplaypause", state);
  emitState("play");
}

export const togglePlay = () => (state.isPaused ? resume() : pause());

export async function next() {
  if (state.mode === "demo") return demoAdvance(1);
  await api.next(activeDeviceId()).catch(() => {});
  setTimeout(pollOnce, 450);
}

export async function previous() {
  if (state.mode === "demo") {
    if (state.position > 4000) { state.position = 0; return emitState("seek"); }
    return demoAdvance(-1);
  }
  await api.previous(activeDeviceId()).catch(() => {});
  setTimeout(pollOnce, 450);
}

export async function seek(ms) {
  const target = Math.max(0, Math.min(ms, state.duration || ms));
  state.position = target;
  player.emit("onprogress", target);
  if (state.mode === "demo") return emitState("seek");
  await api.seek(target, activeDeviceId()).catch(() => {});
}

export async function setVolume(v) {
  const vol = Math.max(0, Math.min(1, v));
  state.volume = vol;
  settings.set("volume", vol);
  emitState("volume");
  if (state.mode === "demo") return;
  if (sdkPlayer) { sdkPlayer.setVolume(vol).catch(() => {}); return; }
  if (state.device?.supports_volume === false) return;
  await api.setVolume(Math.round(vol * 100), activeDeviceId()).catch(() => {});
}

export async function setShuffle(on) {
  state.shuffle = !!on;
  emitState("shuffle");
  if (state.mode === "demo") return;
  await api.setShuffle(state.shuffle, activeDeviceId()).catch(() => {});
}

export const toggleShuffle = () => setShuffle(!state.shuffle);

export async function setRepeat(mode) {
  state.repeat = Number(mode) % 3;
  emitState("repeat");
  if (state.mode === "demo") return;
  const name = state.repeat === 2 ? "track" : state.repeat === 1 ? "context" : "off";
  await api.setRepeat(name, activeDeviceId()).catch(() => {});
}

export const toggleRepeat = () => setRepeat((state.repeat + 1) % 3);

export async function toggleHeart() {
  if (!state.track) return;
  const id = state.track.id || state.track.uri?.split(":").pop();
  if (state.mode === "demo" || !session.isLoggedIn) {
    state.hearted = !state.hearted;
    emitState("heart");
    return state.hearted;
  }
  try {
    if (state.hearted) await api.removeTracks(id);
    else await api.saveTracks(id);
    state.hearted = !state.hearted;
    emitState("heart");
  } catch (err) {
    throw new Error(`Gagal mengubah Lagu Disukai: ${err.message}`);
  }
  return state.hearted;
}

export async function addToQueue(uris) {
  const list = [].concat(uris).map((u) => (typeof u === "string" ? u : u?.uri)).filter(Boolean);
  if (state.mode === "demo") {
    for (const uri of list) {
      const t = demo.byUri(uri);
      if (t?.type === "track") demoQueue.splice(demoIndex + 1, 0, t);
    }
    state.queue = demoQueue.slice(demoIndex + 1, demoIndex + 21);
    emitState("queue");
    return;
  }
  for (const uri of list) await api.addToQueue(uri, activeDeviceId());
  setTimeout(refreshQueue, 400);
}

export async function refreshQueue() {
  if (state.mode === "demo") {
    state.queue = demoQueue.slice(demoIndex + 1, demoIndex + 21);
    emitState("queue");
    return state.queue;
  }
  try {
    const data = await api.queue();
    state.queue = data?.queue || [];
    emitState("queue");
    return state.queue;
  } catch { return state.queue; }
}

/** Display helpers used by the UI and by the Spicetify shim. */
export function trackView(track = state.track) {
  if (!track) return { title: "", artist: "", album: "", art: "", uri: "" };
  return {
    title: track.name || "",
    artist: artistNames(track.artists) || track.show?.name || "",
    album: track.album?.name || "",
    art: pickImage(track.album?.images || track.images || track.show?.images, 300),
    uri: track.uri || ""
  };
}

export { pollOnce as syncNow, demoLoad as loadDemoQueue };
