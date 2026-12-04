/* Spicefy — user interface: router, views, overlays, and the surfaces that
   Spicetify extensions inject into (topbar, playbar, menu, context menu). */

import { $, el, msToTime, debounce, pickImage, artistNames, haptic, copyText, relTime, escapeHtml } from "./util.js";
import { icon, iconSvg } from "./icons.js";
import * as P from "./player.js";
import { api, session, beginLogin, logout, redirectUri, ApiError } from "./api.js";
import * as demo from "./demo.js";
import { settings } from "./store.js";
import { bus, registries, compatLog, clearCompatLog, navigate } from "./spicetify.js";
import * as theme from "./theme.js";
import * as extensions from "./extensions.js";
import * as market from "./marketplace.js";

export const ui = { tab: "home", subview: null, lastSearch: "" };

const view = () => $("#view");
const TABS = [
  { id: "home", label: "Beranda", icon: "home", title: "Beranda" },
  { id: "search", label: "Cari", icon: "search", title: "Cari" },
  { id: "library", label: "Koleksi", icon: "library", title: "Koleksimu" },
  { id: "market", label: "Marketplace", icon: "store", title: "Marketplace" },
  { id: "settings", label: "Pengaturan", icon: "settings", title: "Pengaturan" }
];

/* =========================================================================
   Overlays: toast, modal, sheet
   ========================================================================= */

export function toast(message, isError = false, ms = 3000) {
  const host = $("#toast-host");
  if (!host) return;
  const node = el("div", { class: `toast ${isError ? "toast--error" : ""}` },
    icon(isError ? "warning" : "check", 16), el("span", {}, message));
  host.append(node);
  setTimeout(() => {
    node.classList.add("toast--out");
    setTimeout(() => node.remove(), 240);
  }, Math.max(1200, ms));
}

export function closeModal() { $("#modal-host").replaceChildren(); }

export function modal({ title = "", body, footer = [], isLarge = false, onClose } = {}) {
  const host = $("#modal-host");
  const close = () => { host.replaceChildren(); onClose?.(); };
  const content = el("div", { class: "modal__body" });

  if (typeof body === "string") content.innerHTML = body;
  else if (body instanceof Node) content.append(body);
  else if (Array.isArray(body)) content.append(...body.filter(Boolean));

  const box = el("div", { class: "modal", style: isLarge ? { width: "min(760px, calc(100vw - 24px))" } : {} },
    el("header", { class: "modal__head" },
      el("h2", { class: "modal__title" }, title),
      el("button", { class: "iconbtn iconbtn--sm", "aria-label": "Tutup", onClick: close }, icon("x", 18))),
    content,
    footer.length ? el("footer", { class: "modal__foot" }, ...footer) : null);

  host.replaceChildren(el("div", { class: "scrim", onClick: close }), box);
  return { close, content };
}

export function sheet({ title = "", items = [] } = {}) {
  const host = $("#sheet-host");
  const close = () => host.replaceChildren();
  const list = el("div", { class: "sheet__body" },
    ...items.filter(Boolean).map((item) =>
      el("button", {
        class: `sheet__item ${item.active ? "is-active" : ""}`,
        onClick: () => { close(); haptic(); item.onClick?.(); }
      },
        item.icon ? icon(item.icon, 19) : el("span", { style: { width: "19px" } }),
        el("span", {}, el("span", {}, item.label), item.sub ? el("small", {}, item.sub) : null))));

  host.replaceChildren(
    el("div", { class: "scrim", onClick: close }),
    el("div", { class: "sheet" },
      el("div", { class: "sheet__grab" }),
      title ? el("div", { class: "sheet__title" }, title) : null,
      list));
  return { close };
}

export function confirmDialog({ title, message, confirmLabel = "Lanjut", danger = false }) {
  return new Promise((resolve) => {
    const m = modal({
      title,
      body: el("p", { style: { lineHeight: "1.6", fontSize: "14px" } }, message),
      footer: [
        el("button", { class: "btn btn--ghost", onClick: () => { resolve(false); m.close(); } }, "Batal"),
        // resolve() first: close() fires onClose, which would otherwise settle
        // the promise as `false` before this handler's own resolve ran.
        el("button", { class: `btn ${danger ? "btn--danger" : ""}`, onClick: () => { resolve(true); m.close(); } }, confirmLabel)
      ],
      onClose: () => resolve(false)
    });
  });
}

/* =========================================================================
   Shared row / card builders
   ========================================================================= */

function trackRow(track, { index, context, showArt = true, onPlay } = {}) {
  const art = pickImage(track.album?.images || track.images, 120);
  const playing = P.state.track?.uri === track.uri;

  const row = el("div", { class: `row ${playing ? "row--playing" : ""}` },
    index !== undefined && !showArt ? el("span", { class: "row__index" }, playing ? "" : String(index)) : null,
    showArt ? el("img", { class: "row__art", loading: "lazy", alt: "", src: art || demo.cover(track.name || "?", track.name) }) : null,
    el("div", { class: "row__meta" },
      el("div", { class: "row__title" }, track.name || "Tanpa judul"),
      el("div", { class: "row__sub" }, artistNames(track.artists) || track.album?.name || "")),
    el("div", { class: "row__aside" },
      playing && !P.state.isPaused ? el("span", { class: "eq" }, el("i"), el("i"), el("i")) : null,
      el("span", { style: { fontSize: "12px", fontVariantNumeric: "tabular-nums" } }, msToTime(track.duration_ms || 0)),
      el("button", {
        class: "iconbtn iconbtn--sm iconbtn--muted",
        "aria-label": "Opsi lagu",
        onClick: (e) => { e.stopPropagation(); openTrackMenu(track); }
      }, icon("more", 18))));

  row.addEventListener("click", async () => {
    haptic();
    try {
      if (onPlay) await onPlay(track);
      else if (context) await P.playContext(context, track.uri);
      else await P.play(track.uri);
    } catch (err) { toast(err.message, true, 5000); }
  });

  let pressTimer = null;
  row.addEventListener("pointerdown", () => {
    pressTimer = setTimeout(() => { haptic(14); openTrackMenu(track); }, 550);
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave", "pointermove"]) {
    row.addEventListener(ev, () => clearTimeout(pressTimer));
  }
  return row;
}

function cardTile(item, { round = false, onClick } = {}) {
  const art = pickImage(item.images, 300) || demo.cover(item.name || "?", item.name);
  const sub = item.type === "playlist"
    ? (item.description || `${item.tracks?.total ?? 0} lagu`)
    : item.type === "artist" ? "Artis"
    : artistNames(item.artists) || item.album_type || "";
  const node = el("button", { class: `card ${round ? "card--round" : ""}` },
    el("img", { class: "card__art", loading: "lazy", alt: "", src: art }),
    el("div", { class: "card__title truncate" }, item.name || ""),
    el("div", { class: "card__sub truncate" }, sub));
  node.addEventListener("click", () => { haptic(); onClick?.(item); });
  return node;
}

function section(title, content, { action } = {}) {
  return el("section", { class: "section" },
    el("div", { class: "section__head" },
      el("h2", { class: "section__title" }, title),
      action ? el("button", { class: "section__action", onClick: action.onClick }, action.label) : null),
    content);
}

function emptyState({ iconName = "info", title, message, action } = {}) {
  return el("div", { class: "empty" },
    icon(iconName, 42),
    el("h3", {}, title),
    el("p", {}, message),
    action ? el("button", { class: "btn", onClick: action.onClick }, action.label) : null);
}

/** Shown when outbound requests are blocked (sandboxed preview, offline device).
    Login and the online Marketplace both need real network access. */
/**
 * Membuka hasil Promise.allSettled. Mengembalikan nilai yang berhasil DAN daftar
 * kegagalannya, supaya permintaan yang ditolak Spotify tidak tampil sebagai rak
 * kosong — sebelumnya 403 tidak bisa dibedakan dari koleksi yang memang kosong.
 */
function settle(results, labels = []) {
  const values = [], errors = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") { values.push(r.value); return; }
    values.push(null);
    const e = r.reason || {};
    errors.push({ label: labels[i] || "Permintaan", status: e.status, message: e.message || String(e) });
  });
  return { values, errors };
}

/** Banner yang menyebutkan persis apa yang ditolak Spotify, beserta kemungkinan sebabnya. */
function apiErrorBanner(errors) {
  if (!errors || !errors.length) return null;
  const body = el("div", {},
    el("strong", {}, "Spotify menolak sebagian permintaan"),
    el("ul", { class: "banner__list" },
      ...errors.map((e) => el("li", {},
        `${e.label}: ${e.status ? "HTTP " + e.status + " \u2014 " : ""}${e.message}`))));
  if (errors.some((e) => e.status === 403)) {
    body.append(el("p", {},
      "HTTP 403 umumnya berarti app Spotify-mu masih Development Mode dan akun ini belum didaftarkan. "
      + "Buka dashboard Spotify \u2192 app-mu \u2192 Settings \u2192 User Management, tambahkan nama dan email akun Spotify ini, lalu muat ulang."));
  }
  if (errors.some((e) => e.status === 401)) {
    body.append(el("p", {}, "HTTP 401 berarti token kedaluwarsa atau scope-nya kurang \u2014 hubungkan ulang di Pengaturan."));
  }
  if (errors.some((e) => e.status === 429)) {
    body.append(el("p", {}, "HTTP 429 berarti terlalu banyak permintaan \u2014 tunggu sebentar lalu muat ulang."));
  }
  return el("div", { class: "banner banner--warn" }, icon("warning", 18), body);
}

function restrictedBanner() {
  if (market.isOnline() !== false) return null;
  return el("div", { class: "banner banner--warn" }, icon("warning", 18),
    el("div", {},
      el("strong", {}, "Lingkungan ini memblokir permintaan ke host lain"),
      "Login Spotify dan katalog Marketplace online butuh akses jaringan keluar, jadi keduanya tidak akan jalan di sini. Mode demo, runtime Spicetify, ekstensi bawaan, tema, dan pemasangan lewat tempel-kode tetap berfungsi penuh. Host sendiri aplikasinya (lihat README) untuk fungsi penuh."));
}

const loading = (label = "Memuat…") =>
  el("div", { class: "loadrow" }, el("div", { class: "spinner" }), el("span", {}, label));

/* =========================================================================
   Track context menu — where Spicetify.ContextMenu items appear
   ========================================================================= */

export function openTrackMenu(track) {
  const uris = [track.uri];
  const builtIn = [
    {
      label: P.state.track?.uri === track.uri && P.state.hearted ? "Hapus dari Lagu Disukai" : "Suka lagu ini",
      icon: "heart",
      onClick: async () => {
        try {
          if (!session.isLoggedIn) { toast("Mode demo: suka lagu tidak tersimpan ke akun."); return; }
          await api.saveTracks(track.id || track.uri.split(":").pop());
          toast("Ditambahkan ke Lagu Disukai");
        } catch (err) { toast(err.message, true); }
      }
    },
    {
      label: "Tambahkan ke antrean", icon: "queue",
      onClick: async () => {
        try { await P.addToQueue(track.uri); toast("Ditambahkan ke antrean"); }
        catch (err) { toast(err.message, true); }
      }
    },
    {
      label: "Salin tautan", icon: "link",
      onClick: async () => {
        const url = `https://open.spotify.com/track/${track.id || track.uri.split(":").pop()}`;
        toast((await copyText(url)) ? "Tautan disalin" : "Gagal menyalin", false);
      }
    },
    track.album ? {
      label: `Album: ${track.album.name}`, icon: "album",
      onClick: () => openAlbum(track.album)
    } : null,
    track.artists?.[0] ? {
      label: `Artis: ${track.artists[0].name}`, icon: "artist",
      onClick: () => openArtist(track.artists[0])
    } : null
  ].filter(Boolean);

  // Items registered by extensions via Spicetify.ContextMenu.Item
  const fromExtensions = registries.contextMenu
    .filter((item) => {
      try { return item.shouldAdd ? item.shouldAdd(uris) : true; }
      catch { return false; }
    })
    .map((item) => ({
      label: item.name,
      icon: item.icon || "puzzle",
      sub: `Ekstensi: ${item.owner}`,
      onClick: () => {
        try { item.onClick(uris, [track]); }
        catch (err) { toast(`Ekstensi "${item.owner}" gagal: ${err.message}`, true, 5000); }
      }
    }));

  sheet({ title: track.name, items: [...builtIn, ...fromExtensions] });
}

/* =========================================================================
   Extension-injected surfaces
   ========================================================================= */

function renderTopbarExtras() {
  const host = $("#topbar-extras");
  if (!host) return;
  host.replaceChildren(...registries.topbar.map((b) => b.element));
}

function renderPlaybarExtras() {
  const left = $("#playbar-left");
  const right = $("#playbar-right");
  if (!left || !right) return;
  const buttons = registries.playbar;
  left.replaceChildren(...buttons.slice(0, 1).map((b) => b.element.cloneNode(true)).map((clone, i) => {
    clone.addEventListener("click", () => buttons[i].onClick?.(buttons[i]));
    return clone;
  }));
  right.replaceChildren(...buttons.map((b) => b.element));
}

export function extensionMenuItems() {
  return registries.menu.map((item) => ({
    label: item.name + (item.isSubMenu ? " ›" : item.isEnabled ? " ✓" : ""),
    icon: item.icon || "puzzle",
    sub: `Ekstensi: ${item.owner}`,
    onClick: () => {
      if (item.isSubMenu) {
        sheet({
          title: item.name,
          items: item.items.map((sub) => ({
            label: sub.name + (sub.isEnabled ? " ✓" : ""),
            icon: sub.icon || "puzzle",
            onClick: () => { try { sub.onClick(sub); } catch (err) { toast(err.message, true); } }
          }))
        });
        return;
      }
      try { item.onClick(item); }
      catch (err) { toast(`Ekstensi "${item.owner}" gagal: ${err.message}`, true, 5000); }
    }
  }));
}

/* =========================================================================
   Player chrome
   ========================================================================= */

let seeking = false;

function paintPlayer() {
  const t = P.state.track;
  const v = P.trackView(t);
  const mini = $("#miniplayer");
  if (mini) mini.hidden = !t;

  if (t) {
    const art = v.art || demo.cover(v.title || "?", v.title);
    $("#mini-art").src = art;
    $("#mini-title").textContent = v.title;
    $("#mini-artist").textContent = v.artist;
    $("#np-art").src = art;
    $("#np-title").textContent = v.title;
    $("#np-artist").textContent = v.artist;
    $("#np-context").textContent = P.state.context?.name || (P.state.mode === "demo" ? "Katalog demo" : "Spotify");
    theme.syncAccentFromArt(art);
  }

  const playIcon = P.state.isPaused ? "play" : "pause";
  $("#mini-play").innerHTML = iconSvg(playIcon, 18);
  $("#np-play").innerHTML = iconSvg(playIcon, 30);
  $("#mini-play").setAttribute("aria-label", P.state.isPaused ? "Putar" : "Jeda");

  for (const id of ["#mini-heart", "#np-heart"]) {
    const btn = $(id);
    if (!btn) continue;
    btn.innerHTML = iconSvg(P.state.hearted ? "heart-active" : "heart", id === "#np-heart" ? 26 : 18);
    btn.classList.toggle("is-active", P.state.hearted);
  }

  $("#np-shuffle")?.classList.toggle("is-active", P.state.shuffle);
  $("#np-repeat")?.classList.toggle("is-active", P.state.repeat > 0);
  $("#np-repeat").innerHTML = iconSvg(P.state.repeat === 2 ? "repeat-once" : "repeat", 22);
  $("#np-device-name").textContent = P.state.device?.name || (P.state.mode === "demo" ? "Demo" : "Pilih perangkat");

  paintProgress();
}

function paintProgress() {
  const { position, duration } = P.state;
  const ratio = duration ? Math.min(1, position / duration) : 0;
  const bar = $("#mini-progress");
  if (bar) bar.style.width = `${ratio * 100}%`;
  const range = $("#np-range");
  if (range && !seeking) {
    range.value = String(Math.round(ratio * 1000));
    range.style.setProperty("--fill", `${ratio * 100}%`);
  }
  const pos = $("#np-pos");
  if (pos) pos.textContent = msToTime(position);
  const dur = $("#np-dur");
  if (dur) dur.textContent = msToTime(duration);
}

export function openNowPlaying(open = true) {
  const np = $("#nowplaying");
  np.classList.toggle("is-open", open);
  np.setAttribute("aria-hidden", String(!open));
  document.body.style.overflow = open ? "hidden" : "";
}

async function openDevicePicker() {
  const devices = await P.refreshDevices();
  if (P.state.mode === "demo") {
    sheet({
      title: "Perangkat",
      items: [{
        label: "Spicefy (Demo)", sub: "Pemutar simulasi — tidak ada audio nyata", icon: "phone", active: true,
        onClick: () => toast("Mode demo aktif. Login Spotify untuk mengendalikan perangkat sungguhan.")
      }]
    });
    return;
  }
  if (!devices.length) {
    sheet({
      title: "Tidak ada perangkat aktif",
      items: [{
        label: "Muat ulang daftar", icon: "refresh",
        sub: "Buka aplikasi Spotify di HP/desktop, putar sebentar, lalu coba lagi",
        onClick: () => openDevicePicker()
      }]
    });
    return;
  }
  sheet({
    title: "Putar di perangkat",
    items: devices.map((d) => ({
      label: d.name,
      sub: `${d.type}${d.is_active ? " · aktif" : ""}`,
      icon: /computer|laptop/i.test(d.type) ? "device" : /speaker|cast|tv/i.test(d.type) ? "speaker" : "device",
      active: d.is_active,
      onClick: async () => {
        try { await P.transferTo(d.id); toast(`Dipindahkan ke ${d.name}`); }
        catch (err) { toast(err.message, true); }
      }
    }))
  });
}

async function openQueue() {
  const queue = await P.refreshQueue();
  const body = el("div", { class: "rows" });
  if (!queue.length) body.append(emptyState({ iconName: "queue", title: "Antrean kosong", message: "Tambahkan lagu lewat menu lagu." }));
  else queue.slice(0, 40).forEach((t) => body.append(trackRow(t)));
  modal({ title: "Antrean berikutnya", body });
}

/* =========================================================================
   Views: Home / Search / Library
   ========================================================================= */

async function renderHome() {
  const root = el("div");
  root.append(loading("Memuat beranda…"));
  view().replaceChildren(root);

  const live = session.isLoggedIn;
  let recent = [], top = [], playlists = [];

  let apiErrors = [];

  if (live) {
    const { values, errors } = settle(
      await Promise.allSettled([api.recentlyPlayed(20), api.topItems("artists", 12), api.playlists(20)]),
      ["Riwayat putar", "Artis teratas", "Playlist"]);
    recent = values[0]?.items || [];
    top = values[1]?.items || [];
    playlists = values[2]?.items || [];
    apiErrors = errors;
  } else {
    recent = demo.RECENT;
    top = demo.ARTISTS;
    playlists = demo.PLAYLISTS;
  }

  const frag = el("div");

  const restricted = restrictedBanner();
  if (restricted) frag.append(restricted);

  const homeErrors = apiErrorBanner(apiErrors);
  if (homeErrors) frag.append(homeErrors);

  if (!live) {
    frag.append(el("div", { class: "banner" }, icon("info", 18),
      el("div", {},
        el("strong", {}, "Mode demo"),
        "Katalog contoh offline. Semua ekstensi, tema, dan Marketplace tetap berfungsi penuh. Hubungkan akun Spotify di Pengaturan untuk data asli.",
        el("div", { class: "banner__actions" },
          el("button", { class: "btn btn--sm", onClick: () => switchTab("settings") }, "Hubungkan Spotify")))));
  }

  const quick = el("div", { class: "quickgrid" });
  for (const pl of playlists.slice(0, 6)) {
    quick.append(el("button", { class: "quick", onClick: () => openPlaylist(pl) },
      el("img", { alt: "", loading: "lazy", src: pickImage(pl.images, 120) || demo.cover(pl.name, pl.name) }),
      el("span", {}, pl.name)));
  }
  if (quick.children.length) frag.append(section("Lanjutkan", quick));

  if (recent.length) {
    const shelf = el("div", { class: "shelf" });
    const seen = new Set();
    for (const entry of recent) {
      const track = entry.track || entry;
      const album = track.album;
      if (!album || seen.has(album.uri)) continue;
      seen.add(album.uri);
      shelf.append(cardTile(album, { onClick: openAlbum }));
    }
    if (shelf.children.length) frag.append(section("Baru diputar", shelf));
  }

  if (top.length) {
    const shelf = el("div", { class: "shelf" });
    for (const artist of top.slice(0, 12)) shelf.append(cardTile(artist, { round: true, onClick: openArtist }));
    frag.append(section(live ? "Artis teratasmu" : "Artis", shelf));
  }

  const installed = await extensions.list();
  const enabled = installed.filter((e) => e.enabled);
  frag.append(section("Spicetify", el("div", {},
    el("div", { class: "panel", style: { marginBottom: "8px" } },
      el("div", { class: "kv" }, el("span", {}, "Ekstensi aktif"), el("span", {}, String(enabled.length))),
      el("div", { class: "kv" }, el("span", {}, "Tema aktif"), el("span", {}, settings.get("activeThemeId") ? "kustom" : (theme.BUILTIN_SCHEMES[settings.get("colorScheme")]?.label || "Spotify"))),
      el("div", { class: "kv" }, el("span", {}, "Panggilan API tercatat"), el("span", {}, String(compatLog.length)))),
    el("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
      el("button", { class: "btn btn--sm", onClick: () => switchTab("market") }, icon("store", 16), "Buka Marketplace"),
      el("button", { class: "btn btn--sm btn--sub", onClick: () => switchTab("settings") }, icon("puzzle", 16), "Kelola ekstensi")))));

  view().replaceChildren(frag);
}

async function renderSearch() {
  const results = el("div", { id: "search-results" });
  const input = el("input", {
    class: "input", type: "search", placeholder: "Lagu, artis, album, playlist…",
    value: ui.lastSearch, "aria-label": "Cari"
  });

  const run = debounce(async (q) => {
    ui.lastSearch = q;
    if (!q.trim()) { results.replaceChildren(suggestions()); return; }
    results.replaceChildren(loading("Mencari…"));
    try {
      const data = session.isLoggedIn ? await api.search(q) : demo.search(q);
      results.replaceChildren(renderSearchResults(data));
    } catch (err) {
      results.replaceChildren(emptyState({ iconName: "warning", title: "Pencarian gagal", message: err.message }));
    }
  }, 320);

  input.addEventListener("input", (e) => run(e.target.value));

  function suggestions() {
    const frag = el("div");
    const shelf = el("div", { class: "shelf" });
    const items = session.isLoggedIn ? [] : demo.ALBUMS;
    for (const a of items.slice(0, 8)) shelf.append(cardTile(a, { onClick: openAlbum }));
    if (shelf.children.length) frag.append(section("Jelajahi katalog demo", shelf));
    else frag.append(emptyState({ iconName: "search", title: "Cari di Spotify", message: "Ketik nama lagu, artis, album, atau playlist." }));
    return frag;
  }

  view().replaceChildren(
    el("div", { class: "searchbar" }, icon("search", 18), input),
    results);

  if (ui.lastSearch) run(ui.lastSearch);
  else results.replaceChildren(suggestions());
  requestAnimationFrame(() => input.focus({ preventScroll: true }));
}

function renderSearchResults(data) {
  const frag = el("div");
  const tracks = data.tracks?.items?.filter(Boolean) || [];
  const artists = data.artists?.items?.filter(Boolean) || [];
  const albums = data.albums?.items?.filter(Boolean) || [];
  const playlists = data.playlists?.items?.filter(Boolean) || [];

  if (!tracks.length && !artists.length && !albums.length && !playlists.length) {
    return emptyState({ iconName: "search", title: "Tidak ada hasil", message: "Coba kata kunci lain." });
  }
  if (tracks.length) {
    const rows = el("div", { class: "rows" });
    tracks.slice(0, 12).forEach((t) => rows.append(trackRow(t)));
    frag.append(section("Lagu", rows));
  }
  if (artists.length) {
    const shelf = el("div", { class: "shelf" });
    artists.slice(0, 10).forEach((a) => shelf.append(cardTile(a, { round: true, onClick: openArtist })));
    frag.append(section("Artis", shelf));
  }
  if (albums.length) {
    const shelf = el("div", { class: "shelf" });
    albums.slice(0, 10).forEach((a) => shelf.append(cardTile(a, { onClick: openAlbum })));
    frag.append(section("Album", shelf));
  }
  if (playlists.length) {
    const shelf = el("div", { class: "shelf" });
    playlists.slice(0, 10).forEach((p) => shelf.append(cardTile(p, { onClick: openPlaylist })));
    frag.append(section("Playlist", shelf));
  }
  return frag;
}

async function renderLibrary() {
  view().replaceChildren(loading("Memuat koleksi…"));
  let playlists = [], albums = [], tracks = [], apiErrors = [];
  try {
    if (session.isLoggedIn) {
      const { values, errors } = settle(
        await Promise.allSettled([api.playlists(50), api.savedAlbums(30), api.savedTracks(30)]),
        ["Playlist", "Album tersimpan", "Lagu Disukai"]);
      playlists = values[0]?.items || [];
      albums = (values[1]?.items || []).map((i) => i.album).filter(Boolean);
      tracks = (values[2]?.items || []).map((i) => i.track).filter(Boolean);
      apiErrors = errors;
    } else {
      playlists = demo.PLAYLISTS;
      albums = demo.ALBUMS;
      tracks = demo.TRACKS.slice(0, 20);
    }
  } catch (err) {
    view().replaceChildren(emptyState({ iconName: "warning", title: "Gagal memuat koleksi", message: err.message }));
    return;
  }

  const frag = el("div");
  const libErrors = apiErrorBanner(apiErrors);
  if (libErrors) frag.append(libErrors);

  if (tracks.length) {
    const rows = el("div", { class: "rows" });
    tracks.slice(0, 10).forEach((t, i) => rows.append(trackRow(t, { index: i + 1 })));
    frag.append(section("Lagu Disukai", rows, {
      action: { label: `${tracks.length}+`, onClick: () => openTrackList("Lagu Disukai", tracks) }
    }));
  }
  if (playlists.length) {
    const shelf = el("div", { class: "shelf" });
    playlists.forEach((p) => shelf.append(cardTile(p, { onClick: openPlaylist })));
    frag.append(section("Playlist", shelf));
  }
  if (albums.length) {
    const shelf = el("div", { class: "shelf" });
    albums.forEach((a) => shelf.append(cardTile(a, { onClick: openAlbum })));
    frag.append(section("Album tersimpan", shelf));
  }
  if (!tracks.length && !playlists.length && !albums.length) {
    frag.append(apiErrors.length
      ? emptyState({ iconName: "warning", title: "Koleksi tidak bisa dimuat",
          message: "Spotify menolak permintaannya \u2014 lihat keterangan di atas." })
      : emptyState({ iconName: "library", title: "Koleksi kosong",
          message: "Akun ini belum punya lagu disukai, album tersimpan, atau playlist. Simpan sesuatu di Spotify lalu muat ulang." }));
  }
  view().replaceChildren(frag);
}

/* --- Detail views --------------------------------------------------------- */

function detailHeader({ title, subtitle, art, onPlay, round = false }) {
  return el("div", { style: { display: "flex", gap: "16px", alignItems: "center", margin: "8px 0 20px" } },
    el("img", {
      src: art || demo.cover(title, title),
      alt: "",
      style: { width: "116px", height: "116px", borderRadius: round ? "999px" : "10px", objectFit: "cover", boxShadow: "0 12px 30px rgba(0,0,0,.5)" }
    }),
    el("div", { style: { minWidth: "0" } },
      el("h2", { style: { fontSize: "20px", fontWeight: "800", lineHeight: "1.2" }, class: "clamp-2" }, title),
      el("p", { style: { fontSize: "13px", opacity: ".65", margin: "4px 0 12px" }, class: "clamp-2" }, subtitle || ""),
      el("button", { class: "btn btn--sm", onClick: onPlay }, icon("play", 15), "Putar")));
}

export function openTrackList(title, tracks, context) {
  const rows = el("div", { class: "rows" });
  tracks.forEach((t, i) => rows.append(trackRow(t, { index: i + 1, context })));
  ui.subview = title;
  setTopbarTitle(title, true);
  view().replaceChildren(rows);
  view().scrollTop = 0;
}

export async function openAlbum(album) {
  if (!album) return;
  ui.subview = album.name;
  setTopbarTitle(album.name, true);
  view().replaceChildren(loading());
  let full = album;
  try {
    if (session.isLoggedIn) full = await api.album(album.id || album.uri.split(":").pop());
    else full = demo.ALBUMS.find((a) => a.uri === album.uri) || album;
  } catch (err) { toast(err.message, true); }

  const tracks = full.tracks?.items || full.tracks || [];
  const rows = el("div", { class: "rows" });
  tracks.forEach((t, i) => rows.append(trackRow({ ...t, album: full }, { index: i + 1, showArt: false, context: full.uri })));

  view().replaceChildren(
    detailHeader({
      title: full.name,
      subtitle: `${artistNames(full.artists)} · ${String(full.release_date || "").slice(0, 4)} · ${tracks.length} lagu`,
      art: pickImage(full.images, 300),
      onPlay: () => P.playContext(full.uri).catch((e) => toast(e.message, true))
    }),
    rows);
  view().scrollTop = 0;
}

export async function openPlaylist(playlist) {
  if (!playlist) return;
  ui.subview = playlist.name;
  setTopbarTitle(playlist.name, true);
  view().replaceChildren(loading());
  let items = [];
  let full = playlist;
  try {
    if (session.isLoggedIn) {
      const id = playlist.id || playlist.uri.split(":").pop();
      full = await api.playlist(id);
      items = (full.tracks?.items || []).map((i) => i.track).filter(Boolean);
    } else {
      full = demo.PLAYLISTS.find((p) => p.uri === playlist.uri) || playlist;
      items = (full.tracks?.items || []).map((i) => i.track);
    }
  } catch (err) { toast(err.message, true); }

  const rows = el("div", { class: "rows" });
  items.forEach((t, i) => rows.append(trackRow(t, { index: i + 1, context: full.uri })));

  view().replaceChildren(
    detailHeader({
      title: full.name,
      subtitle: `${full.owner?.display_name || ""} · ${items.length} lagu`,
      art: pickImage(full.images, 300),
      onPlay: () => P.playContext(full.uri).catch((e) => toast(e.message, true))
    }),
    rows);
  view().scrollTop = 0;
}

export async function openArtist(artist) {
  if (!artist) return;
  ui.subview = artist.name;
  setTopbarTitle(artist.name, true);
  view().replaceChildren(loading());
  let tracks = [], albums = [], full = artist;
  try {
    if (session.isLoggedIn) {
      const id = artist.id || artist.uri.split(":").pop();
      const [a, t, al] = await Promise.allSettled([api.artist(id), api.artistTopTracks(id), api.artistAlbums(id)]);
      if (a.status === "fulfilled") full = a.value;
      tracks = t.status === "fulfilled" ? t.value?.tracks || [] : [];
      albums = al.status === "fulfilled" ? al.value?.items || [] : [];
    } else {
      full = demo.ARTISTS.find((x) => x.uri === artist.uri) || artist;
      tracks = demo.TRACKS.filter((t) => t.artists.some((x) => x.uri === full.uri)).slice(0, 10);
      albums = demo.ALBUMS.filter((al) => al.artists.some((x) => x.uri === full.uri));
    }
  } catch (err) { toast(err.message, true); }

  const frag = el("div");
  frag.append(detailHeader({
    title: full.name,
    subtitle: full.followers?.total ? `${new Intl.NumberFormat("id-ID").format(full.followers.total)} pengikut` : "Artis",
    art: pickImage(full.images, 300),
    round: true,
    onPlay: () => (tracks[0] ? P.play(tracks[0].uri).catch((e) => toast(e.message, true)) : null)
  }));
  if (tracks.length) {
    const rows = el("div", { class: "rows" });
    tracks.slice(0, 10).forEach((t, i) => rows.append(trackRow(t, { index: i + 1 })));
    frag.append(section("Populer", rows));
  }
  if (albums.length) {
    const shelf = el("div", { class: "shelf" });
    albums.forEach((a) => shelf.append(cardTile(a, { onClick: openAlbum })));
    frag.append(section("Album", shelf));
  }
  view().replaceChildren(frag);
  view().scrollTop = 0;
}

/* =========================================================================
   Navigation
   ========================================================================= */

function setTopbarTitle(title, isSubview = false) {
  const node = $("#topbar-title");
  if (!node) return;
  node.textContent = title;
  const avatar = $("#btn-profile");
  if (isSubview) {
    avatar.innerHTML = iconSvg("chevron-left", 20);
    avatar.onclick = () => { ui.subview = null; switchTab(ui.tab, true); };
  } else {
    paintAvatar();
  }
}

function paintAvatar() {
  const avatar = $("#btn-profile");
  if (!avatar) return;
  const user = session.user || (session.isLoggedIn ? null : demo.USER);
  const name = user?.display_name || "?";
  const img = pickImage(user?.images, 80);
  avatar.innerHTML = img
    ? `<img src="${escapeHtml(img)}" alt="">`
    : `<span>${escapeHtml(name.slice(0, 1).toUpperCase())}</span>`;
  avatar.onclick = openProfileMenu;
}

function openProfileMenu() {
  const items = [
    {
      label: session.isLoggedIn ? (session.user?.display_name || "Akun Spotify") : "Mode demo",
      sub: session.isLoggedIn ? `${session.product || "akun"} · ${session.user?.email || ""}` : "Belum login",
      icon: "user",
      onClick: () => switchTab("settings")
    },
    { label: "Perangkat pemutaran", icon: "device", onClick: openDevicePicker },
    { label: "Konsol Spicetify", icon: "terminal", onClick: openConsole },
    ...extensionMenuItems()
  ];
  if (session.isLoggedIn) {
    items.push({ label: "Keluar", icon: "logout", onClick: () => { logout(); location.reload(); } });
  }
  sheet({ title: "Spicefy", items });
}

export function switchTab(id, force = false) {
  const tab = TABS.find((t) => t.id === id) || TABS[0];
  if (ui.tab === tab.id && !force && !ui.subview) return;
  ui.tab = tab.id;
  ui.subview = null;
  settings.set("activeTab", tab.id);
  setTopbarTitle(tab.title);
  renderTabbar();
  view().scrollTop = 0;

  switch (tab.id) {
    case "home": renderHome(); break;
    case "search": renderSearch(); break;
    case "library": renderLibrary(); break;
    case "market": renderMarket(); break;
    case "settings": renderSettings(); break;
  }
}

function renderTabbar() {
  const bar = $("#tabbar");
  if (!bar) return;
  bar.replaceChildren(...TABS.map((t) => {
    const active = ui.tab === t.id;
    const btn = el("button", { class: `tab ${active ? "is-active" : ""}`, "aria-current": active ? "page" : null },
      icon(active && t.icon === "home" ? "home-active" : active && t.icon === "search" ? "search-active" : t.icon, 23),
      el("span", {}, t.label));
    if (t.id === "market" && pendingUpdates > 0) btn.append(el("span", { class: "tab__dot" }));
    btn.addEventListener("click", () => { haptic(); switchTab(t.id); });
    return btn;
  }));
}

let pendingUpdates = 0;

/* =========================================================================
   Marketplace
   ========================================================================= */

const marketState = { kind: "extension", page: 1, cards: [], hasMore: false, query: "", sort: "stars", loading: false };

function mpBadgeFor(card, installedKeys) {
  return installedKeys.has(card.key) || installedKeys.has(card.title)
    ? el("span", { class: "badge badge--ok" }, "Terpasang")
    : null;
}

function marketCard(card, installedKeys, refresh) {
  const node = el("article", { class: `mpcard ${installedKeys.has(card.title) ? "is-installed" : ""}` });

  if (card.imageURL) {
    node.append(el("img", {
      class: "mpcard__preview", loading: "lazy", alt: "", src: card.imageURL,
      onError: (e) => e.target.remove()
    }));
  }

  const already = installedKeys.has(card.title);
  const install = el("button", { class: `btn btn--sm ${already ? "btn--sub" : ""}` },
    icon(already ? "refresh" : "download", 15),
    already ? "Pasang ulang" : card.kind === "snippet" ? "Pasang snippet" : "Pasang");

  install.addEventListener("click", async () => {
    install.disabled = true;
    const original = install.innerHTML;
    install.replaceChildren(el("span", { class: "spinner" }), el("span", {}, "Memasang…"));
    try {
      if (card.kind === "extension") {
        const code = card.bundled ? card.code : await market.fetchExtensionCode(card);
        const proceed = await previewExtension(card, code);
        if (!proceed) { install.disabled = false; install.innerHTML = original; return; }
        if (card.bundled) await market.installBundled(card);
        else await market.installExtensionCard(card);
        toast(`"${card.title}" dipasang dan dijalankan`);
      } else if (card.kind === "theme") {
        const record = await market.installThemeCard(card);
        await theme.applyTheme(record.id);
        toast(`Tema "${card.title}" dipasang dan diterapkan`);
      } else {
        await market.installSnippetCard(card);
        toast(`Snippet "${card.title}" dipasang`);
      }
      refresh?.();
    } catch (err) {
      toast(err.message, true, 6000);
      install.disabled = false;
      install.innerHTML = original;
    }
  });

  node.append(el("div", { class: "mpcard__body" },
    el("div", { class: "mpcard__head" },
      el("div", { style: { minWidth: "0" } },
        el("h3", { class: "mpcard__title" }, card.title),
        el("div", { class: "mpcard__author" }, (card.authors || []).map((a) => a.name).join(", "))),
      mpBadgeFor(card, installedKeys)),
    el("p", { class: "mpcard__desc clamp-2" }, card.subtitle || ""),
    card.tags?.length
      ? el("div", { class: "mpcard__tags" }, ...card.tags.slice(0, 5).map((t) => el("span", { class: "badge" }, t)))
      : null,
    el("div", { class: "mpcard__foot" },
      card.stars ? el("span", { class: "mpcard__stars" }, icon("star", 13), String(card.stars)) : null,
      card.lastUpdated ? el("span", { style: { fontSize: "11.5px", opacity: ".55" } }, relTime(card.lastUpdated)) : null,
      el("span", { class: "spacer" }),
      card.htmlUrl ? el("a", { class: "btn btn--sm btn--sub", href: card.htmlUrl, target: "_blank", rel: "noopener noreferrer" }, icon("github", 15)) : null,
      install)));

  return node;
}

/** Show what an extension will be able to do before it runs. */
async function previewExtension(card, code) {
  if (!settings.get("confirmInstall")) return true;
  const report = extensions.analyze(code);

  const body = el("div");
  body.append(el("p", { style: { fontSize: "13px", lineHeight: "1.6", marginBottom: "12px" } },
    `"${card.title}" berjalan dengan hak akses penuh di halaman ini — sama seperti ekstensi Spicetify di desktop. Ia bisa membaca token Spotify kamu dan mengubah apa pun di layar. Pasang hanya dari sumber yang kamu percaya.`));

  body.append(el("div", { class: "panel" },
    el("div", { class: "panel__title" }, "Yang terdeteksi di kodenya"),
    report.permissions.length
      ? el("div", {}, ...report.permissions.map((p) =>
          el("div", { class: "kv" },
            el("span", {}, p.label),
            el("span", { class: `badge badge--${p.tone}` }, p.why))))
      : el("p", { style: { fontSize: "12.5px", opacity: ".7" } }, "Tidak ada pola mencurigakan yang terdeteksi."),
    el("div", { class: "kv" }, el("span", {}, "Ukuran"), el("span", {}, `${report.lines} baris · ${(report.bytes / 1024).toFixed(1)} KB`))));

  if (report.unsupported.length) {
    body.append(el("div", { class: "banner banner--warn" }, icon("warning", 18),
      el("div", {},
        el("strong", {}, "Sebagian API mungkin tidak jalan"),
        ...report.unsupported.map((u) => el("div", {}, `• ${u.what} — ${u.note}`)))));
  }

  const details = el("details", { style: { marginTop: "12px" } },
    el("summary", { style: { fontSize: "13px", cursor: "pointer" } }, "Lihat kode sumber"),
    el("pre", { class: "console", style: { marginTop: "8px", maxHeight: "260px" } }, code.slice(0, 20000)));
  body.append(details);

  return new Promise((resolve) => {
    const m = modal({
      title: "Pasang ekstensi?",
      isLarge: true,
      body,
      footer: [
        el("button", { class: "btn btn--ghost", onClick: () => { resolve(false); m.close(); } }, "Batal"),
        el("button", { class: "btn", onClick: () => { resolve(true); m.close(); } }, "Pasang & jalankan")
      ],
      onClose: () => resolve(false)
    });
  });
}

async function installedKeySet() {
  const [exts, themes, snips] = await Promise.all([extensions.list(), theme.listThemes(), theme.listSnippets()]);
  return new Set([...exts.map((e) => e.name), ...themes.map((t) => t.name), ...snips.map((s) => s.title)]);
}

async function renderMarket() {
  const root = el("div");
  const noticeHost = el("div");
  const listHost = el("div", { class: "mpgrid" });

  const kinds = [
    { id: "extension", label: "Ekstensi" },
    { id: "theme", label: "Tema" },
    { id: "snippet", label: "Snippet" },
    { id: "installed", label: "Terpasang" }
  ];

  const chips = el("div", { class: "chiprow" }, ...kinds.map((k) =>
    el("button", {
      class: `chip ${marketState.kind === k.id ? "is-active" : ""}`,
      onClick: () => { marketState.kind = k.id; marketState.page = 1; marketState.cards = []; renderMarket(); }
    }, k.label)));

  const search = el("input", { class: "input", type: "search", placeholder: "Saring hasil…", value: marketState.query });
  search.addEventListener("input", debounce((e) => { marketState.query = e.target.value; paint(); }, 220));

  const actions = el("div", { class: "chiprow", style: { marginBottom: "14px" } },
    el("button", { class: "btn btn--sm btn--sub", onClick: openInstallFromUrl }, icon("link", 15), "Dari URL"),
    el("button", { class: "btn btn--sm btn--sub", onClick: openPasteCode }, icon("code", 15), "Tempel kode"),
    el("button", { class: "btn btn--sm btn--sub", onClick: async () => {
      marketState.cards = []; marketState.page = 1;
      const { cache } = await import("./store.js");
      await cache.clear();
      toast("Cache Marketplace dibersihkan");
      renderMarket();
    } }, icon("refresh", 15), "Muat ulang"));

  root.append(chips, el("div", { class: "searchbar" }, icon("search", 18), search), actions, noticeHost, listHost);
  view().replaceChildren(root);

  const installedKeys = await installedKeySet();
  const refresh = () => renderMarket();

  function paint() {
    const q = marketState.query.toLowerCase().trim();
    const filtered = !q ? marketState.cards : marketState.cards.filter((c) =>
      `${c.title} ${c.subtitle} ${(c.tags || []).join(" ")} ${(c.authors || []).map((a) => a.name).join(" ")}`
        .toLowerCase().includes(q));

    listHost.replaceChildren();
    if (!filtered.length && !marketState.loading) {
      listHost.append(emptyState({ iconName: "store", title: "Tidak ada hasil", message: "Coba kata kunci lain atau muat ulang." }));
      return;
    }
    for (const card of filtered) listHost.append(marketCard(card, installedKeys, refresh));
    if (marketState.hasMore) {
      listHost.append(el("button", {
        class: "btn btn--block btn--sub", style: { marginTop: "12px" },
        onClick: async (e) => { e.target.disabled = true; marketState.page++; await load(true); }
      }, "Muat lebih banyak"));
    }
  }

  async function load(append = false) {
    if (marketState.kind === "installed") { renderInstalledTab(listHost, refresh); return; }

    marketState.loading = true;
    if (!append) listHost.replaceChildren(loading("Menghubungi GitHub…"));

    const reachable = await market.checkNetwork();
    if (!reachable) {
      marketState.cards = marketState.kind === "extension" ? market.bundledCards() : [];
      marketState.hasMore = false;
      marketState.loading = false;
      noticeHost.replaceChildren(el("div", { class: "banner banner--warn" }, icon("warning", 18),
        el("div", {},
          el("strong", {}, "GitHub tidak bisa dijangkau dari sini"),
          "Halaman ini berjalan di lingkungan yang memblokir permintaan ke host lain, jadi katalog Marketplace online tidak bisa dimuat. Host sendiri aplikasinya (lihat README) agar Marketplace penuh berfungsi. Ekstensi bawaan di bawah tetap bisa dipasang dan berjalan.")));
      paint();
      return;
    }

    try {
      if (marketState.kind === "snippet") {
        const cards = await market.fetchSnippets();
        marketState.cards = cards;
        marketState.hasMore = false;
      } else {
        const { cards, hasMore } = await market.fetchPage(marketState.kind, marketState.page, marketState.sort);
        marketState.cards = append ? [...marketState.cards, ...cards] : cards;
        marketState.hasMore = hasMore;
      }
      if (marketState.kind === "extension" && marketState.page === 1) {
        marketState.cards = [...market.bundledCards(), ...marketState.cards];
      }
      noticeHost.replaceChildren();
    } catch (err) {
      marketState.cards = marketState.kind === "extension" ? market.bundledCards() : [];
      marketState.hasMore = false;
      noticeHost.replaceChildren(el("div", { class: "banner banner--err" }, icon("warning", 18),
        el("div", {}, el("strong", {}, "Gagal memuat Marketplace"), err.message)));
    }
    marketState.loading = false;
    paint();
  }

  await load(false);
}

async function renderInstalledTab(host, refresh) {
  const [exts, themes, snips] = await Promise.all([extensions.list(), theme.listThemes(), theme.listSnippets()]);
  host.replaceChildren();

  if (!exts.length && !themes.length && !snips.length) {
    host.append(emptyState({
      iconName: "puzzle", title: "Belum ada yang terpasang",
      message: "Pasang ekstensi atau tema dari tab Ekstensi/Tema, atau tempel kode sendiri."
    }));
    return;
  }

  if (exts.length) {
    host.append(el("div", { class: "panel panel--flush" },
      el("div", { class: "srow", style: { background: "rgba(255,255,255,.03)" } },
        el("div", { class: "srow__body" }, el("div", { class: "srow__title" }, `Ekstensi (${exts.length})`))),
      ...exts.map((e) => extensionRow(e, refresh))));
  }

  if (themes.length) {
    const rows = themes.map((t) => {
      const active = settings.get("activeThemeId") === t.id;
      return el("div", { class: "extrow" },
        el("div", { class: "extrow__body" },
          el("div", { class: "extrow__name" }, t.name, active ? el("span", { class: "badge badge--ok" }, "aktif") : null),
          el("div", { class: "extrow__meta" },
            `${t.author || t.repo || "lokal"} · ${Object.keys(t.schemes || {}).length} skema · ${(t.css.length / 1024).toFixed(1)} KB CSS`)),
        el("button", {
          class: "btn btn--sm btn--sub",
          onClick: async () => {
            const names = Object.keys(t.schemes || {});
            if (!names.length) { await theme.applyTheme(active ? "" : t.id); refresh(); return; }
            sheet({
              title: `Skema warna — ${t.name}`,
              items: names.map((n) => ({
                label: n, icon: "palette", active: active && t.activeScheme === n,
                onClick: async () => { await theme.applyTheme(t.id, n); toast(`Skema "${n}" diterapkan`); refresh(); }
              }))
            });
          }
        }, active ? "Ganti skema" : "Terapkan"),
        el("button", {
          class: "iconbtn iconbtn--sm iconbtn--muted", "aria-label": "Hapus",
          onClick: async () => {
            if (!(await confirmDialog({ title: "Hapus tema?", message: `"${t.name}" akan dihapus.`, confirmLabel: "Hapus", danger: true }))) return;
            await theme.removeTheme(t.id);
            toast("Tema dihapus");
            refresh();
          }
        }, icon("trash", 16)));
    });
    host.append(el("div", { class: "panel panel--flush" },
      el("div", { class: "srow", style: { background: "rgba(255,255,255,.03)" } },
        el("div", { class: "srow__body" }, el("div", { class: "srow__title" }, `Tema (${themes.length})`))),
      ...rows));
  }

  if (snips.length) {
    host.append(el("div", { class: "panel panel--flush" },
      el("div", { class: "srow", style: { background: "rgba(255,255,255,.03)" } },
        el("div", { class: "srow__body" }, el("div", { class: "srow__title" }, `Snippet CSS (${snips.length})`))),
      ...snips.map((s) => el("div", { class: "extrow" },
        el("div", { class: "extrow__body" },
          el("div", { class: "extrow__name" }, s.title),
          el("div", { class: "extrow__meta" }, s.description || "")),
        toggleSwitch(s.enabled, async (on) => { await theme.setSnippetEnabled(s.id, on); }),
        el("button", {
          class: "iconbtn iconbtn--sm iconbtn--muted", "aria-label": "Hapus",
          onClick: async () => { await theme.removeSnippet(s.id); toast("Snippet dihapus"); refresh(); }
        }, icon("trash", 16))))));
  }
}

function toggleSwitch(on, onChange) {
  const node = el("button", { class: `switch ${on ? "is-on" : ""}`, role: "switch", "aria-checked": String(!!on) });
  node.addEventListener("click", async () => {
    const next = !node.classList.contains("is-on");
    node.classList.toggle("is-on", next);
    node.setAttribute("aria-checked", String(next));
    haptic();
    try { await onChange(next); }
    catch (err) { node.classList.toggle("is-on", !next); toast(err.message, true); }
  });
  return node;
}

function extensionRow(record, refresh) {
  const errors = extensions.errorsFor(record.id);
  const analysis = record.analysis || {};
  return el("div", { class: "extrow", dataset: { extId: record.id } },
    el("span", { class: "extrow__grip" }, icon("grab", 16)),
    el("div", { class: "extrow__body" },
      el("div", { class: "extrow__name" },
        record.name,
        extensions.isRunning(record.id) ? el("span", { class: "badge badge--ok" }, "jalan") : null,
        errors.length ? el("span", { class: "badge badge--err" }, `${errors.length} error`) : null,
        analysis.unsupported?.length ? el("span", { class: "badge badge--warn" }, "parsial") : null),
      el("div", { class: "extrow__meta" },
        [record.author || record.repo || record.source, `${analysis.lines || 0} baris`].filter(Boolean).join(" · "))),
    toggleSwitch(record.enabled, async (on) => {
      await extensions.setEnabled(record.id, on);
      toast(on ? `"${record.name}" diaktifkan` : `"${record.name}" dimatikan — muat ulang untuk melepas sisa kodenya`);
      refresh?.();
    }),
    el("button", {
      class: "iconbtn iconbtn--sm iconbtn--muted", "aria-label": "Detail",
      onClick: () => openExtensionDetail(record, refresh)
    }, icon("more", 16)));
}

async function openExtensionDetail(record, refresh) {
  const analysis = record.analysis || extensions.analyze(record.code);
  const errors = extensions.errorsFor(record.id);
  const body = el("div");

  body.append(el("div", { class: "panel" },
    el("div", { class: "kv" }, el("span", {}, "Sumber"), el("span", {}, record.repo || record.source)),
    record.url ? el("div", { class: "kv" }, el("span", {}, "URL"), el("span", {}, record.url)) : null,
    el("div", { class: "kv" }, el("span", {}, "Dipasang"), el("span", {}, new Date(record.installedAt).toLocaleString("id-ID"))),
    el("div", { class: "kv" }, el("span", {}, "Status"), el("span", {}, extensions.isRunning(record.id) ? "berjalan" : "tidak berjalan")),
    el("div", { class: "kv" }, el("span", {}, "Ukuran"), el("span", {}, `${analysis.lines} baris`))));

  if (analysis.unsupported?.length) {
    body.append(el("div", { class: "banner banner--warn" }, icon("warning", 18),
      el("div", {}, el("strong", {}, "API yang tidak tersedia di Spicefy"),
        ...analysis.unsupported.map((u) => el("div", {}, `• ${u.what} — ${u.note}`)))));
  }

  if (errors.length) {
    body.append(el("div", { class: "panel" },
      el("div", { class: "panel__title" }, "Error runtime"),
      el("div", { class: "console" }, ...errors.slice(-10).map((e) =>
        el("div", { class: "logline logline--error" },
          el("span", { class: "logline__t" }, new Date(e.at).toLocaleTimeString("id-ID")),
          el("span", { class: "logline__m" }, `${e.where}: ${e.message}`))))));
  }

  const editor = el("textarea", { class: "textarea", spellcheck: "false" });
  editor.value = record.code;
  body.append(el("div", { class: "field", style: { marginTop: "12px" } },
    el("label", { class: "field__label" }, "Kode sumber (bisa diedit)"),
    editor,
    el("span", { class: "field__hint" }, "Simpan lalu muat ulang aplikasi agar perubahan benar-benar diterapkan.")));

  const m = modal({
    title: record.name,
    isLarge: true,
    body,
    footer: [
      el("button", {
        class: "btn btn--danger btn--sm",
        onClick: async () => {
          if (!(await confirmDialog({ title: "Hapus ekstensi?", message: `"${record.name}" akan dihapus.`, confirmLabel: "Hapus", danger: true }))) return;
          await extensions.remove(record.id);
          m.close();
          toast("Ekstensi dihapus — muat ulang untuk melepas sisa kodenya");
          refresh?.();
        }
      }, "Hapus"),
      el("button", { class: "btn btn--sub btn--sm", onClick: async () => {
        toast((await copyText(record.code)) ? "Kode disalin" : "Gagal menyalin");
      } }, "Salin kode"),
      el("button", {
        class: "btn btn--sm",
        onClick: async () => {
          await extensions.update(record.id, { code: editor.value });
          m.close();
          toast("Tersimpan. Muat ulang untuk menjalankan versi baru.");
          refresh?.();
        }
      }, "Simpan")
    ]
  });
}

function openInstallFromUrl() {
  const input = el("input", { class: "input", placeholder: "https://github.com/user/repo/blob/main/extension.js" });
  const m = modal({
    title: "Pasang dari URL",
    body: el("div", {},
      el("div", { class: "field" },
        el("label", { class: "field__label" }, "URL ekstensi, tema, atau manifest.json"),
        input,
        el("span", { class: "field__hint" }, "Didukung: tautan raw.githubusercontent.com, tautan blob GitHub, jsDelivr, URL .js/.css langsung, atau `owner/repo`."))),
    footer: [
      el("button", { class: "btn btn--ghost", onClick: () => m.close() }, "Batal"),
      el("button", {
        class: "btn",
        onClick: async (e) => {
          const btn = e.target;
          btn.disabled = true;
          try {
            const record = await market.installFromUrl(input.value.trim());
            m.close();
            toast(`"${record.name}" dipasang`);
            renderMarket();
          } catch (err) { toast(err.message, true, 6000); btn.disabled = false; }
        }
      }, "Pasang")
    ]
  });
  requestAnimationFrame(() => input.focus());
}

function openPasteCode() {
  const name = el("input", { class: "input", placeholder: "Nama ekstensi" });
  const kind = el("select", { class: "select" },
    el("option", { value: "extension" }, "Ekstensi JavaScript"),
    el("option", { value: "snippet" }, "Snippet CSS"));
  const code = el("textarea", { class: "textarea", spellcheck: "false", placeholder: "// Kode ekstensi Spicetify…" });

  const m = modal({
    title: "Tempel kode",
    isLarge: true,
    body: el("div", {},
      el("div", { class: "field" }, el("label", { class: "field__label" }, "Nama"), name),
      el("div", { class: "field" }, el("label", { class: "field__label" }, "Jenis"), kind),
      el("div", { class: "field" }, el("label", { class: "field__label" }, "Kode"), code)),
    footer: [
      el("button", { class: "btn btn--ghost", onClick: () => m.close() }, "Batal"),
      el("button", {
        class: "btn",
        onClick: async () => {
          try {
            if (!code.value.trim()) throw new Error("Kode masih kosong.");
            if (kind.value === "snippet") {
              await theme.installSnippet({ title: name.value || "Snippet", code: code.value });
              toast("Snippet dipasang");
            } else {
              await extensions.install({ name: name.value || "Ekstensi tempel", code: code.value, source: "paste" });
              toast("Ekstensi dipasang dan dijalankan");
            }
            m.close();
            renderMarket();
          } catch (err) { toast(err.message, true, 6000); }
        }
      }, "Pasang & jalankan")
    ]
  });
}

/* =========================================================================
   Developer console
   ========================================================================= */

/**
 * Menjalankan tiap endpoint penting satu per satu dan melaporkan status HTTP serta
 * jumlah item yang kembali. Tujuannya membedakan tiga hal yang terlihat sama di UI:
 * ditolak (403/401), berhasil tapi kosong (200 + 0 item), dan token belum ada.
 */
export async function openDiagnostics() {
  const out = el("div");
  const summary = el("p", { class: "diag__summary", style: { fontSize: "12.5px", opacity: ".75", marginBottom: "12px" } },
    "Memeriksa tiap endpoint satu per satu\u2026");
  out.append(summary);
  const table = el("div", { class: "rows" });
  out.append(table);
  modal({ title: "Diagnosa koneksi Spotify", body: out, isLarge: true });

  // isLibrary menandai endpoint yang mengisi tab Koleksi: kalau ketiganya 200 tapi
  // nol item, penyebabnya akun yang memang kosong, bukan penolakan Spotify.
  const probes = [
    ["Profil (/me)", () => api.me(), false],
    ["Lagu Disukai (/me/tracks)", () => api.savedTracks(5), true],
    ["Album tersimpan (/me/albums)", () => api.savedAlbums(5), true],
    ["Playlist (/me/playlists)", () => api.playlists(5), true],
    ["Artis teratas (/me/top/artists)", () => api.topItems("artists", 5), false],
    ["Riwayat putar (/me/player/recently-played)", () => api.recentlyPlayed(5), false],
    ["Pencarian (/search)", () => api.search("daft punk", "track", 3), false]
  ];

  const lines = [];
  for (const [label, run, isLibrary] of probes) {
    let verdict;
    try {
      const r = await run();
      const n = r?.items?.length ?? r?.tracks?.items?.length ?? (r?.id ? 1 : 0);
      verdict = { ok: true, text: `200 \u2014 ${n} item`, warn: n === 0 };
    } catch (e) {
      verdict = { ok: false, text: `${e.status || "gagal"} \u2014 ${e.message || e}` };
    }
    lines.push([label, verdict, isLibrary]);
    table.append(el("div", { class: "kv" },
      el("span", {}, label),
      el("span", { style: { color: verdict.ok ? (verdict.warn ? "#e8b339" : "var(--spice-button)") : "#e8523f" } }, verdict.text)));
  }

  const failed = lines.filter(([, v]) => !v.ok);
  const libraryLines = lines.filter(([, , isLib]) => isLib);
  const libraryAllEmpty = libraryLines.length > 0 && libraryLines.every(([, v]) => v.ok && v.warn);
  const note = el("div", { class: "banner", style: { marginTop: "14px", marginBottom: 0 } }, icon("info", 18), el("div", {}));
  const nb = note.lastChild;

  if (failed.some(([, v]) => String(v.text).startsWith("403"))) {
    nb.append(el("strong", {}, "Akun belum terdaftar di app-mu"),
      "Semua 403 di atas menandakan app Spotify-mu masih Development Mode. Buka dashboard \u2192 app-mu \u2192 Settings \u2192 User Management, tambahkan nama dan email akun Spotify ini.");
  } else if (failed.some(([, v]) => String(v.text).startsWith("401"))) {
    nb.append(el("strong", {}, "Token tidak berlaku"), "Keluar lalu hubungkan ulang akun Spotify di Pengaturan.");
  } else if (!failed.length && libraryAllEmpty) {
    nb.append(el("strong", {}, "Semua permintaan berhasil, tapi akunnya kosong"),
      "Spotify menjawab 200 untuk semua endpoint dan tidak mengembalikan item. Akun ini memang belum punya lagu disukai, album tersimpan, atau playlist \u2014 bukan masalah di aplikasi.");
  } else if (!failed.length) {
    nb.append(el("strong", {}, "Koneksi sehat"), "Semua endpoint menjawab 200. Kalau layar masih kosong, muat ulang halaman sekali lagi.");
  } else {
    nb.append(el("strong", {}, "Sebagian endpoint gagal"), "Kirim tangkapan layar daftar di atas untuk ditelusuri.");
  }
  out.append(note);
  summary.textContent = `Selesai \u2014 ${lines.length - failed.length} dari ${lines.length} endpoint menjawab 200.`;
}

export function openConsole() {
  const body = el("div");
  const log = el("div", { class: "console" });

  function paint() {
    log.replaceChildren();
    const entries = [...compatLog].reverse();
    if (!entries.length) {
      log.append(el("div", { class: "logline" }, el("span", { class: "logline__m" }, "Belum ada panggilan API tercatat.")));
    }
    for (const e of entries) {
      const cls = e.level === "missing" ? "logline--miss" : e.level === "partial" ? "logline--warn" : "logline--api";
      log.append(el("div", { class: `logline ${cls}` },
        el("span", { class: "logline__t" }, new Date(e.at).toLocaleTimeString("id-ID")),
        el("span", { class: "logline__s" }, e.level.toUpperCase()),
        el("span", { class: "logline__m" },
          `${e.api}${e.count > 1 ? ` ×${e.count}` : ""}${e.detail ? ` — ${e.detail}` : ""}${e.by && e.by !== "app" ? `  [${e.by}]` : ""}`)));
    }
  }

  const errLog = el("div", { class: "console", style: { marginTop: "12px" } });
  function paintErrors() {
    errLog.replaceChildren();
    if (!extensions.runtimeErrors.length) {
      errLog.append(el("div", { class: "logline" }, el("span", { class: "logline__m" }, "Tidak ada error ekstensi.")));
    }
    for (const e of extensions.runtimeErrors.slice(0, 40)) {
      errLog.append(el("div", { class: "logline logline--error" },
        el("span", { class: "logline__t" }, new Date(e.at).toLocaleTimeString("id-ID")),
        el("span", { class: "logline__s" }, e.extension),
        el("span", { class: "logline__m" }, `${e.where}: ${e.message}`)));
    }
  }

  const counts = compatLog.reduce((acc, e) => { acc[e.level] = (acc[e.level] || 0) + 1; return acc; }, {});
  body.append(
    el("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" } },
      el("span", { class: "badge badge--ok" }, `ok ${counts.ok || 0}`),
      el("span", { class: "badge badge--warn" }, `parsial ${counts.partial || 0}`),
      el("span", { class: "badge badge--err" }, `tidak ada ${counts.missing || 0}`)),
    el("div", { class: "panel__title" }, "Panggilan API Spicetify"),
    log,
    el("div", { class: "panel__title", style: { marginTop: "14px" } }, "Error ekstensi"),
    errLog);

  paint(); paintErrors();
  const off = bus.on("compat", () => paint());
  const offErr = extensions.extEvents.on("error", () => paintErrors());

  modal({
    title: "Konsol Spicetify",
    isLarge: true,
    body,
    onClose: () => { off(); offErr(); },
    footer: [
      el("button", { class: "btn btn--sub btn--sm", onClick: async () => {
        const text = compatLog.map((e) => `[${e.level}] ${e.api} ${e.detail || ""}`).join("\n");
        toast((await copyText(text)) ? "Log disalin" : "Gagal menyalin");
      } }, "Salin log"),
      el("button", { class: "btn btn--sm", onClick: () => { clearCompatLog(); paint(); } }, "Bersihkan")
    ]
  });
}

/* =========================================================================
   Settings
   ========================================================================= */

async function renderSettings() {
  const frag = el("div");
  const refresh = () => renderSettings();

  const restricted = restrictedBanner();
  if (restricted) frag.append(restricted);

  /* --- Spotify account --- */
  const clientId = el("input", { class: "input", placeholder: "Client ID dari dashboard Spotify", value: settings.get("clientId") || "" });
  const redirect = redirectUri();

  const accountPanel = el("div", { class: "panel" }, el("div", { class: "panel__title" }, "Akun Spotify"));

  if (session.isLoggedIn) {
    accountPanel.append(
      el("div", { class: "kv" }, el("span", {}, "Masuk sebagai"), el("span", {}, session.user?.display_name || "—")),
      el("div", { class: "kv" }, el("span", {}, "Email akun"), el("span", {}, session.user?.email || "\u2014")),
      el("div", { class: "kv" }, el("span", {}, "Paket"), el("span", {}, session.product || "—")),
      el("div", { class: "kv" }, el("span", {}, "Mode pemutar"), el("span", {}, P.state.mode)),
      el("div", { style: { display: "flex", gap: "8px", marginTop: "14px", flexWrap: "wrap" } },
        el("button", { class: "btn btn--sm btn--sub", onClick: openDevicePicker }, icon("device", 15), "Perangkat"),
        el("button", { class: "btn btn--sm btn--sub", onClick: openDiagnostics }, icon("info", 15), "Diagnosa"),
        el("button", { class: "btn btn--sm btn--sub", onClick: () => { logout(); beginLogin(); } }, icon("refresh", 15), "Ganti akun"),
        el("button", { class: "btn btn--sm btn--ghost", onClick: () => { logout(); location.reload(); } }, "Keluar")));
    if (session.product !== "premium") {
      accountPanel.append(el("div", { class: "banner banner--warn", style: { marginTop: "12px", marginBottom: 0 } },
        icon("info", 18),
        el("div", {}, el("strong", {}, "Akun gratis"),
          "Spotify hanya mengizinkan kontrol pemutaran lewat Web API untuk akun Premium. Menjelajah katalog tetap bisa.")));
    }
  } else {
    accountPanel.append(
      el("p", { style: { fontSize: "12.5px", lineHeight: "1.6", opacity: ".75", marginBottom: "12px" } },
        "Spicefy memakai Spotify Web API resmi dengan Client ID milikmu sendiri. Token disimpan hanya di perangkat ini."),
      el("div", { class: "field" },
        el("label", { class: "field__label" }, "Client ID"),
        clientId,
        el("span", { class: "field__hint" }, "Buat aplikasi di developer.spotify.com/dashboard, pilih Web API + Web Playback SDK.")),
      el("div", { class: "field" },
        el("label", { class: "field__label" }, "Redirect URI (salin persis ke dashboard)"),
        el("div", { style: { display: "flex", gap: "8px" } },
          el("code", { class: "inline", style: { flex: "1 1 auto", padding: "10px" } }, redirect),
          el("button", {
            class: "btn btn--sm btn--sub",
            onClick: async () => toast((await copyText(redirect)) ? "Disalin" : "Gagal menyalin")
          }, icon("copy", 15), "Salin"))),
      el("button", {
        class: "btn btn--block",
        onClick: async () => {
          settings.set("clientId", clientId.value.trim());
          try { await beginLogin(); }
          catch (err) { toast(err.message, true, 6000); }
        }
      }, icon("spotify", 16), "Hubungkan akun Spotify"),
      el("a", {
        class: "btn btn--block btn--ghost", style: { marginTop: "8px" },
        href: "https://developer.spotify.com/dashboard", target: "_blank", rel: "noopener noreferrer"
      }, "Buka dashboard Spotify"));
  }
  frag.append(accountPanel);

  /* --- Extensions --- */
  const exts = await extensions.list();
  const extPanel = el("div", { class: "panel panel--flush" },
    el("div", { class: "srow" },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, `Ekstensi (${exts.filter((e) => e.enabled).length}/${exts.length} aktif)`),
        el("div", { class: "srow__sub" }, "Urutan menentukan urutan eksekusi, sama seperti Spicetify.")),
      el("button", { class: "btn btn--sm btn--sub", onClick: () => switchTab("market") }, "Tambah")));

  if (!exts.length) {
    extPanel.append(el("div", { class: "srow" },
      el("div", { class: "srow__body" }, el("div", { class: "srow__sub" }, "Belum ada ekstensi. Buka Marketplace untuk memasang."))));
  } else {
    for (const e of exts) extPanel.append(extensionRow(e, refresh));
    extPanel.append(el("div", { class: "srow" },
      el("div", { class: "srow__body" }, el("div", { class: "srow__sub" }, "JavaScript tidak bisa benar-benar dilepas setelah dijalankan — muat ulang untuk menerapkan perubahan sepenuhnya.")),
      el("button", { class: "btn btn--sm", onClick: () => location.reload() }, icon("refresh", 15), "Muat ulang")));
  }
  frag.append(extPanel);

  /* --- Appearance --- */
  const schemeGrid = el("div", { class: "schemegrid" });
  for (const [key, scheme] of Object.entries(theme.BUILTIN_SCHEMES)) {
    const active = !settings.get("activeThemeId") && settings.get("colorScheme") === key;
    schemeGrid.append(el("button", {
      class: `schemecard ${active ? "is-active" : ""}`,
      onClick: async () => { await theme.applyTheme(""); await theme.applyScheme(key); toast(`Skema "${scheme.label}" diterapkan`); refresh(); }
    },
      el("span", { class: "schemecard__name" }, scheme.label),
      el("span", { class: "swatches" },
        ...["main", "card", "button", "text"].map((k) => el("i", { style: { background: `#${scheme.colors[k]}` } })))));
  }
  frag.append(el("div", { class: "panel" },
    el("div", { class: "panel__title" }, "Tampilan — skema warna Spicetify"),
    el("p", { style: { fontSize: "12.5px", opacity: ".7", marginBottom: "12px", lineHeight: "1.55" } },
      "Seluruh antarmuka memakai variabel --spice-*, jadi skema apa pun dari color.ini langsung mengubah keseluruhan aplikasi."),
    schemeGrid,
    el("button", { class: "btn btn--sm btn--sub btn--block", style: { marginTop: "12px" }, onClick: openCustomScheme },
      icon("palette", 15), "Tempel color.ini sendiri")));

  /* --- Behaviour --- */
  const behaviour = el("div", { class: "panel panel--flush" });
  const toggles = [
    { key: "confirmInstall", title: "Konfirmasi sebelum memasang", sub: "Tampilkan analisis kode dan izin sebelum ekstensi dijalankan." },
    { key: "devConsole", title: "Catat panggilan API", sub: "Isi konsol kompatibilitas Spicetify." },
    { key: "enableWebPlaybackSdk", title: "Web Playback SDK", sub: "Jadikan browser ini perangkat Spotify (Premium, browser desktop saja)." },
    { key: "showArchived", title: "Tampilkan repo terarsip", sub: "Sertakan repo GitHub yang sudah diarsipkan di Marketplace." }
  ];
  for (const t of toggles) {
    behaviour.append(el("div", { class: "srow" },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, t.title),
        el("div", { class: "srow__sub" }, t.sub)),
      toggleSwitch(settings.get(t.key), (on) => { settings.set(t.key, on); })));
  }

  const ghToken = el("input", { class: "input", type: "password", placeholder: "ghp_…", value: settings.get("githubToken") || "" });
  ghToken.addEventListener("change", () => { settings.set("githubToken", ghToken.value.trim()); toast("Token GitHub disimpan di perangkat ini"); });
  behaviour.append(el("div", { class: "srow", style: { display: "block" } },
    el("div", { class: "srow__title" }, "GitHub token (opsional)"),
    el("div", { class: "srow__sub", style: { marginBottom: "8px" } },
      "Menaikkan batas rate pencarian Marketplace dari 10 menjadi 30 permintaan/menit. Token hanya butuh scope publik."),
    ghToken));

  frag.append(el("div", { class: "panel__title" }, "Perilaku"), behaviour);

  /* --- Diagnostics & data --- */
  frag.append(el("div", { class: "panel panel--flush" },
    el("button", { class: "srow", onClick: openConsole },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, "Konsol Spicetify"),
        el("div", { class: "srow__sub" }, `${compatLog.length} panggilan tercatat · ${extensions.runtimeErrors.length} error`)),
      el("span", { class: "srow__aside" }, icon("chevron-right", 18))),
    el("button", { class: "srow", onClick: openCompatReport },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, "Laporan kompatibilitas"),
        el("div", { class: "srow__sub" }, "API Spicetify mana yang ada, sebagian, atau tidak ada di sini.")),
      el("span", { class: "srow__aside" }, icon("chevron-right", 18))),
    el("button", { class: "srow", onClick: exportBackup },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, "Ekspor konfigurasi"),
        el("div", { class: "srow__sub" }, "Salin ekstensi, tema, dan pengaturan sebagai JSON.")),
      el("span", { class: "srow__aside" }, icon("download", 18))),
    el("button", { class: "srow", onClick: importBackup },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title" }, "Impor konfigurasi"),
        el("div", { class: "srow__sub" }, "Tempel JSON hasil ekspor.")),
      el("span", { class: "srow__aside" }, icon("code", 18))),
    el("button", { class: "srow", onClick: async () => {
      if (!(await confirmDialog({
        title: "Setel ulang semuanya?",
        message: "Semua ekstensi, tema, snippet, pengaturan, dan sesi login akan dihapus dari perangkat ini.",
        confirmLabel: "Hapus semua", danger: true
      }))) return;
      const { wipeEverything } = await import("./store.js");
      await wipeEverything();
      localStorage.removeItem("spicefy:token");
      location.reload();
    } },
      el("div", { class: "srow__body" },
        el("div", { class: "srow__title", style: { color: "var(--spice-notification-error)" } }, "Setel ulang Spicefy"),
        el("div", { class: "srow__sub" }, "Hapus semua data lokal.")),
      el("span", { class: "srow__aside" }, icon("trash", 18)))));

  frag.append(el("div", { class: "banner", style: { marginTop: "16px" } }, icon("info", 18),
    el("div", {},
      el("strong", {}, "Tentang Spicefy"),
      "Client pihak ketiga yang memakai Spotify Web API resmi, dengan runtime kompatibel Spicetify. Bukan produk Spotify maupun Spicetify, dan tidak menambal aplikasi Spotify mana pun. ",
      el("br"),
      `Versi 1.0.0 · ${exts.length} ekstensi terpasang`)));

  view().replaceChildren(frag);
}

function openCustomScheme() {
  const ta = el("textarea", { class: "textarea", placeholder: "[Scheme name]\ntext = ffffff\nmain = 121212\nbutton = 1ed760\n…" });
  const m = modal({
    title: "color.ini kustom",
    body: el("div", {},
      el("p", { style: { fontSize: "12.5px", opacity: ".75", marginBottom: "10px", lineHeight: "1.55" } },
        "Tempel isi color.ini dari tema Spicetify mana pun. Baris xrdb dilewati, persis seperti Marketplace asli."),
      ta),
    footer: [
      el("button", { class: "btn btn--ghost", onClick: () => m.close() }, "Batal"),
      el("button", {
        class: "btn",
        onClick: async () => {
          const schemes = theme.parseIni(ta.value);
          const names = Object.keys(schemes);
          if (!names.length) { toast("Tidak ada skema yang terbaca dari teks itu.", true); return; }
          const record = await theme.installTheme({ name: `color.ini kustom (${names.length} skema)`, schemesIni: ta.value });
          await theme.applyTheme(record.id, names[0]);
          m.close();
          toast(`${names.length} skema dipasang, "${names[0]}" diterapkan`);
          renderSettings();
        }
      }, "Pasang & terapkan")
    ]
  });
}

function openCompatReport() {
  const groups = { ok: [], partial: [], missing: [] };
  for (const e of compatLog) groups[e.level]?.push(e);

  const block = (title, list, badgeClass, note) => el("div", { class: "panel" },
    el("div", { class: "panel__title" }, `${title} (${list.length})`),
    note ? el("p", { style: { fontSize: "12px", opacity: ".7", marginBottom: "10px", lineHeight: "1.5" } }, note) : null,
    list.length
      ? el("div", {}, ...list.map((e) => el("div", { class: "kv" },
          el("span", {}, e.api),
          el("span", { class: `badge ${badgeClass}` }, e.detail || `${e.count}×`))))
      : el("p", { style: { fontSize: "12.5px", opacity: ".6" } }, "Belum ada."));

  modal({
    title: "Laporan kompatibilitas Spicetify",
    isLarge: true,
    body: el("div", {},
      el("p", { style: { fontSize: "13px", lineHeight: "1.6", marginBottom: "14px" } },
        "Daftar ini terisi saat ekstensi benar-benar memanggil API, bukan tebakan. Jalankan ekstensi \"Uji Kompatibilitas\" untuk mengisinya dengan cepat."),
      block("Berfungsi penuh", groups.ok, "badge--ok"),
      block("Berfungsi sebagian", groups.partial, "badge--warn", "API ada tapi perilakunya berbeda dari klien desktop."),
      block("Tidak tersedia", groups.missing, "badge--err", "API internal Spotify desktop yang tidak punya padanan di web publik."))
  });
}

async function exportBackup() {
  const { exportConfig } = await import("./store.js");
  const data = await exportConfig();
  delete data.settings.githubToken;
  const json = JSON.stringify(data, null, 2);
  const ta = el("textarea", { class: "textarea", readonly: true, style: { minHeight: "220px" } });
  ta.value = json;
  modal({
    title: "Ekspor konfigurasi",
    isLarge: true,
    body: el("div", {},
      el("p", { style: { fontSize: "12.5px", opacity: ".75", marginBottom: "10px" } },
        "Token Spotify dan GitHub sengaja tidak disertakan."),
      ta),
    footer: [el("button", { class: "btn", onClick: async () => toast((await copyText(json)) ? "Disalin" : "Gagal menyalin") }, "Salin JSON")]
  });
}

function importBackup() {
  const ta = el("textarea", { class: "textarea", placeholder: "{ \"app\": \"spicefy\", … }" });
  const m = modal({
    title: "Impor konfigurasi",
    body: ta,
    footer: [
      el("button", { class: "btn btn--ghost", onClick: () => m.close() }, "Batal"),
      el("button", {
        class: "btn",
        onClick: async () => {
          try {
            const { importConfig } = await import("./store.js");
            const result = await importConfig(JSON.parse(ta.value));
            m.close();
            toast(`Diimpor: ${result.extensions} ekstensi, ${result.themes} tema, ${result.snippets} snippet. Memuat ulang…`);
            setTimeout(() => location.reload(), 1200);
          } catch (err) { toast(err.message, true, 6000); }
        }
      }, "Impor")
    ]
  });
}

/* =========================================================================
   Mount
   ========================================================================= */

/** index.html ships these buttons empty so the icon set stays in one place. */
function paintStaticIcons() {
  const map = {
    "#np-close": ["chevron-down", 26],
    "#np-more": ["more", 22],
    "#np-prev": ["skip-back", 30],
    "#np-next": ["skip-forward", 30],
    "#np-shuffle": ["shuffle", 22],
    "#np-repeat": ["repeat", 22]
  };
  for (const [sel, [name, size]] of Object.entries(map)) {
    const node = $(sel);
    if (node && !node.firstElementChild) node.innerHTML = iconSvg(name, size);
  }
  for (const span of document.querySelectorAll("[data-icon]")) {
    span.outerHTML = iconSvg(span.dataset.icon, 15);
  }
}

export function mountUI() {
  paintStaticIcons();
  renderTabbar();
  paintAvatar();

  $("#mini-open").addEventListener("click", () => { haptic(); openNowPlaying(true); });
  $("#np-close").addEventListener("click", () => openNowPlaying(false));
  $("#np-more").addEventListener("click", () => P.state.track && openTrackMenu(P.state.track));
  $("#np-devices").addEventListener("click", openDevicePicker);
  $("#np-queue").addEventListener("click", openQueue);

  const guard = (fn) => async () => { try { await fn(); } catch (err) { toast(err.message, true, 5000); } };
  $("#mini-play").addEventListener("click", guard(() => P.togglePlay()));
  $("#np-play").addEventListener("click", guard(() => P.togglePlay()));
  $("#np-next").addEventListener("click", guard(() => P.next()));
  $("#np-prev").addEventListener("click", guard(() => P.previous()));
  $("#np-shuffle").addEventListener("click", guard(() => P.toggleShuffle()));
  $("#np-repeat").addEventListener("click", guard(() => P.toggleRepeat()));
  $("#mini-heart").addEventListener("click", guard(() => P.toggleHeart()));
  $("#np-heart").addEventListener("click", guard(() => P.toggleHeart()));

  const range = $("#np-range");
  range.addEventListener("pointerdown", () => { seeking = true; });
  range.addEventListener("input", (e) => {
    const ratio = Number(e.target.value) / 1000;
    e.target.style.setProperty("--fill", `${ratio * 100}%`);
    $("#np-pos").textContent = msToTime(ratio * P.state.duration);
  });
  const endSeek = async (e) => {
    if (!seeking) return;
    seeking = false;
    const ratio = Number(e.target.value) / 1000;
    try { await P.seek(ratio * P.state.duration); } catch (err) { toast(err.message, true); }
  };
  range.addEventListener("change", endSeek);
  range.addEventListener("pointerup", endSeek);

  // Swipe down to dismiss the now-playing sheet.
  let touchStartY = 0;
  const np = $("#nowplaying");
  np.addEventListener("touchstart", (e) => { touchStartY = e.touches[0].clientY; }, { passive: true });
  np.addEventListener("touchend", (e) => {
    const delta = e.changedTouches[0].clientY - touchStartY;
    if (delta > 110 && np.querySelector(".np__inner").scrollTop <= 4) {
      openNowPlaying(false);
    }
  }, { passive: true });

  document.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLElement && /input|textarea|select/i.test(e.target.tagName)) return;
    if (e.key === "Escape") { closeModal(); $("#sheet-host").replaceChildren(); openNowPlaying(false); }
  });

  // Player → UI
  P.player.on("statechange", paintPlayer);
  P.player.on("songchange", () => { paintPlayer(); if (ui.tab === "home") renderHome(); });
  P.player.on("onplaypause", paintPlayer);
  P.player.on("onprogress", paintProgress);

  // Spicetify runtime → UI
  bus.on("toast", ({ message, isError, ms }) => toast(message, isError, ms));
  bus.on("registry", () => { renderTopbarExtras(); renderPlaybarExtras(); });
  bus.on("modal", (payload) => {
    if (!payload) return closeModal();
    const body = payload.content instanceof Node
      ? payload.content
      : el("div", { html: String(payload.content ?? "") });
    modal({ title: payload.title, body, isLarge: payload.isLarge });
  });
  bus.on("navigate", (location) => {
    const path = location.pathname || "/";
    const map = { "/": "home", "/search": "search", "/collection": "library", "/marketplace": "market", "/settings": "settings" };
    if (map[path]) return switchTab(map[path]);
    toast(`Ekstensi membuka rute "${path}" yang tidak ada di Spicefy`, false, 4000);
  });
  bus.on("goback", () => { ui.subview = null; switchTab(ui.tab, true); });

  extensions.extEvents.on("change", () => {
    renderTopbarExtras();
    renderPlaybarExtras();
    if (ui.tab === "settings") renderSettings();
  });
  extensions.extEvents.on("error", (e) => {
    if (e.where === "load") toast(`Ekstensi "${e.extension}" gagal dimuat: ${e.message}`, true, 6000);
  });

  theme.themeEvents.on("accent", () => {
    const np = $("#np-bg");
    if (np) np.style.opacity = "1";
  });

  paintPlayer();
  renderTopbarExtras();
  renderPlaybarExtras();
  switchTab(settings.get("activeTab") || "home", true);

  // One cheap probe so the UI can explain blocked environments instead of
  // leaving Login and Marketplace to fail silently.
  market.checkNetwork().then((reachable) => {
    if (!reachable && (ui.tab === "home" || ui.tab === "settings")) switchTab(ui.tab, true);
  });
}

export { paintPlayer, renderMarket, renderSettings, openDevicePicker };
