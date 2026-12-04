/* Spicefy — the Spicetify compatibility runtime.

   This builds a global `Spicetify` object with the same shape real Spicetify
   exposes inside the Spotify desktop client, so unmodified extensions from the
   Spicetify Marketplace can be loaded here.

   Honest scope: the desktop client is a web app, so Spicetify can reach deep
   internals (Cosmos `sp://`/`hm://` endpoints, Spotify's own React component
   library, GraphQL definitions). Those internals do not exist outside it.
   Every entry point below is tagged ok / partial / missing and recorded in the
   compatibility log, so you can see exactly which call an extension tripped on
   instead of watching it fail silently. */

import * as P from "./player.js";
import { api, session, ApiError } from "./api.js";
import * as demo from "./demo.js";
import { SVGIcons, iconSvg } from "./icons.js";
import { settings, namespacedStorage } from "./store.js";
import { Emitter, uid, msToTime, hexToRgb, rgbToHex, base62FromUri, pickImage, artistNames } from "./util.js";

/* =========================================================================
   Compatibility log + UI registries
   ========================================================================= */

export const bus = new Emitter();
export const compatLog = [];
const compatSeen = new Map();

/** Record that an extension touched a Spicetify API. */
export function track(apiName, level = "ok", detail = "") {
  const key = `${apiName}|${level}`;
  const prev = compatSeen.get(key);
  if (prev) { prev.count++; prev.at = Date.now(); return; }
  const entry = { api: apiName, level, detail, count: 1, at: Date.now(), by: currentExtension };
  compatSeen.set(key, entry);
  compatLog.push(entry);
  if (compatLog.length > 400) compatLog.shift();
  bus.emit("compat", entry);
}

export function clearCompatLog() {
  compatLog.length = 0;
  compatSeen.clear();
  bus.emit("compat", null);
}

/** Set while an extension's code is executing, so logs can be attributed. */
let currentExtension = "app";
export const setCurrentExtension = (name) => { currentExtension = name || "app"; };
export const getCurrentExtension = () => currentExtension;

function unsupported(apiName, hint) {
  track(apiName, "missing", hint);
  const err = new Error(
    `${apiName} tidak tersedia di Spicefy. ${hint || "API ini khusus internal Spotify desktop."}`
  );
  err.spicefyUnsupported = true;
  return err;
}

export const registries = {
  topbar: [],      // Spicetify.Topbar.Button
  playbar: [],     // Spicetify.Playbar.Button / Widget
  menu: [],        // Spicetify.Menu.Item / SubMenu
  contextMenu: [], // Spicetify.ContextMenu.Item / SubMenu
  routes: new Map()
};

const touch = (what) => bus.emit("registry", what);

/* =========================================================================
   URI
   ========================================================================= */

const URI_TYPES = {
  EMPTY: "empty", ALBUM: "album", ARTIST: "artist", TRACK: "track", EPISODE: "episode",
  SHOW: "show", PLAYLIST: "playlist", PLAYLIST_V2: "playlist-v2", FOLDER: "folder",
  USER: "user", COLLECTION: "collection", LOCAL: "local", SEARCH: "search",
  STATION: "station", APPLICATION: "application", CONCERT: "concert", PROFILE: "profile",
  RADIO: "radio", ARTIST_TOPLIST: "artist-toplist", AD: "ad", SPECIAL: "special",
  INTERRUPTION: "interruption", LOCAL_TRACK: "local-track", LOCAL_ALBUM: "local-album",
  LOCAL_ARTIST: "local-artist", TEMP_PLAYLIST: "temp-playlist", STARRED: "starred",
  IMAGE: "image", PROFILE_PLAYLIST: "profile-playlist"
};

class SpiceURI {
  constructor(type, id, extra = {}) {
    this.type = type;
    this.id = id;
    Object.assign(this, extra);
  }
  toString() { return this.toURI(); }
  toURI() {
    if (this.type === URI_TYPES.PLAYLIST_V2) return `spotify:playlist:${this.id}`;
    if (this.type === URI_TYPES.COLLECTION) return `spotify:user:${this.username || ""}:collection`;
    if (this.type === URI_TYPES.LOCAL) return `spotify:local:${this.id}`;
    return `spotify:${this.type}:${this.id}`;
  }
  toURL() {
    const t = this.type === URI_TYPES.PLAYLIST_V2 ? "playlist" : this.type;
    return `https://open.spotify.com/${t}/${this.id}`;
  }
  getBase62Id() { return this.id; }
}

function uriFromString(raw) {
  const str = String(raw || "");
  if (str.startsWith("https://open.spotify.com/")) {
    const [, type, id] = str.replace("https://open.spotify.com/", "").split(/[/?]/);
    return new SpiceURI(type || URI_TYPES.EMPTY, id || "");
  }
  const parts = str.split(":");
  if (parts[0] !== "spotify") return new SpiceURI(URI_TYPES.EMPTY, "");
  if (parts.length >= 4 && parts[1] === "user" && parts[3] === "collection") {
    return new SpiceURI(URI_TYPES.COLLECTION, "collection", { username: parts[2] });
  }
  if (parts[1] === "local") return new SpiceURI(URI_TYPES.LOCAL, parts.slice(2).join(":"));
  return new SpiceURI(parts[1] || URI_TYPES.EMPTY, parts[parts.length - 1] || "");
}

const URI = {
  Type: URI_TYPES,
  from(value) {
    track("Spicetify.URI.from", "ok");
    if (!value) return null;
    if (value instanceof SpiceURI) return value;
    if (typeof value === "object" && value.uri) return uriFromString(value.uri);
    return uriFromString(value);
  },
  fromString(value) { track("Spicetify.URI.fromString", "ok"); return uriFromString(value); },
  isTrack: (u) => uriFromString(u?.uri || u).type === URI_TYPES.TRACK,
  isAlbum: (u) => uriFromString(u?.uri || u).type === URI_TYPES.ALBUM,
  isArtist: (u) => uriFromString(u?.uri || u).type === URI_TYPES.ARTIST,
  isEpisode: (u) => uriFromString(u?.uri || u).type === URI_TYPES.EPISODE,
  isShow: (u) => uriFromString(u?.uri || u).type === URI_TYPES.SHOW,
  isUser: (u) => uriFromString(u?.uri || u).type === URI_TYPES.USER,
  isLocalTrack: (u) => uriFromString(u?.uri || u).type === URI_TYPES.LOCAL,
  isCollection: (u) => uriFromString(u?.uri || u).type === URI_TYPES.COLLECTION,
  isFolder: (u) => uriFromString(u?.uri || u).type === URI_TYPES.FOLDER,
  isPlaylistV1OrV2: (u) => {
    const t = uriFromString(u?.uri || u).type;
    return t === URI_TYPES.PLAYLIST || t === URI_TYPES.PLAYLIST_V2;
  },
  isPlaylistV2: (u) => uriFromString(u?.uri || u).type === URI_TYPES.PLAYLIST_V2,
  idToHex: (id) => String(id),
  hexToId: (hex) => String(hex)
};
URI.isPlaylist = URI.isPlaylistV1OrV2;

/* =========================================================================
   Player
   ========================================================================= */

const playerListeners = new Map(); // event name -> Set(fn)

function dispatchToListeners(name, detail) {
  const set = playerListeners.get(name);
  if (!set) return;
  const event = { type: name, data: detail, detail };
  for (const fn of [...set]) {
    try { fn(event); }
    catch (err) { bus.emit("exterror", { extension: fn.__spicefyExt || "?", error: err, where: `Player:${name}` }); }
  }
}

P.player.on("songchange", () => dispatchToListeners("songchange", buildPlayerData()));
P.player.on("onplaypause", () => dispatchToListeners("onplaypause", buildPlayerData()));
P.player.on("onprogress", (pos) => dispatchToListeners("onprogress", pos));
P.player.on("statechange", () => {
  dispatchToListeners("appchange", buildPlayerData());
  bus.emit("playerstate", P.state);
});

/** Build the `Spicetify.Player.data` object, in both the modern and the
    legacy (`.track.metadata`) shapes that extensions read. */
function buildPlayerData() {
  const t = P.state.track;
  if (!t) return null;
  const view = P.trackView(t);
  const item = {
    uri: t.uri,
    uid: t.id || base62FromUri(t.uri),
    name: t.name,
    type: t.type || "track",
    mediaType: "audio",
    duration: { milliseconds: P.state.duration },
    album: t.album
      ? { uri: t.album.uri, name: t.album.name, images: t.album.images || [] }
      : { uri: "", name: "", images: [] },
    artists: (t.artists || []).map((a) => ({ uri: a.uri, name: a.name })),
    isLocal: String(t.uri || "").includes(":local:"),
    isExplicit: !!t.explicit,
    provider: "context",
    // Legacy metadata bag that many older extensions still read directly.
    metadata: {
      title: t.name || "",
      artist_name: artistNames(t.artists),
      album_title: t.album?.name || "",
      album_uri: t.album?.uri || "",
      artist_uri: t.artists?.[0]?.uri || "",
      image_url: view.art,
      image_small_url: view.art,
      image_large_url: view.art,
      image_xlarge_url: view.art,
      duration: String(P.state.duration),
      entity_uri: t.uri,
      "collection.in_collection": String(P.state.hearted),
      "collection.can_add": "true",
      is_explicit: String(!!t.explicit)
    }
  };
  return {
    item,
    track: item,
    context: P.state.context
      ? { uri: P.state.context.uri, url: "", metadata: { context_description: P.state.context.name || "" } }
      : { uri: "", url: "", metadata: {} },
    index: { itemIndex: 0, pageIndex: 0, pageURI: null },
    isPaused: P.state.isPaused,
    isBuffering: false,
    duration: P.state.duration,
    position: P.state.position,
    positionAsOfTimestamp: P.state.position,
    timestamp: Date.now(),
    playbackSpeed: 1,
    playbackQuality: { bitrateLevel: "normal", strategy: "best_matching" },
    context_uri: P.state.context?.uri || "",
    hasContext: Boolean(P.state.context),
    isPlaying: !P.state.isPaused,
    shuffle: P.state.shuffle,
    repeat: P.state.repeat,
    speed: 1,
    restrictions: {}
  };
}

const Player = {
  get data() { track("Spicetify.Player.data", "ok"); return buildPlayerData(); },
  set data(_) { /* read-only mirror */ },
  get origin() {
    track("Spicetify.Player.origin", "partial", "objek internal desktop tidak ada; dipetakan ke state Spicefy");
    return { _state: buildPlayerData(), _events: playerApiEvents, _queue: P.state.queue, state: P.state };
  },
  get origin2() { track("Spicetify.Player.origin2", "partial"); return Player.origin; },
  eventListeners: {},

  addEventListener(name, fn) {
    track(`Spicetify.Player.addEventListener("${name}")`,
      ["songchange", "onplaypause", "onprogress", "appchange"].includes(name) ? "ok" : "partial",
      ["songchange", "onplaypause", "onprogress", "appchange"].includes(name) ? "" : "event ini tidak pernah terpicu di Spicefy");
    if (typeof fn !== "function") return;
    fn.__spicefyExt = currentExtension;
    if (!playerListeners.has(name)) playerListeners.set(name, new Set());
    playerListeners.get(name).add(fn);
    Player.eventListeners[name] = [...playerListeners.get(name)];
  },
  removeEventListener(name, fn) {
    playerListeners.get(name)?.delete(fn);
    Player.eventListeners[name] = [...(playerListeners.get(name) || [])];
  },
  dispatchEvent(event) {
    const name = event?.type || event?.name;
    if (name) dispatchToListeners(name, event?.data ?? event?.detail);
  },

  play(uri, context, options) { track("Spicetify.Player.play", "ok"); return P.play(uri, context, options); },
  playUri(uri, context, options) { track("Spicetify.Player.playUri", "ok"); return P.play(uri, context, options); },
  pause() { track("Spicetify.Player.pause", "ok"); return P.pause(); },
  resume() { track("Spicetify.Player.resume", "ok"); return P.resume(); },
  togglePlay() { track("Spicetify.Player.togglePlay", "ok"); return P.togglePlay(); },
  next() { track("Spicetify.Player.next", "ok"); return P.next(); },
  back() { track("Spicetify.Player.back", "ok"); return P.previous(); },
  skipForward(ms = 15000) { track("Spicetify.Player.skipForward", "ok"); return P.seek(P.state.position + ms); },
  skipBack(ms = 15000) { track("Spicetify.Player.skipBack", "ok"); return P.seek(P.state.position - ms); },
  seek(value) {
    track("Spicetify.Player.seek", "ok");
    const ms = value > 0 && value <= 1 && !Number.isInteger(value) ? value * P.state.duration : value;
    return P.seek(ms);
  },
  getProgress() { return P.state.position; },
  getProgressPercent() { return P.state.duration ? P.state.position / P.state.duration : 0; },
  getDuration() { return P.state.duration; },
  isPlaying() { return !P.state.isPaused; },

  getVolume() { return P.state.volume; },
  setVolume(v) { track("Spicetify.Player.setVolume", "ok"); return P.setVolume(v); },
  increaseVolume() { return P.setVolume(Math.min(1, P.state.volume + 0.1)); },
  decreaseVolume() { return P.setVolume(Math.max(0, P.state.volume - 0.1)); },
  getMute() { return P.state.volume === 0; },
  setMute(on) { track("Spicetify.Player.setMute", "partial", "disimulasikan dengan volume 0"); return P.setVolume(on ? 0 : 0.7); },
  toggleMute() { return P.setVolume(P.state.volume === 0 ? 0.7 : 0); },

  getShuffle() { return P.state.shuffle; },
  setShuffle(on) { track("Spicetify.Player.setShuffle", "ok"); return P.setShuffle(on); },
  toggleShuffle() { track("Spicetify.Player.toggleShuffle", "ok"); return P.toggleShuffle(); },
  getRepeat() { return P.state.repeat; },
  setRepeat(mode) { track("Spicetify.Player.setRepeat", "ok"); return P.setRepeat(mode); },
  toggleRepeat() { track("Spicetify.Player.toggleRepeat", "ok"); return P.toggleRepeat(); },

  getHeart() { return P.state.hearted; },
  toggleHeart() { track("Spicetify.Player.toggleHeart", "ok"); return P.toggleHeart(); },
  setHeart(on) {
    track("Spicetify.Player.setHeart", "ok");
    return P.state.hearted === !!on ? Promise.resolve() : P.toggleHeart();
  },
  formatTime: (ms) => msToTime(ms),

  getMousePosition: () => ({ x: 0, y: 0 })
};

/* =========================================================================
   Platform
   ========================================================================= */

const historyListeners = new Set();
const historyState = {
  location: { pathname: "/", search: "", hash: "", state: null, key: uid("k") },
  entries: [],
  index: 0,
  action: "POP"
};

function navigate(to, replace = false) {
  const path = typeof to === "string" ? to : to?.pathname || "/";
  const next = {
    pathname: path.split("?")[0],
    search: path.includes("?") ? "?" + path.split("?")[1] : "",
    hash: "",
    state: (typeof to === "object" && to?.state) || null,
    key: uid("k")
  };
  if (replace) historyState.entries[historyState.index] = next;
  else { historyState.entries = historyState.entries.slice(0, historyState.index + 1).concat(next); historyState.index++; }
  historyState.location = next;
  historyState.action = replace ? "REPLACE" : "PUSH";
  for (const fn of [...historyListeners]) {
    try { fn({ location: next, action: historyState.action }); } catch { /* ignore */ }
  }
  bus.emit("navigate", next);
}

const History = {
  get location() { return historyState.location; },
  get entries() { return historyState.entries; },
  get index() { return historyState.index; },
  get action() { return historyState.action; },
  push(to) { track("Spicetify.Platform.History.push", "partial", "rute diteruskan ke router Spicefy"); navigate(to, false); },
  replace(to) { track("Spicetify.Platform.History.replace", "partial"); navigate(to, true); },
  goBack() { track("Spicetify.Platform.History.goBack", "partial"); bus.emit("goback"); },
  goForward() { track("Spicetify.Platform.History.goForward", "missing"); },
  go(n) { if (n < 0) bus.emit("goback"); },
  listen(fn) {
    track("Spicetify.Platform.History.listen", "ok");
    historyListeners.add(fn);
    return () => historyListeners.delete(fn);
  },
  block: () => () => {},
  createHref: (to) => (typeof to === "string" ? to : to?.pathname || "/")
};

const apiEvents = () => {
  const listeners = new Map();
  return {
    addListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeListener(name, fn) { listeners.get(name)?.delete(fn); },
    emit(name, payload) {
      for (const fn of [...(listeners.get(name) || [])]) { try { fn(payload); } catch { /* ignore */ } }
    },
    _listeners: listeners
  };
};

const playerApiEvents = apiEvents();
const libraryApiEvents = apiEvents();
P.player.on("statechange", () => playerApiEvents.emit("update", { data: buildPlayerData() }));
P.player.on("songchange", () => playerApiEvents.emit("queue_update", { data: P.state.queue }));

const PlayerAPI = {
  get _state() { track("Spicetify.Platform.PlayerAPI._state", "ok"); return buildPlayerData(); },
  _events: playerApiEvents,
  _contextPlayer: {
    command(cmd) {
      track(`Spicetify.Platform.PlayerAPI._contextPlayer.command(${cmd?.endpoint})`, "partial");
      switch (cmd?.endpoint) {
        case "play": return P.play(cmd.uri || cmd.context?.uri);
        case "pause": return P.pause();
        case "resume": return P.resume();
        case "skip_next": return P.next();
        case "skip_prev": return P.previous();
        case "seek_to": return P.seek(cmd.value ?? 0);
        case "add_to_queue": return P.addToQueue(cmd.uri);
        default: throw unsupported(`PlayerAPI command "${cmd?.endpoint}"`);
      }
    }
  },
  get _queue() {
    track("Spicetify.Platform.PlayerAPI._queue", "partial", "antrean dari Web API, tanpa metadata internal");
    return { nextTracks: P.state.queue, prevTracks: P.state.history, queued: [], current: P.state.track };
  },
  updateContext() {
    track("Spicetify.Platform.PlayerAPI.updateContext", "missing", "konteks hanya bisa diganti dengan memutar ulang");
    return Promise.resolve();
  },
  getState() { return buildPlayerData(); },
  play(ctx, origins, options) {
    track("Spicetify.Platform.PlayerAPI.play", "ok");
    const uri = ctx?.uri || ctx?.context?.uri || ctx;
    const offset = options?.skipTo?.uri || ctx?.skipTo?.uri;
    return offset ? P.playContext(uri, offset) : P.play(uri);
  },
  pause() { track("Spicetify.Platform.PlayerAPI.pause", "ok"); return P.pause(); },
  resume() { track("Spicetify.Platform.PlayerAPI.resume", "ok"); return P.resume(); },
  seekTo(ms) { track("Spicetify.Platform.PlayerAPI.seekTo", "ok"); return P.seek(ms); },
  skipToNext() { return P.next(); },
  skipToPrevious() { return P.previous(); },
  setShuffle(on) { return P.setShuffle(on); },
  setRepeat(mode) { return P.setRepeat(mode); },
  setSpeed() { throw unsupported("PlayerAPI.setSpeed", "Web API tidak mengekspos kecepatan putar."); },
  addToQueue(items) { track("Spicetify.Platform.PlayerAPI.addToQueue", "ok"); return P.addToQueue(items); },
  clearQueue() { track("Spicetify.Platform.PlayerAPI.clearQueue", "missing", "Web API tidak punya endpoint kosongkan antrean."); return Promise.resolve(); },
  getQueue() { track("Spicetify.Platform.PlayerAPI.getQueue", "ok"); return P.refreshQueue(); }
};

const LibraryAPI = {
  _events: libraryApiEvents,
  async contains(...uris) {
    track("Spicetify.Platform.LibraryAPI.contains", "ok");
    const list = uris.flat().filter(Boolean);
    if (P.state.mode === "demo" || !session.isLoggedIn) return list.map(() => false);
    const ids = list.map((u) => base62FromUri(u));
    try { return await api.containsTracks(ids); }
    catch { return list.map(() => false); }
  },
  async add({ uris } = {}) {
    track("Spicetify.Platform.LibraryAPI.add", "ok");
    const ids = [].concat(uris || []).map(base62FromUri);
    if (!ids.length) return;
    if (P.state.mode === "demo" || !session.isLoggedIn) { libraryApiEvents.emit("update", { uris }); return; }
    await api.saveTracks(ids);
    libraryApiEvents.emit("update", { uris });
  },
  async remove({ uris } = {}) {
    track("Spicetify.Platform.LibraryAPI.remove", "ok");
    const ids = [].concat(uris || []).map(base62FromUri);
    if (!ids.length) return;
    if (P.state.mode === "demo" || !session.isLoggedIn) { libraryApiEvents.emit("update", { uris }); return; }
    await api.removeTracks(ids);
    libraryApiEvents.emit("update", { uris });
  },
  async getTracks({ limit = 50, offset = 0 } = {}) {
    track("Spicetify.Platform.LibraryAPI.getTracks", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) {
      return { items: demo.TRACKS.slice(offset, offset + limit), totalLength: demo.TRACKS.length, unfilteredTotalLength: demo.TRACKS.length };
    }
    const data = await api.savedTracks(limit, offset);
    return { items: (data.items || []).map((i) => i.track), totalLength: data.total, unfilteredTotalLength: data.total };
  },
  async getAlbums() {
    track("Spicetify.Platform.LibraryAPI.getAlbums", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) return { items: demo.ALBUMS, totalLength: demo.ALBUMS.length };
    const data = await api.savedAlbums(50, 0);
    return { items: (data.items || []).map((i) => i.album), totalLength: data.total };
  },
  async getArtists() {
    track("Spicetify.Platform.LibraryAPI.getArtists", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) return { items: demo.ARTISTS, totalLength: demo.ARTISTS.length };
    const data = await api.followedArtists(50);
    return { items: data.artists?.items || [], totalLength: data.artists?.total || 0 };
  }
};

const PlaylistAPI = {
  async getPlaylist(uri) {
    track("Spicetify.Platform.PlaylistAPI.getPlaylist", "ok");
    const id = base62FromUri(uri);
    if (P.state.mode === "demo" || !session.isLoggedIn) {
      const pl = demo.PLAYLISTS.find((p) => p.uri === uri || p.id === id);
      return pl ? { metadata: pl, contents: { items: pl.tracks.items.map((i) => i.track), totalLength: pl.tracks.total } } : null;
    }
    const pl = await api.playlist(id);
    return { metadata: pl, contents: { items: (pl.tracks?.items || []).map((i) => i.track), totalLength: pl.tracks?.total || 0 } };
  },
  async getMetadata(uri) {
    track("Spicetify.Platform.PlaylistAPI.getMetadata", "ok");
    const playlist = await PlaylistAPI.getPlaylist(uri);
    return playlist?.metadata || null;
  },
  async getContents(uri) {
    track("Spicetify.Platform.PlaylistAPI.getContents", "ok");
    const playlist = await PlaylistAPI.getPlaylist(uri);
    return playlist?.contents || { items: [], totalLength: 0 };
  },
  async add(uri, items) {
    track("Spicetify.Platform.PlaylistAPI.add", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) throw unsupported("PlaylistAPI.add", "Mode demo bersifat read-only.");
    return api.post(`/playlists/${base62FromUri(uri)}/tracks`, { uris: [].concat(items) });
  },
  async remove(uri, items) {
    track("Spicetify.Platform.PlaylistAPI.remove", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) throw unsupported("PlaylistAPI.remove", "Mode demo bersifat read-only.");
    return api.del(`/playlists/${base62FromUri(uri)}/tracks`, { tracks: [].concat(items).map((u) => ({ uri: u })) });
  },
  async createPlaylist(name, folder) {
    track("Spicetify.Platform.PlaylistAPI.createPlaylist", "partial", "folder diabaikan: Web API tidak mendukungnya");
    if (!session.isLoggedIn) throw unsupported("PlaylistAPI.createPlaylist", "Butuh login Spotify.");
    const me = session.user || (await api.me());
    const pl = await api.post(`/users/${me.id}/playlists`, { name, public: false });
    return pl.uri;
  },
  setAttributes() { throw unsupported("PlaylistAPI.setAttributes"); }
};

const RootlistAPI = {
  async getContents() {
    track("Spicetify.Platform.RootlistAPI.getContents", "ok");
    if (P.state.mode === "demo" || !session.isLoggedIn) {
      return { items: demo.PLAYLISTS, totalLength: demo.PLAYLISTS.length };
    }
    const data = await api.playlists(50, 0);
    return { items: data.items || [], totalLength: data.total || 0 };
  },
  add: (...a) => PlaylistAPI.add(...a),
  createPlaylist: (...a) => PlaylistAPI.createPlaylist(...a),
  createFolder() { throw unsupported("RootlistAPI.createFolder", "Web API tidak mengenal folder playlist."); },
  remove() { throw unsupported("RootlistAPI.remove", "Web API tidak bisa menghapus dari rootlist."); }
};

const Platform = {
  History,
  PlayerAPI,
  LibraryAPI,
  PlaylistAPI,
  RootlistAPI,
  UserAPI: {
    async getUser() {
      track("Spicetify.Platform.UserAPI.getUser", "ok");
      if (!session.isLoggedIn) return demo.USER;
      return session.user || api.me();
    }
  },
  ClipboardAPI: {
    copy(text) { track("Spicetify.Platform.ClipboardAPI.copy", "ok"); return navigator.clipboard?.writeText(String(text)); },
    paste() { track("Spicetify.Platform.ClipboardAPI.paste", "partial", "butuh izin clipboard browser"); return navigator.clipboard?.readText?.() ?? Promise.resolve(""); }
  },
  LocalStorageAPI: {
    get items() { return {}; },
    namespace: "spicefy",
    getItem: (k) => { track("Spicetify.Platform.LocalStorageAPI.getItem", "ok"); return JSON.parse(localStorage.getItem(`spicefy:ext:${currentExtension}:${k}`) || "null"); },
    setItem: (k, v) => { track("Spicetify.Platform.LocalStorageAPI.setItem", "ok"); localStorage.setItem(`spicefy:ext:${currentExtension}:${k}`, JSON.stringify(v)); },
    clearItem: (k) => localStorage.removeItem(`spicefy:ext:${currentExtension}:${k}`)
  },
  PlaybackAPI: {
    get _volume() { track("Spicetify.Platform.PlaybackAPI._volume", "ok"); return P.state.volume; },
    get _events() { return playerApiEvents; },
    setVolume: (v) => P.setVolume(v),
    getVolume: () => Promise.resolve(P.state.volume)
  },
  LocalFilesAPI: {
    getTracks() {
      track("Spicetify.Platform.LocalFilesAPI.getTracks", "partial", "tidak ada berkas lokal di web; selalu kosong");
      return Promise.resolve([]);
    },
    getFolders: () => Promise.resolve([])
  },
  version: "spicefy-1.0.0",
  PlatformData: {
    app_platform: "web",
    client_capabilities: {},
    event_sender_context_information: { client_version: "spicefy-1.0.0" },
    os_name: navigator.platform || "web",
    os_version: "",
    client_version_quadruple: "1.0.0.0"
  },
  Session: {
    get accessToken() { track("Spicetify.Platform.Session.accessToken", "ok"); return session.accessToken; },
    get locale() { return settings.get("locale") || "id"; },
    get market() { return settings.get("market") || session.user?.country || ""; },
    get isLoggedIn() { return session.isLoggedIn; },
    get valid() { return session.isLoggedIn; }
  },
  Translations: {},
  get UpdateAPI() { throw unsupported("Platform.UpdateAPI"); },
  get ConnectAPI() {
    track("Spicetify.Platform.ConnectAPI", "partial", "hanya daftar & pindah perangkat");
    return {
      getDevices: () => P.refreshDevices(),
      transfer: (device) => P.transferTo(device?.id || device),
      get state() { return { devices: P.state.devices, activeDevice: P.state.device }; }
    };
  }
};

/* =========================================================================
   CosmosAsync — desktop-internal transport
   ========================================================================= */

/* Cosmos is the desktop client's internal HTTP bridge. `https://api.spotify.com`
   calls are forwarded to the real Web API. Known `sp://` / `hm://` endpoints are
   emulated where the Web API can answer them; anything else fails loudly with
   the endpoint named, which is far more useful than a silent hang. */

async function cosmos(method, url, body) {
  const name = `Spicetify.CosmosAsync.${method.toLowerCase()}`;
  const target = String(url || "");

  if (/^https?:\/\/api\.spotify\.com/.test(target)) {
    track(`${name} (Web API)`, "ok");
    return api.request(target, { method, body });
  }

  if (target.startsWith("sp://core-collection/unstable/@/list/tracks/all")) {
    track(`${name} (sp://core-collection tracks)`, "partial", "dipetakan ke /me/tracks");
    const data = await LibraryAPI.getTracks({ limit: 100 });
    return { items: data.items.map((t) => ({ ...t, link: t.uri })), unfilteredLength: data.totalLength };
  }
  if (target.startsWith("sp://core-collection/unstable/@/list/albums/all")) {
    track(`${name} (sp://core-collection albums)`, "partial", "dipetakan ke /me/albums");
    const data = await LibraryAPI.getAlbums();
    return { items: data.items, unfilteredLength: data.totalLength };
  }
  if (target.startsWith("sp://core-collection/unstable/@/list/artists/all")) {
    track(`${name} (sp://core-collection artists)`, "partial", "dipetakan ke /me/following");
    const data = await LibraryAPI.getArtists();
    return { items: data.items, unfilteredLength: data.totalLength };
  }
  if (target.startsWith("sp://player/v2/main")) {
    track(`${name} (sp://player)`, "partial");
    return buildPlayerData();
  }
  if (target.startsWith("sp://desktop") || target.startsWith("sp://messages") || target.startsWith("sp://ads")) {
    throw unsupported(`${name} → ${target}`, "Endpoint khusus klien desktop.");
  }
  if (/^(hm|wg|sp):\/\//.test(target)) {
    throw unsupported(`${name} → ${target}`, "Transport internal Spotify desktop tidak ada di web.");
  }

  // Plain https to a third party: let it through so extensions calling public
  // APIs (lyrics providers, last.fm, ...) still work.
  track(`${name} (fetch eksternal)`, "partial", new URL(target, location.href).host);
  const res = await fetch(target, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}

const CosmosAsync = {
  get: (url, body) => cosmos("GET", url, body),
  post: (url, body) => cosmos("POST", url, body),
  put: (url, body) => cosmos("PUT", url, body),
  del: (url, body) => cosmos("DELETE", url, body),
  patch: (url, body) => cosmos("PATCH", url, body),
  head: (url) => cosmos("HEAD", url),
  sub: () => { throw unsupported("CosmosAsync.sub", "Subscription stream khusus desktop."); },
  resolver: { get: (url) => cosmos("GET", url) }
};

/* =========================================================================
   Notifications, menus, buttons, modal
   ========================================================================= */

function showNotification(message, isError = false, ms = 3000) {
  track("Spicetify.showNotification", "ok");
  bus.emit("toast", { message: String(message ?? ""), isError, ms });
}

const Snackbar = {
  enqueueSnackbar(message, opts = {}) {
    track("Spicetify.Snackbar.enqueueSnackbar", "partial", "dirender sebagai toast Spicefy");
    bus.emit("toast", { message: String(message ?? ""), isError: opts.variant === "error", ms: opts.autoHideDuration || 3000 });
    return uid("snack");
  },
  enqueueCustomSnackbar(_, opts = {}) {
    track("Spicetify.Snackbar.enqueueCustomSnackbar", "partial", "konten React kustom dirender sebagai teks biasa");
    bus.emit("toast", { message: opts?.message || "Notifikasi ekstensi", isError: false, ms: 3000 });
    return uid("snack");
  },
  closeSnackbar() {},
  useSnackbar: () => Snackbar
};

class MenuItem {
  constructor(name, isEnabled = false, onClick = () => {}, icon = "") {
    this.name = name;
    this.isEnabled = isEnabled;
    this.onClick = onClick;
    this.icon = icon;
    this.id = uid("menu");
    this.owner = currentExtension;
  }
  setName(name) { this.name = name; touch("menu"); }
  setState(state) { this.isEnabled = !!state; touch("menu"); }
  setIcon(icon) { this.icon = icon; touch("menu"); }
  register() {
    track("Spicetify.Menu.Item.register", "ok");
    if (!registries.menu.includes(this)) registries.menu.push(this);
    touch("menu");
  }
  deregister() {
    const i = registries.menu.indexOf(this);
    if (i >= 0) registries.menu.splice(i, 1);
    touch("menu");
  }
}

class MenuSubMenu extends MenuItem {
  constructor(name, items = []) {
    super(name, false, () => {}, "");
    this.items = items;
    this.isSubMenu = true;
  }
  addItem(item) { this.items.push(item); touch("menu"); }
  removeItem(item) { this.items = this.items.filter((i) => i !== item); touch("menu"); }
}

class ContextItem {
  constructor(name, onClick = () => {}, shouldAdd = () => true, icon = "", disabled = false) {
    this.name = name;
    this.onClick = onClick;
    this.shouldAdd = shouldAdd;
    this.icon = icon;
    this.disabled = disabled;
    this.id = uid("ctx");
    this.owner = currentExtension;
  }
  set isEnabled(v) { this.disabled = !v; }
  get isEnabled() { return !this.disabled; }
  register() {
    track("Spicetify.ContextMenu.Item.register", "ok");
    if (!registries.contextMenu.includes(this)) registries.contextMenu.push(this);
    touch("contextMenu");
  }
  deregister() {
    const i = registries.contextMenu.indexOf(this);
    if (i >= 0) registries.contextMenu.splice(i, 1);
    touch("contextMenu");
  }
}

class ContextSubMenu extends ContextItem {
  constructor(name, items = [], shouldAdd = () => true, icon = "", disabled = false) {
    super(name, () => {}, shouldAdd, icon, disabled);
    this.items = items;
    this.isSubMenu = true;
  }
  addItem(item) { this.items.push(item); touch("contextMenu"); }
  removeItem(item) { this.items = this.items.filter((i) => i !== item); touch("contextMenu"); }
}
ContextItem.iconList = Object.keys(SVGIcons);

function makeButton(registryName) {
  return class SpiceButton {
    constructor(label, icon, onClick = () => {}, disabled = false, isRight = false) {
      this.label = label;
      this._icon = icon;
      this.onClick = onClick;
      this.disabled = disabled;
      this.isRight = isRight;
      this.id = uid("btn");
      this.owner = currentExtension;
      this.active = false;
      this.element = document.createElement("button");
      this.element.className = "iconbtn iconbtn--sm";
      this.element.title = label || "";
      this.element.setAttribute("aria-label", label || "");
      this.element.innerHTML = iconSvg(icon, 18) || iconSvg("sparkle", 18);
      this.element.addEventListener("click", (e) => {
        try { this.onClick(this, e); }
        catch (err) { bus.emit("exterror", { extension: this.owner, error: err, where: `${registryName} button` }); }
      });
      this.register();
    }
    get icon() { return this._icon; }
    set icon(value) {
      this._icon = value;
      this.element.innerHTML = iconSvg(value, 18) || String(value || "");
    }
    set tippy(_) { /* tooltips are native titles here */ }
    get tippy() { return { setContent: (c) => { this.element.title = String(c); } }; }
    setActive(on) { this.active = !!on; this.element.classList.toggle("is-active", !!on); }
    register() {
      track(`Spicetify.${registryName}.Button`, "ok");
      if (!registries[registryName.toLowerCase()].includes(this)) registries[registryName.toLowerCase()].push(this);
      touch(registryName.toLowerCase());
    }
    deregister() {
      const arr = registries[registryName.toLowerCase()];
      const i = arr.indexOf(this);
      if (i >= 0) arr.splice(i, 1);
      this.element.remove();
      touch(registryName.toLowerCase());
    }
  };
}

const TopbarButton = makeButton("Topbar");
const PlaybarButton = makeButton("Playbar");

const PopupModal = {
  display({ title, content, isLarge = false } = {}) {
    track("Spicetify.PopupModal.display", "ok");
    bus.emit("modal", { title: title || "", content, isLarge, owner: currentExtension });
  },
  hide() { track("Spicetify.PopupModal.hide", "ok"); bus.emit("modal", null); }
};

/* =========================================================================
   Keyboard
   ========================================================================= */

const shortcuts = [];

const Keyboard = {
  KEYS: {
    BACKSPACE: "BACKSPACE", TAB: "TAB", ENTER: "ENTER", SHIFT: "SHIFT", CTRL: "CTRL", ALT: "ALT",
    ESCAPE: "ESCAPE", SPACE: "SPACE", PAGE_UP: "PAGE_UP", PAGE_DOWN: "PAGE_DOWN", END: "END",
    HOME: "HOME", ARROW_LEFT: "ARROW_LEFT", ARROW_UP: "ARROW_UP", ARROW_RIGHT: "ARROW_RIGHT",
    ARROW_DOWN: "ARROW_DOWN", DELETE: "DELETE",
    A: "A", B: "B", C: "C", D: "D", E: "E", F: "F", G: "G", H: "H", I: "I", J: "J", K: "K",
    L: "L", M: "M", N: "N", O: "O", P: "P", Q: "Q", R: "R", S: "S", T: "T", U: "U", V: "V",
    W: "W", X: "X", Y: "Y", Z: "Z"
  },
  ValidKey: {},
  registerShortcut(descriptor, onKeyDown) {
    track("Spicetify.Keyboard.registerShortcut", "partial", "hanya aktif dengan keyboard fisik");
    const entry = { descriptor, onKeyDown, owner: currentExtension };
    shortcuts.push(entry);
    return entry;
  },
  _deregisterShortcut(descriptor) {
    const i = shortcuts.findIndex((s) => JSON.stringify(s.descriptor) === JSON.stringify(descriptor));
    if (i >= 0) shortcuts.splice(i, 1);
  },
  changeShortcut(descriptor, newKey) {
    const entry = shortcuts.find((s) => JSON.stringify(s.descriptor) === JSON.stringify(descriptor));
    if (entry) entry.descriptor = typeof entry.descriptor === "string" ? newKey : { ...entry.descriptor, key: newKey };
  }
};
Keyboard.ValidKey = Keyboard.KEYS;

window.addEventListener("keydown", (e) => {
  if (!shortcuts.length) return;
  const target = e.target;
  if (target instanceof HTMLElement && /input|textarea|select/i.test(target.tagName)) return;
  for (const { descriptor, onKeyDown, owner } of shortcuts) {
    const d = typeof descriptor === "string" ? { key: descriptor } : descriptor || {};
    const key = String(d.key || "").toUpperCase();
    const pressed = e.key.length === 1 ? e.key.toUpperCase() : e.key.toUpperCase().replace("ARROW", "ARROW_");
    if (key && key !== pressed && key !== e.code.toUpperCase()) continue;
    if (d.ctrl && !e.ctrlKey) continue;
    if (d.shift && !e.shiftKey) continue;
    if (d.alt && !e.altKey) continue;
    try { onKeyDown(e); } catch (err) { bus.emit("exterror", { extension: owner, error: err, where: "shortcut" }); }
  }
});

/* =========================================================================
   Colour extraction
   ========================================================================= */

const colorCache = new Map();

async function colorExtractor(uri) {
  track("Spicetify.colorExtractor", "partial", "dihitung dari sampul di canvas, bukan layanan warna Spotify");
  const key = String(uri || "");
  if (colorCache.has(key)) return colorCache.get(key);

  let src = "";
  const current = P.state.track;
  if (current && (current.uri === key || current.album?.uri === key)) src = P.trackView(current).art;
  if (!src) {
    const found = demo.byUri(key);
    src = pickImage(found?.images || found?.album?.images, 300);
  }
  if (!src && session.isLoggedIn && /:(track|album):/.test(key)) {
    try {
      const t = /:track:/.test(key) ? await api.track(base62FromUri(key)) : await api.album(base62FromUri(key));
      src = pickImage(t.album?.images || t.images, 300);
    } catch { /* ignore */ }
  }
  const palette = src ? await paletteFromImage(src) : fallbackPalette(key);
  colorCache.set(key, palette);
  return palette;
}

export async function paletteFromImage(src) {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    const loaded = await new Promise((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = src;
      setTimeout(() => resolve(false), 5000);
    });
    if (!loaded) return fallbackPalette(src);

    const size = 36;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);

    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (max + min) / 2;
      const k = `${r >> 4}|${g >> 4}|${b >> 4}`;
      const prev = buckets.get(k) || { r: 0, g: 0, b: 0, n: 0, sat: 0, lum: 0 };
      prev.r += r; prev.g += g; prev.b += b; prev.n++; prev.sat += sat; prev.lum += lum;
      buckets.set(k, prev);
    }
    if (!buckets.size) return fallbackPalette(src);

    const list = [...buckets.values()].map((b) => ({
      rgb: [b.r / b.n, b.g / b.n, b.b / b.n],
      n: b.n,
      sat: b.sat / b.n,
      lum: b.lum / b.n
    }));
    const byCount = [...list].sort((a, b) => b.n - a.n);
    const vibrant = [...list].sort((a, b) => b.sat * Math.sqrt(b.n) - a.sat * Math.sqrt(a.n))[0];
    const light = [...list].sort((a, b) => (b.lum * b.sat) - (a.lum * a.sat))[0];
    const desat = [...list].sort((a, b) => a.sat - b.sat)[0];

    return {
      DESATURATED: rgbToHex(desat.rgb),
      LIGHT_VIBRANT: rgbToHex(light.rgb),
      PROMINENT: rgbToHex(byCount[0].rgb),
      VIBRANT: rgbToHex(vibrant.rgb),
      VIBRANT_NON_ALARMING: rgbToHex(vibrant.rgb.map((c) => c * 0.82 + 30))
    };
  } catch {
    return fallbackPalette(src);
  }
}

function fallbackPalette(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const hsl = (s, l) => {
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + hue / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return rgbToHex([f(0), f(8), f(4)]);
  };
  return {
    DESATURATED: hsl(0.12, 0.3),
    LIGHT_VIBRANT: hsl(0.7, 0.68),
    PROMINENT: hsl(0.45, 0.42),
    VIBRANT: hsl(0.72, 0.48),
    VIBRANT_NON_ALARMING: hsl(0.5, 0.56)
  };
}

/* =========================================================================
   Audio data
   ========================================================================= */

async function getAudioData(uri) {
  track("Spicetify.getAudioData", "partial", "butuh endpoint audio-features/analysis yang dibatasi Spotify sejak Nov 2024");
  const target = uri || P.state.track?.uri;
  if (!target) throw new Error("Tidak ada lagu yang diputar.");
  if (!session.isLoggedIn) throw unsupported("getAudioData", "Butuh login Spotify.");
  const id = base62FromUri(target);
  try {
    return await api.audioAnalysis(id);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      throw unsupported("getAudioData", "Spotify menutup endpoint audio-analysis untuk aplikasi baru (kebijakan Nov 2024).");
    }
    throw err;
  }
}

/* =========================================================================
   React (loaded on demand from a CDN)
   ========================================================================= */

let reactPromise = null;

export function ensureReact() {
  if (reactPromise) return reactPromise;
  reactPromise = (async () => {
    const load = (src) => new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.crossOrigin = "anonymous";
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Gagal memuat ${src}`));
      document.head.append(s);
    });
    const loadFirst = async (urls) => {
      let lastError;
      for (const url of urls) {
        try { return await load(url); }
        catch (err) { lastError = err; }
      }
      throw lastError || new Error("semua CDN gagal");
    };
    if (!window.React) {
      await loadFirst([
        "https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js",
        "https://unpkg.com/react@18.3.1/umd/react.production.min.js",
        "https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js"
      ]);
    }
    if (!window.ReactDOM) {
      await loadFirst([
        "https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js",
        "https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js",
        "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js"
      ]);
    }
    if (window.React) {
      Spicetify.React = window.React;
      Spicetify.ReactDOM = window.ReactDOM;
      Spicetify.ReactComponent = buildReactComponents(window.React);
      Spicetify.ReactHook = {
        DragHandler: () => ({}),
        useExtractedColor: () => ({ colorLight: "#1ed760", colorDark: "#1ed760" })
      };
      track("Spicetify.React", "partial", "React 18 asli, tapi komponen internal Spotify hanya pengganti sederhana");
    }
    return window.React || null;
  })().catch((err) => {
    track("Spicetify.React", "missing", err.message);
    return null;
  });
  return reactPromise;
}

/* Stand-ins for Spotify's private component library. They render plain,
   working DOM instead of pixel-matching the desktop client. */
function buildReactComponents(React) {
  const h = React.createElement;
  const passthrough = (tag, cls) => ({ children, className = "", ...rest }) =>
    h(tag, { className: `${cls} ${className}`.trim(), ...rest }, children);

  return {
    TooltipWrapper: ({ children, label }) =>
      h("span", { title: label || "", style: { display: "contents" } }, children),
    ContextMenu: ({ children, menu, trigger }) =>
      h("span", { style: { display: "contents" }, "data-trigger": trigger }, children),
    Menu: passthrough("div", "spicefy-menu"),
    MenuItem: ({ children, onClick, disabled, leadingIcon }) =>
      h("button", { className: "sheet__item", onClick, disabled }, leadingIcon || null, children),
    MenuItemSubMenu: passthrough("div", "spicefy-submenu"),
    Slider: ({ value = 0, max = 1, onDragMove, onDragEnd }) =>
      h("input", {
        type: "range", min: 0, max: 1000, value: Math.round((value / (max || 1)) * 1000),
        className: "spicefy-slider",
        onChange: (e) => {
          const v = (Number(e.target.value) / 1000) * (max || 1);
          onDragMove?.(v); onDragEnd?.(v);
        }
      }),
    TextComponent: ({ children, variant, semanticColor, ...rest }) =>
      h("span", { className: `spicefy-text ${variant || ""}`, ...rest }, children),
    IconComponent: ({ icon, iconSize = 16 }) =>
      h("span", { dangerouslySetInnerHTML: { __html: iconSvg(icon, iconSize) } }),
    ConfirmDialog: ({ titleText, descriptionText, confirmText, onConfirm, onClose }) =>
      h("div", { className: "panel" },
        h("h3", null, titleText || ""),
        h("p", null, descriptionText || ""),
        h("button", { className: "btn", onClick: onConfirm }, confirmText || "OK"),
        h("button", { className: "btn btn--ghost", onClick: onClose }, "Batal")),
    PanelSkeleton: passthrough("section", "spicefy-panel"),
    PanelContent: passthrough("div", "spicefy-panel-content"),
    PanelHeader: passthrough("header", "spicefy-panel-header"),
    Cards: { Default: passthrough("div", "card"), Track: passthrough("div", "card") },
    Toggle: ({ value, onSelected }) =>
      h("button", {
        className: `switch ${value ? "is-on" : ""}`,
        onClick: () => onSelected?.(!value),
        "aria-pressed": !!value
      }),
    Chip: passthrough("span", "chip"),
    RightClickMenu: passthrough("div", "spicefy-rcm"),
    GenericModal: passthrough("div", "modal"),
    PlaylistMenu: passthrough("div", "spicefy-playlist-menu"),
    AlbumMenu: passthrough("div", "spicefy-album-menu"),
    ArtistMenu: passthrough("div", "spicefy-artist-menu"),
    PodcastShowMenu: passthrough("div", "spicefy-show-menu"),
    TrackMenu: passthrough("div", "spicefy-track-menu"),
    ButtonPrimary: ({ children, onClick, ...rest }) => h("button", { className: "btn", onClick, ...rest }, children),
    ButtonSecondary: ({ children, onClick, ...rest }) => h("button", { className: "btn btn--ghost", onClick, ...rest }, children),
    ButtonTertiary: ({ children, onClick, ...rest }) => h("button", { className: "btn btn--sub", onClick, ...rest }, children)
  };
}

/* =========================================================================
   Queue, Events, Mousetrap
   ========================================================================= */

/** Live mirror of Spicetify.Queue. */
const Queue = {
  get track() { track("Spicetify.Queue.track", "ok"); return buildPlayerData()?.item || null; },
  get nextTracks() {
    track("Spicetify.Queue.nextTracks", "partial", "dari Web API: tanpa provider/uid internal");
    return (P.state.queue || []).map((t) => ({
      contextTrack: { uri: t.uri, uid: t.id || "", metadata: {} },
      removed: [], blocked: [], provider: "context"
    }));
  },
  get prevTracks() {
    return (P.state.history || []).map((t) => ({ contextTrack: { uri: t.uri, uid: t.id || "" }, provider: "context" }));
  },
  get queued() { return []; },
  get nextUp() { return Queue.nextTracks; }
};

/* Spicetify fires these once the desktop client's webpack bundle and platform
   are ready. Here both are ready the moment the runtime is installed, so a
   handler registered at any time runs immediately — which is what extensions
   that gate their start on these events need. */
function makeReadyEvent(name) {
  return {
    on(callback) {
      track(`Spicetify.Events.${name}.on`, "partial", "langsung dipanggil; tidak ada fase webpack di Spicefy");
      if (typeof callback === "function") {
        queueMicrotask(() => {
          try { callback(); }
          catch (err) { bus.emit("exterror", { extension: currentExtension, error: err, where: `Events.${name}` }); }
        });
      }
      return () => {};
    },
    off() {},
    fired: true
  };
}

const Events = {
  webpackLoaded: makeReadyEvent("webpackLoaded"),
  platformLoaded: makeReadyEvent("platformLoaded"),
  fastConnection: makeReadyEvent("fastConnection")
};

/** Minimal Mousetrap-compatible bridge over Spicetify.Keyboard. */
function makeMousetrap() {
  const bound = new Map();
  const normalize = (combo) => String(combo).toLowerCase().replace(/\s+/g, "");
  const handler = (event) => {
    const parts = [];
    if (event.ctrlKey) parts.push("ctrl");
    if (event.altKey) parts.push("alt");
    if (event.shiftKey) parts.push("shift");
    if (event.metaKey) parts.push("mod");
    parts.push(event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase());
    const combo = parts.join("+");
    for (const [key, fns] of bound) {
      if (key !== combo && key !== parts[parts.length - 1]) continue;
      for (const fn of fns) {
        try { fn(event, key); }
        catch (err) { bus.emit("exterror", { extension: currentExtension, error: err, where: "Mousetrap" }); }
      }
    }
  };
  window.addEventListener("keydown", handler);

  return {
    bind(combo, callback) {
      track("Spicetify.Mousetrap.bind", "partial", "pengganti sederhana; hanya kombinasi dasar, butuh keyboard fisik");
      for (const c of [].concat(combo)) {
        const key = normalize(c);
        if (!bound.has(key)) bound.set(key, new Set());
        bound.get(key).add(callback);
      }
      return this;
    },
    unbind(combo) {
      for (const c of [].concat(combo)) bound.delete(normalize(c));
      return this;
    },
    trigger() { return this; },
    reset() { bound.clear(); return this; },
    stopCallback: () => false,
    addKeycodes: () => {},
    handleKey: () => {}
  };
}

let mousetrapInstance = null;

/* =========================================================================
   Assemble the global
   ========================================================================= */

export function installSpicetifyGlobal() {
  const Spicetify = {
    /* core */
    Player,
    Platform,
    CosmosAsync,
    URI,
    Keyboard,
    Queue,
    Events,
    LocalStorage: {
      get: (k) => { track("Spicetify.LocalStorage.get", "ok"); return namespacedStorage(currentExtension).get(k); },
      set: (k, v) => { track("Spicetify.LocalStorage.set", "ok"); return namespacedStorage(currentExtension).set(k, v); },
      remove: (k) => namespacedStorage(currentExtension).remove(k),
      clear: () => namespacedStorage(currentExtension).clear()
    },

    /* UI */
    showNotification,
    Snackbar,
    Menu: { Item: MenuItem, SubMenu: MenuSubMenu },
    ContextMenu: { Item: ContextItem, SubMenu: ContextSubMenu },
    Topbar: { Button: TopbarButton },
    Playbar: { Button: PlaybarButton, Widget: PlaybarButton },
    PopupModal,
    SVGIcons,

    /* data */
    colorExtractor,
    getAudioData,
    addToQueue: (uris) => { track("Spicetify.addToQueue", "ok"); return P.addToQueue(uris); },
    removeFromQueue: () => { throw unsupported("Spicetify.removeFromQueue", "Web API tidak mengekspos penghapusan antrean."); },

    /* identity */
    Config: {
      get color_scheme() { return settings.get("colorScheme"); },
      get current_theme() { return settings.get("activeThemeId") || "Spicefy"; },
      get extensions() { return (window.__spicefyExtensionNames || []); },
      custom_apps: [],
      version: "spicefy-1.0.0",
      get local_version() { return "spicefy-1.0.0"; }
    },
    Locale: {
      get _locale() { return settings.get("locale") || "id"; },
      getLocale: () => settings.get("locale") || "id",
      get: (key) => key,
      getDictionary: () => ({}),
      formatNumber: (n) => new Intl.NumberFormat().format(n),
      formatDate: (d) => new Intl.DateTimeFormat().format(new Date(d))
    },
    AppTitle: {
      set: (title) => { track("Spicetify.AppTitle.set", "ok"); document.title = `${title} — Spicefy`; return Promise.resolve(() => {}); },
      reset: () => { document.title = "Spicefy"; return Promise.resolve(); },
      sub: () => Promise.resolve(() => {})
    },

    /* React, filled in by ensureReact() */
    React: null,
    ReactDOM: null,
    ReactComponent: {},
    ReactHook: {},

    /* explicitly-unsupported desktop internals */
    get GraphQL() {
      return {
        Request: () => { throw unsupported("Spicetify.GraphQL.Request", "GraphQL internal Spotify tidak dapat diakses dari web publik."); },
        Definitions: {},
        QueryDefinitions: {},
        MutationDefinitions: {},
        ResponseDefinitions: {},
        Context: {}
      };
    },
    get CosmosAPI() { throw unsupported("Spicetify.CosmosAPI", "API lama; gunakan CosmosAsync."); },
    get BridgeAPI() { throw unsupported("Spicetify.BridgeAPI", "Hanya ada di klien desktop."); },
    get LiveAPI() { throw unsupported("Spicetify.LiveAPI", "Hanya ada di klien desktop."); },
    get Mousetrap() {
      if (!mousetrapInstance) mousetrapInstance = makeMousetrap();
      return mousetrapInstance;
    },
    get Tippy() { track("Spicetify.Tippy", "missing", "tooltip memakai atribut title bawaan"); return null; },
    TippyProps: {},
    classnames: (...args) =>
      args.flat(Infinity).filter(Boolean).map((a) => (typeof a === "object" ? Object.keys(a).filter((k) => a[k]).join(" ") : a)).join(" "),
    getFontStyle: () => "",
    createInternalMap: () => new Map(),
    RemoteConfigResolver: null,
    expFeatureOverride: () => ({}),
    _getStyledClassName: () => "",
    _renderNavLinks: () => {},
    _cloneSidebarItem: () => [],

    /* Spicefy-only helpers, clearly namespaced so they can't be mistaken
       for part of the real Spicetify API. */
    Spicefy: {
      version: "1.0.0",
      host: "spicefy-mobile",
      get compatLog() { return compatLog.slice(); },
      get playerState() { return P.state; },
      bus,
      navigate,
      isDemo: () => P.state.mode === "demo"
    }
  };

  window.Spicetify = Spicetify;
  return Spicetify;
}

export { Player, Platform, CosmosAsync, URI, Queue, Events, navigate, buildPlayerData, showNotification };
