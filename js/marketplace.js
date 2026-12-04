/* Spicefy — Spicetify Marketplace client.

   Talks to the same sources the official Marketplace uses:
     • GitHub repo search by topic (spicetify-extensions / spicetify-themes)
     • `manifest.json` at each repo root, read from raw.githubusercontent.com
     • the Marketplace project's own snippets.json and blacklist.json
   Manifest field names and URL building follow the Marketplace's own logic, so
   the same repos resolve the same way. */

import { cache, settings } from "./store.js";
import { pool, tryJson } from "./util.js";
import * as extensions from "./extensions.js";
import * as theme from "./theme.js";
import { BUNDLED_EXTENSIONS, BUNDLED_SNIPPETS } from "./bundled.js";

const GH_API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const SNIPPETS_URL = `${RAW}/spicetify/marketplace/main/resources/snippets.json`;
const BLACKLIST_URL = `${RAW}/spicetify/marketplace/main/resources/blacklist.json`;
const PER_PAGE = 50;
const TTL = 6 * 60 * 60 * 1000;

export const TOPICS = {
  extension: "spicetify-extensions",
  theme: "spicetify-themes",
  app: "spicetify-apps"
};

/* --- Network probe -------------------------------------------------------- */

let online = null;

/** Some hosts (sandboxed iframes, offline devices) block outbound fetch
    entirely. Probe once so the UI can explain itself instead of spinning. */
export async function checkNetwork(force = false) {
  if (online !== null && !force) return online;
  try {
    const res = await fetch(`${GH_API}/rate_limit`, { headers: ghHeaders() });
    online = res.ok || res.status === 403; // 403 = rate limited but reachable
  } catch {
    online = false;
  }
  return online;
}

export const isOnline = () => online;

function ghHeaders() {
  const headers = { Accept: "application/vnd.github+json" };
  const token = settings.get("githubToken");
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function ghJson(url) {
  const res = await fetch(url, { headers: ghHeaders() });
  if (res.status === 403 || res.status === 429) {
    const reset = res.headers.get("x-ratelimit-reset");
    const mins = reset ? Math.max(1, Math.ceil((Number(reset) * 1000 - Date.now()) / 60000)) : 5;
    throw new Error(`Batas rate GitHub tercapai. Coba lagi ~${mins} menit, atau isi GitHub token di Pengaturan.`);
  }
  if (!res.ok) throw new Error(`GitHub menjawab ${res.status}`);
  return res.json();
}

/* --- Blacklist ------------------------------------------------------------ */

let blacklist = null;

async function getBlacklist() {
  if (blacklist) return blacklist;
  const cached = await cache.get("mp:blacklist");
  if (cached) return (blacklist = cached);
  try {
    const res = await fetch(BLACKLIST_URL);
    const data = await res.json();
    blacklist = (data.repos || []).map((r) => String(r).toLowerCase());
  } catch {
    blacklist = [];
  }
  await cache.set("mp:blacklist", blacklist, 24 * 60 * 60 * 1000);
  return blacklist;
}

const isBlacklisted = (htmlUrl, list) =>
  list.includes(String(htmlUrl || "").toLowerCase().replace(/\/$/, ""));

/* --- Repo search ---------------------------------------------------------- */

function sortParams(mode) {
  switch (mode) {
    case "newest":
    case "lastUpdated": return "&sort=updated&order=desc";
    case "oldest": return "&sort=updated&order=asc";
    default: return "&sort=stars&order=desc";
  }
}

export async function searchRepos(topic, page = 1, sort = "stars") {
  const url = `${GH_API}/search/repositories?q=${encodeURIComponent(`topic:${topic}`)}&per_page=${PER_PAGE}${sortParams(sort)}&page=${page}`;
  const key = `mp:search:${url}`;
  const cached = await cache.get(key);
  if (cached) return cached;

  const data = await ghJson(url);
  const list = await getBlacklist();
  const showArchived = settings.get("showArchived");
  const result = {
    total_count: data.total_count || 0,
    page_count: (data.items || []).length,
    items: (data.items || [])
      .filter((r) => !isBlacklisted(r.html_url, list) && (showArchived || !r.archived))
      .map((r) => ({
        full_name: r.full_name,
        description: r.description,
        html_url: r.html_url,
        default_branch: r.default_branch,
        stargazers_count: r.stargazers_count,
        archived: r.archived,
        pushed_at: r.pushed_at,
        updated_at: r.updated_at,
        created_at: r.created_at,
        owner_avatar: r.owner?.avatar_url || ""
      }))
  };
  await cache.set(key, result, TTL);
  return result;
}

export const hasNextPage = (page, result) =>
  PER_PAGE * (Math.max(1, page) - 1) + result.page_count < result.total_count;

/* --- Manifests ------------------------------------------------------------ */

async function getManifests(user, repo, branch) {
  const key = `mp:manifest:${user}/${repo}`;
  const cached = await cache.get(key);
  if (cached) return cached;

  let manifests = null;
  try {
    const res = await fetch(`${RAW}/${user}/${repo}/${branch}/manifest.json`);
    if (res.ok) manifests = tryJson(await res.text(), null);
  } catch { /* unreachable or missing */ }

  const normalized = manifests ? (Array.isArray(manifests) ? manifests : [manifests]) : [];
  await cache.set(key, normalized, TTL);
  return normalized;
}

const absolute = (value, user, repo, branch) =>
  !value ? "" : String(value).startsWith("http") ? value : `${RAW}/${user}/${repo}/${branch}/${value}`;

function processAuthors(authors, user) {
  if (Array.isArray(authors) && authors.length) return authors;
  return [{ name: user, url: `https://github.com/${user}` }];
}

/** Turn one repo into zero or more extension cards. */
export async function cardsFromRepo(repo, kind) {
  const [user, name] = repo.full_name.split("/");
  const branch = repo.default_branch || "main";
  const manifests = await getManifests(user, name, branch);
  const cards = [];

  for (const m of manifests) {
    if (!m?.name || !m?.description) continue;
    const b = m.branch || branch;
    const base = {
      key: `${user}/${name}/${m.main || m.usercss || m.name}`,
      kind,
      title: m.name,
      subtitle: m.description,
      authors: processAuthors(m.authors, user),
      user, repo: name, branch: b,
      stars: repo.stargazers_count || 0,
      archived: repo.archived,
      lastUpdated: repo.pushed_at || repo.updated_at,
      tags: m.tags || [],
      htmlUrl: repo.html_url,
      imageURL: absolute(m.preview, user, name, b),
      readmeURL: absolute(m.readme, user, name, b),
      manifest: m
    };

    if (kind === "extension" && m.main) {
      cards.push({ ...base, extensionURL: absolute(m.main, user, name, b) });
    } else if (kind === "theme" && m.usercss) {
      cards.push({
        ...base,
        cssURL: absolute(m.usercss, user, name, b),
        schemesURL: m.schemes ? absolute(m.schemes, user, name, b) : "",
        include: m.include || []
      });
    }
  }
  return cards;
}

/** Fetch one page of Marketplace cards of a given kind. */
export async function fetchPage(kind, page = 1, sort = "stars") {
  const topic = TOPICS[kind];
  if (!topic) throw new Error(`Jenis "${kind}" tidak dikenal.`);
  const search = await searchRepos(topic, page, sort);
  const batches = await pool(
    search.items.map((repo) => () => cardsFromRepo(repo, kind)),
    6
  );
  return {
    cards: batches.filter(Boolean).flat(),
    hasMore: hasNextPage(page, search),
    total: search.total_count
  };
}

/* --- Snippets ------------------------------------------------------------- */

export async function fetchSnippets() {
  const cached = await cache.get("mp:snippets");
  if (cached) return cached;
  try {
    const res = await fetch(SNIPPETS_URL);
    if (!res.ok) throw new Error(`snippets.json ${res.status}`);
    const data = await res.json();
    const list = (Array.isArray(data) ? data : []).map((s) => ({
      key: `snippet:${s.title}`,
      kind: "snippet",
      title: s.title,
      subtitle: s.description,
      code: s.code,
      imageURL: s.preview && String(s.preview).startsWith("http")
        ? s.preview
        : s.preview ? `${RAW}/spicetify/marketplace/main/resources/${s.preview}` : "",
      authors: [{ name: "Spicetify Marketplace", url: "https://github.com/spicetify/marketplace" }],
      tags: ["snippet"]
    }));
    await cache.set("mp:snippets", list, TTL);
    return list;
  } catch {
    return BUNDLED_SNIPPETS;
  }
}

/* --- Install -------------------------------------------------------------- */

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Gagal mengunduh (${res.status}) ${url}`);
  return res.text();
}

export async function fetchExtensionCode(card) {
  if (!card?.extensionURL) throw new Error("Kartu ini tidak punya berkas utama (manifest.main).");
  return fetchText(card.extensionURL);
}

export async function installExtensionCard(card, { enabled = true } = {}) {
  const code = await fetchExtensionCode(card);
  return extensions.install({
    name: card.title,
    code,
    source: "marketplace",
    url: card.extensionURL,
    repo: `${card.user}/${card.repo}`,
    author: card.authors?.[0]?.name || card.user,
    description: card.subtitle,
    enabled
  });
}

export async function installThemeCard(card) {
  const [css, schemesIni] = await Promise.all([
    card.cssURL ? fetchText(card.cssURL).catch(() => "") : "",
    card.schemesURL ? fetchText(card.schemesURL).catch(() => "") : ""
  ]);
  if (!css && !schemesIni) throw new Error("Tema tidak punya user.css maupun color.ini yang bisa diunduh.");
  return theme.installTheme({
    name: card.title,
    css,
    schemesIni,
    repo: `${card.user}/${card.repo}`,
    author: card.authors?.[0]?.name || card.user,
    description: card.subtitle,
    preview: card.imageURL,
    url: card.htmlUrl
  });
}

export async function installSnippetCard(card) {
  return theme.installSnippet({ title: card.title, code: card.code, description: card.subtitle, preview: card.imageURL });
}

/* --- Install from a pasted URL ------------------------------------------- */

/** Accepts a raw .js URL, a GitHub blob URL, a jsDelivr URL, or `owner/repo`. */
export function normalizeSourceUrl(input) {
  const value = String(input || "").trim();
  if (!value) throw new Error("URL kosong.");

  if (/^https?:\/\/github\.com\/.+\/blob\//.test(value)) {
    return value.replace("https://github.com/", `${RAW}/`).replace("/blob/", "/");
  }
  if (/^https?:\/\/cdn\.jsdelivr\.net\/gh\//.test(value)) {
    const path = value.replace("https://cdn.jsdelivr.net/gh/", "");
    const [ownerRepo, ...rest] = path.split("/");
    const [owner, repoAtBranch] = [ownerRepo, rest.shift() || ""];
    const [repo, branch = "main"] = repoAtBranch.split("@");
    return `${RAW}/${owner}/${repo}/${branch}/${rest.join("/")}`;
  }
  if (/^https?:\/\//.test(value)) return value;
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `${RAW}/${value}/main/manifest.json`;
  throw new Error("Format URL tidak dikenali.");
}

export async function installFromUrl(url, { kind = "auto", name = "" } = {}) {
  const target = normalizeSourceUrl(url);

  if (target.endsWith("manifest.json")) {
    const manifests = tryJson(await fetchText(target), null);
    const list = Array.isArray(manifests) ? manifests : [manifests].filter(Boolean);
    if (!list.length) throw new Error("manifest.json tidak berisi entri yang valid.");
    const m = list[0];
    const parts = target.replace(`${RAW}/`, "").split("/");
    const [user, repo, branch] = parts;
    if (m.main) {
      return installExtensionCard({
        title: m.name, subtitle: m.description, user, repo, branch,
        authors: m.authors, extensionURL: absolute(m.main, user, repo, branch)
      });
    }
    if (m.usercss) {
      return installThemeCard({
        title: m.name, subtitle: m.description, user, repo, branch,
        authors: m.authors,
        cssURL: absolute(m.usercss, user, repo, branch),
        schemesURL: m.schemes ? absolute(m.schemes, user, repo, branch) : "",
        imageURL: absolute(m.preview, user, repo, branch),
        htmlUrl: `https://github.com/${user}/${repo}`
      });
    }
    throw new Error("manifest.json tidak punya field `main` maupun `usercss`.");
  }

  const body = await fetchText(target);
  const guessed = kind === "auto" ? (/\.css($|\?)/i.test(target) ? "theme" : "extension") : kind;
  const filename = decodeURIComponent(target.split("/").pop() || "").replace(/\.(js|css)$/i, "");

  if (guessed === "theme") {
    return theme.installTheme({ name: name || filename || "Tema dari URL", css: body, url: target });
  }
  return extensions.install({
    name: name || filename || "Ekstensi dari URL",
    code: body,
    source: "url",
    url: target
  });
}

/* --- Offline fallback ----------------------------------------------------- */

/** Cards that work with no network at all — used in the sandboxed preview and
    when GitHub is unreachable. */
export function bundledCards() {
  return BUNDLED_EXTENSIONS.map((e) => ({
    key: `bundled:${e.id}`,
    kind: "extension",
    bundled: true,
    title: e.name,
    subtitle: e.description,
    authors: [{ name: "Spicefy", url: "" }],
    user: "spicefy",
    repo: "bundled",
    branch: "main",
    stars: 0,
    tags: e.tags || ["bawaan"],
    code: e.code,
    htmlUrl: ""
  }));
}

export async function installBundled(card) {
  return extensions.install({
    name: card.title,
    code: card.code,
    source: "bundled",
    description: card.subtitle,
    author: "Spicefy"
  });
}
