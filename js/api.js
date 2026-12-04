/* Spicefy — Spotify Web API client with PKCE auth.

   Uses the official Web API only. You supply your own Client ID from
   developer.spotify.com; the token never leaves the device. */

import { settings } from "./store.js";
import { Emitter, tryJson } from "./util.js";

export const SCOPES = [
  "user-read-private",
  "user-read-email",
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "streaming",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-public",
  "playlist-modify-private",
  "user-library-read",
  "user-library-modify",
  "user-top-read",
  "user-read-recently-played",
  "user-follow-read",
  "user-follow-modify"
];

const AUTH_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";

const TOKEN_KEY = "spicefy:token";
const VERIFIER_KEY = "spicefy:pkce_verifier";
const STATE_KEY = "spicefy:pkce_state";

export const auth = new Emitter();

/* --- PKCE helpers --------------------------------------------------------- */

function randomString(len = 64) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

async function sha256Base64Url(input) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The exact value that must be whitelisted in the Spotify developer dashboard. */
export function redirectUri() {
  return location.origin + location.pathname.replace(/index\.html$/, "");
}

/* --- Token state ---------------------------------------------------------- */

function readToken() {
  return tryJson(localStorage.getItem(TOKEN_KEY), null);
}

function writeToken(token) {
  if (!token) {
    localStorage.removeItem(TOKEN_KEY);
  } else {
    localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  }
  auth.emit("change", token);
}

export const session = {
  get token() { return readToken(); },
  get accessToken() { return readToken()?.access_token || ""; },
  get isLoggedIn() { return Boolean(readToken()?.access_token); },
  get expiresAt() { return readToken()?.expires_at || 0; },
  user: null,
  product: null
};

/* --- Login / logout ------------------------------------------------------- */

export async function beginLogin() {
  const clientId = settings.get("clientId");
  if (!clientId) throw new Error("Client ID Spotify belum diisi. Buka Pengaturan → Akun Spotify.");

  const verifier = randomString(96);
  const challenge = await sha256Base64Url(verifier);
  const state = randomString(16);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  // sessionStorage is cleared by some in-app browsers on redirect; keep a fallback.
  localStorage.setItem(VERIFIER_KEY, verifier);
  localStorage.setItem(STATE_KEY, state);

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri(),
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    scope: SCOPES.join(" "),
    // "true" wajib: dengan "false" Spotify melewati layar login bila browser sudah
    // punya sesi, sehingga akun yang kebetulan masuk langsung dipakai tanpa bisa
    // dipilih \u2014 tidak ada cara mengganti akun, dan tidak ada kolom email.
    show_dialog: "true"
  });
  location.assign(`${AUTH_URL}?${params}`);
}

/** Handle the ?code=... redirect. Returns true when a login completed. */
export async function completeLoginFromUrl() {
  const url = new URL(location.href);
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  const returnedState = url.searchParams.get("state");
  if (!code && !error) return false;

  const clean = () => history.replaceState(null, "", redirectUri() + location.hash);

  if (error) {
    clean();
    throw new Error(`Login ditolak: ${error}`);
  }

  const expectedState = sessionStorage.getItem(STATE_KEY) || localStorage.getItem(STATE_KEY);
  const verifier = sessionStorage.getItem(VERIFIER_KEY) || localStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY); localStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY); localStorage.removeItem(VERIFIER_KEY);

  if (!verifier) { clean(); throw new Error("Sesi login kedaluwarsa, coba lagi."); }
  if (expectedState && returnedState && expectedState !== returnedState) {
    clean();
    throw new Error("State OAuth tidak cocok — login dibatalkan.");
  }

  const body = new URLSearchParams({
    client_id: settings.get("clientId"),
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(),
    code_verifier: verifier
  });

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await res.json().catch(() => ({}));
  clean();
  if (!res.ok) throw new Error(data.error_description || data.error || `Gagal menukar token (${res.status})`);

  writeToken({ ...data, expires_at: Date.now() + (data.expires_in || 3600) * 1000 });
  return true;
}

let refreshInFlight = null;

async function refreshToken() {
  const current = readToken();
  if (!current?.refresh_token) throw new Error("Tidak ada refresh token — silakan login ulang.");
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const body = new URLSearchParams({
      client_id: settings.get("clientId"),
      grant_type: "refresh_token",
      refresh_token: current.refresh_token
    });
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      writeToken(null);
      throw new Error(data.error_description || "Sesi berakhir, silakan login ulang.");
    }
    const next = {
      ...current,
      ...data,
      refresh_token: data.refresh_token || current.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000
    };
    writeToken(next);
    return next;
  })().finally(() => { refreshInFlight = null; });

  return refreshInFlight;
}

export function logout() {
  writeToken(null);
  session.user = null;
  session.product = null;
}

async function validToken() {
  const token = readToken();
  if (!token) return null;
  if (token.expires_at - Date.now() < 60_000) {
    try { return (await refreshToken()).access_token; }
    catch { return null; }
  }
  return token.access_token;
}

/* --- Request core --------------------------------------------------------- */

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/**
 * Call the Spotify Web API.
 * `path` may be a bare path ("/me"), a full v1 path, or an absolute URL.
 */
export async function request(path, { method = "GET", body, query, raw = false, retry = true } = {}) {
  const token = await validToken();
  if (!token) throw new ApiError("Belum login ke Spotify", 401);

  let url = /^https?:/.test(path) ? path : API_BASE + (path.startsWith("/") ? path : `/${path}`);
  if (query && Object.keys(query).length) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      qs.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    const sep = url.includes("?") ? "&" : "?";
    if ([...qs].length) url += sep + qs;
  }

  const headers = { Authorization: `Bearer ${token}` };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }

  const res = await fetch(url, { method, headers, body: payload });

  if (res.status === 401 && retry) {
    try { await refreshToken(); } catch { logout(); }
    return request(path, { method, body, query, raw, retry: false });
  }

  if (res.status === 429) {
    const wait = Math.min(Number(res.headers.get("Retry-After") || 2), 20);
    if (retry) {
      await new Promise((r) => setTimeout(r, (wait + 0.3) * 1000));
      return request(path, { method, body, query, raw, retry: false });
    }
    throw new ApiError(`Rate limit Spotify, tunggu ${wait}s`, 429);
  }

  if (res.status === 204 || res.headers.get("Content-Length") === "0") return null;

  const text = await res.text();
  const data = text ? tryJson(text, text) : null;

  if (!res.ok) {
    // res.statusText selalu "" di HTTP/2 (yang dipakai api.spotify.com), jadi tanpa
    // fallback terakhir ini ApiError bisa lahir tanpa pesan dan tampil sebagai "ApiError".
    const msg = data?.error?.message || data?.error_description
      || (typeof data?.error === "string" ? data.error : "")
      || res.statusText || `Spotify menolak permintaan (HTTP ${res.status})`;
    throw new ApiError(String(msg), res.status, data);
  }
  return raw ? { data, res } : data;
}

const get = (path, query) => request(path, { query });
const put = (path, body, query) => request(path, { method: "PUT", body, query });
const post = (path, body, query) => request(path, { method: "POST", body, query });
const del = (path, body, query) => request(path, { method: "DELETE", body, query });

/* --- Typed helpers -------------------------------------------------------- */

export const api = {
  request, get, put, post, del,

  async me() {
    const user = await get("/me");
    session.user = user;
    session.product = user?.product || null;
    return user;
  },

  // Playback
  playerState: () => get("/me/player", { additional_types: "track,episode" }),
  currentlyPlaying: () => get("/me/player/currently-playing", { additional_types: "track,episode" }),
  devices: () => get("/me/player/devices"),
  transfer: (deviceId, play = true) => put("/me/player", { device_ids: [deviceId], play }),
  play: (payload, deviceId) => put("/me/player/play", payload || {}, deviceId ? { device_id: deviceId } : null),
  pause: (deviceId) => put("/me/player/pause", undefined, deviceId ? { device_id: deviceId } : null),
  next: (deviceId) => post("/me/player/next", undefined, deviceId ? { device_id: deviceId } : null),
  previous: (deviceId) => post("/me/player/previous", undefined, deviceId ? { device_id: deviceId } : null),
  seek: (ms, deviceId) => put("/me/player/seek", undefined, { position_ms: Math.round(ms), device_id: deviceId }),
  setVolume: (percent, deviceId) => put("/me/player/volume", undefined, { volume_percent: Math.round(percent), device_id: deviceId }),
  setShuffle: (state, deviceId) => put("/me/player/shuffle", undefined, { state: String(!!state), device_id: deviceId }),
  setRepeat: (state, deviceId) => put("/me/player/repeat", undefined, { state, device_id: deviceId }),
  queue: () => get("/me/player/queue"),
  addToQueue: (uri, deviceId) => post("/me/player/queue", undefined, { uri, device_id: deviceId }),

  // Library
  savedTracks: (limit = 50, offset = 0) => get("/me/tracks", { limit, offset }),
  savedAlbums: (limit = 50, offset = 0) => get("/me/albums", { limit, offset }),
  playlists: (limit = 50, offset = 0) => get("/me/playlists", { limit, offset }),
  followedArtists: (limit = 50) => get("/me/following", { type: "artist", limit }),
  topItems: (type = "tracks", limit = 20, range = "medium_term") =>
    get(`/me/top/${type}`, { limit, time_range: range }),
  recentlyPlayed: (limit = 50) => get("/me/player/recently-played", { limit }),

  containsTracks: (ids) => get("/me/tracks/contains", { ids: [].concat(ids).join(",") }),
  saveTracks: (ids) => put("/me/tracks", { ids: [].concat(ids) }),
  removeTracks: (ids) => del("/me/tracks", { ids: [].concat(ids) }),

  // Catalogue
  search: (q, types = "track,artist,album,playlist", limit = 20) =>
    get("/search", { q, type: types, limit, market: settings.get("market") || undefined }),
  track: (id) => get(`/tracks/${id}`),
  tracks: (ids) => get("/tracks", { ids: [].concat(ids).join(",") }),
  album: (id) => get(`/albums/${id}`),
  albumTracks: (id, limit = 50) => get(`/albums/${id}/tracks`, { limit }),
  artist: (id) => get(`/artists/${id}`),
  artistTopTracks: (id) => get(`/artists/${id}/top-tracks`, { market: settings.get("market") || "from_token" }),
  artistAlbums: (id, limit = 20) => get(`/artists/${id}/albums`, { limit, include_groups: "album,single" }),
  playlist: (id) => get(`/playlists/${id}`),
  playlistTracks: (id, limit = 100, offset = 0) => get(`/playlists/${id}/tracks`, { limit, offset }),

  /* Spotify restricted these endpoints for apps created after Nov 2024; they
     answer 403 for most new Client IDs. Callers surface that plainly instead
     of pretending the data exists. */
  audioFeatures: (id) => get(`/audio-features/${id}`),
  audioAnalysis: (id) => get(`/audio-analysis/${id}`)
};

export const isRestrictedEndpointError = (err) =>
  err instanceof ApiError && err.status === 403;
