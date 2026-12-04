/* Spicefy — bootstrap.

   Boot order matters: colours first so nothing flashes, then auth, then the
   Spicetify global, then the player, then the UI, and only then extensions —
   which is the same order the desktop client loads them in, so extensions
   find a populated `Spicetify.Player.data` when they start polling for it. */

import { initTheme } from "./theme.js";
import { completeLoginFromUrl, api, session, auth } from "./api.js";
import { installSpicetifyGlobal, ensureReact, track } from "./spicetify.js";
import * as P from "./player.js";
import * as extensions from "./extensions.js";
import { mountUI, toast } from "./ui.js";
import { settings } from "./store.js";

const bootStatus = (text) => {
  const node = document.getElementById("boot-status");
  if (node) node.textContent = text;
};

function finishBoot() {
  const boot = document.getElementById("boot");
  const app = document.getElementById("app");
  if (app) app.hidden = false;
  if (boot) {
    boot.classList.add("boot--gone");
    setTimeout(() => boot.remove(), 320);
  }
}

function bootError(err) {
  const boot = document.getElementById("boot");
  if (!boot) return;
  boot.innerHTML = `
    <div class="boot__title">Spicefy gagal dimuat</div>
    <p class="boot__sub" style="max-width:340px">${String(err?.message || err).replace(/[<>&]/g, "")}</p>
    <button class="btn" style="margin-top:12px" onclick="location.reload()">Coba lagi</button>`;
}

async function boot() {
  try {
    bootStatus("Menerapkan tema…");
    await initTheme();

    bootStatus("Memeriksa sesi…");
    let loginJustCompleted = false;
    try {
      loginJustCompleted = await completeLoginFromUrl();
    } catch (err) {
      setTimeout(() => toast(err.message, true, 6000), 600);
    }

    if (session.isLoggedIn) {
      try {
        await api.me();
        bootStatus(`Masuk sebagai ${session.user?.display_name || "pengguna"}…`);
      } catch {
        bootStatus("Sesi Spotify tidak valid — lanjut dalam mode demo.");
      }
    }

    bootStatus("Menyiapkan runtime Spicetify…");
    installSpicetifyGlobal();
    track("Runtime Spicefy siap", "ok", `mode ${session.isLoggedIn ? "Spotify" : "demo"}`);

    bootStatus("Menghubungkan pemutar…");
    await P.init();

    bootStatus("Membangun antarmuka…");
    mountUI();
    finishBoot();

    // Extensions load last and never block the UI.
    const installed = await extensions.list();
    if (installed.some((e) => e.enabled && (e.analysis?.needsReact))) {
      ensureReact().catch(() => {});
    }
    const results = await extensions.runAll();
    const failed = results.filter((r) => !r.ok);
    if (failed.length) {
      toast(`${failed.length} ekstensi gagal dimuat — lihat Konsol Spicetify`, true, 6000);
    }

    if (loginJustCompleted) toast(`Terhubung sebagai ${session.user?.display_name || "pengguna Spotify"}`);

    // Optional: become a Connect device on desktop browsers with Premium.
    if (settings.get("enableWebPlaybackSdk") && session.isLoggedIn) {
      P.initWebPlaybackSdk()
        .then((res) => { if (res.ok) toast("Spicefy aktif sebagai perangkat Spotify Connect"); })
        .catch(() => {});
    }

    auth.on("change", (token) => { if (!token) setTimeout(() => location.reload(), 400); });

    if ("serviceWorker" in navigator && location.protocol === "https:") {
      navigator.serviceWorker.register("sw.js").catch(() => { /* blocked in sandboxes */ });
    }
  } catch (err) {
    console.error("[spicefy] boot failed", err);
    bootError(err);
  }
}

window.addEventListener("unhandledrejection", (e) => {
  const message = e.reason?.message || String(e.reason);
  if (e.reason?.spicefyUnsupported) {
    console.warn("[spicefy]", message);
    e.preventDefault();
  }
});

boot();
