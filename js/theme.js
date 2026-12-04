/* Spicefy — theme engine.

   Spicetify themes are two files: `color.ini` (named colour schemes) and
   `user.css` (the stylesheet). Spicefy parses both with the same rules the
   real Marketplace uses, then maps the scheme onto the `--spice-*` custom
   properties the whole client is built on — so a scheme reskins Spicefy itself,
   not just a preview swatch. */

import { themesStore, snippetsStore, settings } from "./store.js";
import { hexToRgb, rgbStr, uid, Emitter } from "./util.js";
import { paletteFromImage } from "./spicetify.js";

export const themeEvents = new Emitter();

export const SPICE_KEYS = [
  "text", "subtext", "main", "main-elevated", "highlight", "highlight-elevated",
  "sidebar", "player", "card", "shadow", "selected-row", "button",
  "button-active", "button-disabled", "tab-active", "notification",
  "notification-error", "misc", "equalizer"
];

/* --- Built-in schemes (available with no network) ------------------------- */

export const BUILTIN_SCHEMES = {
  spotify: {
    label: "Spotify",
    colors: {
      text: "ffffff", subtext: "a7a7a7", main: "121212", "main-elevated": "1a1a1a",
      highlight: "1a1a1a", "highlight-elevated": "2a2a2a", sidebar: "000000",
      player: "181818", card: "181818", shadow: "000000", "selected-row": "ffffff",
      button: "1ed760", "button-active": "1ed760", "button-disabled": "3e3e3e",
      "tab-active": "333333", notification: "303030", "notification-error": "e22134",
      misc: "7f7f7f", equalizer: "1ed760"
    }
  },
  dracula: {
    label: "Dracula",
    colors: {
      text: "f8f8f2", subtext: "a5a7b4", main: "282a36", "main-elevated": "2f3140",
      highlight: "343746", "highlight-elevated": "3d4152", sidebar: "21222c",
      player: "21222c", card: "343746", shadow: "191a21", "selected-row": "bd93f9",
      button: "bd93f9", "button-active": "ff79c6", "button-disabled": "4d4f68",
      "tab-active": "44475a", notification: "44475a", "notification-error": "ff5555",
      misc: "6272a4", equalizer: "50fa7b"
    }
  },
  mocha: {
    label: "Catppuccin Mocha",
    colors: {
      text: "cdd6f4", subtext: "a6adc8", main: "1e1e2e", "main-elevated": "262637",
      highlight: "313244", "highlight-elevated": "45475a", sidebar: "181825",
      player: "181825", card: "313244", shadow: "11111b", "selected-row": "cba6f7",
      button: "cba6f7", "button-active": "f5c2e7", "button-disabled": "585b70",
      "tab-active": "45475a", notification: "313244", "notification-error": "f38ba8",
      misc: "6c7086", equalizer: "a6e3a1"
    }
  },
  nord: {
    label: "Nord",
    colors: {
      text: "eceff4", subtext: "a9b2c3", main: "2e3440", "main-elevated": "343b4a",
      highlight: "3b4252", "highlight-elevated": "434c5e", sidebar: "272c36",
      player: "272c36", card: "3b4252", shadow: "20242c", "selected-row": "88c0d0",
      button: "88c0d0", "button-active": "8fbcbb", "button-disabled": "4c566a",
      "tab-active": "434c5e", notification: "3b4252", "notification-error": "bf616a",
      misc: "677691", equalizer: "a3be8c"
    }
  },
  rosepine: {
    label: "Rosé Pine",
    colors: {
      text: "e0def4", subtext: "908caa", main: "191724", "main-elevated": "1f1d2e",
      highlight: "26233a", "highlight-elevated": "2f2b43", sidebar: "12101c",
      player: "1f1d2e", card: "26233a", shadow: "0d0c15", "selected-row": "ebbcba",
      button: "ebbcba", "button-active": "c4a7e7", "button-disabled": "4e4a62",
      "tab-active": "2f2b43", notification: "26233a", "notification-error": "eb6f92",
      misc: "6e6a86", equalizer: "9ccfd8"
    }
  },
  gruvbox: {
    label: "Gruvbox",
    colors: {
      text: "ebdbb2", subtext: "a89984", main: "282828", "main-elevated": "32302f",
      highlight: "3c3836", "highlight-elevated": "504945", sidebar: "1d2021",
      player: "1d2021", card: "3c3836", shadow: "141617", "selected-row": "fabd2f",
      button: "b8bb26", "button-active": "fabd2f", "button-disabled": "504945",
      "tab-active": "504945", notification: "3c3836", "notification-error": "fb4934",
      misc: "928374", equalizer: "b8bb26"
    }
  },
  tokyonight: {
    label: "Tokyo Night",
    colors: {
      text: "c0caf5", subtext: "9aa5ce", main: "1a1b26", "main-elevated": "1f2335",
      highlight: "24283b", "highlight-elevated": "2f344d", sidebar: "16161e",
      player: "16161e", card: "24283b", shadow: "0f0f17", "selected-row": "7aa2f7",
      button: "7aa2f7", "button-active": "bb9af7", "button-disabled": "414868",
      "tab-active": "2f344d", notification: "24283b", "notification-error": "f7768e",
      misc: "565f89", equalizer: "9ece6a"
    }
  },
  sunset: {
    label: "Sunset",
    colors: {
      text: "fff1e6", subtext: "d8a48f", main: "1b1113", "main-elevated": "241619",
      highlight: "2e1c20", "highlight-elevated": "3b2429", sidebar: "140c0e",
      player: "241619", card: "2e1c20", shadow: "0d0708", "selected-row": "ff8364",
      button: "ff8364", "button-active": "ffb4a2", "button-disabled": "553236",
      "tab-active": "3b2429", notification: "2e1c20", "notification-error": "ff5964",
      misc: "9c6b63", equalizer: "ffb4a2"
    }
  },
  light: {
    label: "Terang",
    colors: {
      text: "121212", subtext: "585858", main: "ffffff", "main-elevated": "f6f6f6",
      highlight: "efefef", "highlight-elevated": "e4e4e4", sidebar: "f2f2f2",
      player: "f6f6f6", card: "efefef", shadow: "cccccc", "selected-row": "117a37",
      button: "117a37", "button-active": "0e6b30", "button-disabled": "c9c9c9",
      "tab-active": "e0e0e0", notification: "e8e8e8", "notification-error": "c62828",
      misc: "7a7a7a", equalizer: "117a37"
    }
  }
};

/* --- color.ini parsing (same rules as Spicetify Marketplace) -------------- */

export function parseIni(data) {
  const regex = {
    section: /^\s*\[\s*([^\]]*)\s*\]\s*$/,
    param: /^\s*([^=]+?)\s*=\s*(.*?)\s*$/,
    comment: /^\s*;.*$/
  };
  const value = {};
  let section = null;
  for (const line of String(data || "").split(/[\r\n]+/)) {
    if (regex.comment.test(line)) continue;
    if (regex.param.test(line)) {
      if (line.includes("xrdb")) continue;           // xrdb lookups cannot resolve here
      const match = line.match(regex.param);
      if (section && match && match.length === 3) {
        const key = match[1].trim();
        const val = match[2].split(";")[0].trim();
        (value[section] ||= {})[key] = val;
      }
    } else if (regex.section.test(line)) {
      section = line.match(regex.section)[1].trim();
      value[section] ||= {};
    }
  }
  return value;
}

export function unparseIni(data) {
  let out = "";
  for (const [section, colors] of Object.entries(data || {})) {
    out += `[${section}]\n`;
    for (const [k, v] of Object.entries(colors || {})) out += `${k}=${v}\n`;
    out += "\n";
  }
  return out;
}

/* --- Applying a scheme ---------------------------------------------------- */

const root = document.documentElement;

export function applyColors(colors) {
  if (!colors) return;
  for (const [rawKey, rawValue] of Object.entries(colors)) {
    const key = rawKey.trim().toLowerCase();
    const value = String(rawValue).trim();
    const rgb = hexToRgb(value);
    const cssValue = rgb ? `#${value.replace(/^#/, "")}` : value;
    root.style.setProperty(`--spice-${key}`, cssValue);
    if (rgb) root.style.setProperty(`--spice-rgb-${key}`, rgbStr(rgb));
  }
  // Fill any key the scheme left out from the Spotify defaults, so a partial
  // color.ini never leaves the UI with unreadable gaps.
  for (const key of SPICE_KEYS) {
    if (!root.style.getPropertyValue(`--spice-${key}`)) {
      const fallback = BUILTIN_SCHEMES.spotify.colors[key];
      if (fallback) {
        root.style.setProperty(`--spice-${key}`, `#${fallback}`);
        root.style.setProperty(`--spice-rgb-${key}`, rgbStr(hexToRgb(fallback)));
      }
    }
  }
  const main = hexToRgb(colors.main || BUILTIN_SCHEMES.spotify.colors.main);
  const isLight = main && (main[0] * 0.299 + main[1] * 0.587 + main[2] * 0.114) > 150;
  root.style.colorScheme = isLight ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", `#${String(colors.main || "121212").replace(/^#/, "")}`);
  themeEvents.emit("colors", colors);
}

export function resetColors() {
  for (const key of SPICE_KEYS) {
    root.style.removeProperty(`--spice-${key}`);
    root.style.removeProperty(`--spice-rgb-${key}`);
  }
  root.style.colorScheme = "dark";
}

/* --- Theme records -------------------------------------------------------- */

export async function listThemes() {
  return themesStore.all();
}

export async function installTheme({ name, css = "", schemesIni = "", repo = "", author = "", description = "", preview = "", url = "" }) {
  const schemes = schemesIni ? parseIni(schemesIni) : {};
  const record = {
    id: uid("theme"),
    name: name || "Tema tanpa nama",
    css: String(css || ""),
    schemesIni: String(schemesIni || ""),
    schemes,
    activeScheme: Object.keys(schemes)[0] || "",
    repo, author, description, preview, url,
    installedAt: Date.now()
  };
  await themesStore.put(record);
  themeEvents.emit("change", { type: "install", record });
  return record;
}

export async function removeTheme(id) {
  if (settings.get("activeThemeId") === id) await applyTheme("");
  await themesStore.remove(id);
  themeEvents.emit("change", { type: "remove", id });
}

const THEME_STYLE_ID = "spicefy-theme-css";
const SNIPPET_STYLE_ID = "spicefy-snippets";

function styleTag(id) {
  let tag = document.getElementById(id);
  if (!tag) {
    tag = document.createElement("style");
    tag.id = id;
    document.head.append(tag);
  }
  return tag;
}

/**
 * Apply a stored theme. Pass "" to go back to the built-in look.
 * `user.css` from Spicetify themes targets the desktop client's class names;
 * most of it will not match here, so the colour scheme does the heavy lifting
 * and the CSS is applied on top for whatever does match.
 */
export async function applyTheme(themeId, schemeName) {
  const tag = styleTag(THEME_STYLE_ID);

  if (!themeId) {
    tag.textContent = "";
    settings.set("activeThemeId", "");
    resetColors();
    await applyScheme(settings.get("colorScheme") || "spotify");
    themeEvents.emit("change", { type: "apply", id: "" });
    return null;
  }

  const theme = await themesStore.get(themeId);
  if (!theme) throw new Error("Tema tidak ditemukan.");

  tag.textContent = theme.css || "";
  settings.set("activeThemeId", themeId);

  const scheme = schemeName || theme.activeScheme || Object.keys(theme.schemes || {})[0];
  if (scheme && theme.schemes?.[scheme]) {
    resetColors();
    applyColors(theme.schemes[scheme]);
    theme.activeScheme = scheme;
    await themesStore.put(theme);
  }
  themeEvents.emit("change", { type: "apply", id: themeId, scheme });
  return theme;
}

/** Apply one of the built-in schemes by key. */
export async function applyScheme(key) {
  const scheme = BUILTIN_SCHEMES[key] || BUILTIN_SCHEMES.spotify;
  settings.set("colorScheme", BUILTIN_SCHEMES[key] ? key : "spotify");
  applyColors(scheme.colors);
  themeEvents.emit("change", { type: "scheme", key });
  return scheme;
}

/* --- CSS snippets --------------------------------------------------------- */

export async function listSnippets() { return snippetsStore.all(); }

export async function installSnippet({ title, code, description = "", enabled = true, preview = "" }) {
  const record = {
    id: uid("snip"),
    title: title || "Snippet",
    code: String(code || ""),
    description,
    preview,
    enabled,
    installedAt: Date.now()
  };
  await snippetsStore.put(record);
  await applySnippets();
  themeEvents.emit("change", { type: "snippet", record });
  return record;
}

export async function setSnippetEnabled(id, enabled) {
  const rec = await snippetsStore.get(id);
  if (!rec) return null;
  rec.enabled = !!enabled;
  await snippetsStore.put(rec);
  await applySnippets();
  themeEvents.emit("change", { type: "snippet", record: rec });
  return rec;
}

export async function removeSnippet(id) {
  await snippetsStore.remove(id);
  await applySnippets();
  themeEvents.emit("change", { type: "snippet", id });
}

export async function applySnippets() {
  const all = await snippetsStore.all();
  const css = all.filter((s) => s.enabled).map((s) => `/* ${s.title} */\n${s.code}`).join("\n\n");
  styleTag(SNIPPET_STYLE_ID).textContent = css;
  return all;
}

/* --- Album-art accent ----------------------------------------------------- */

let lastArt = "";

/** Tint the player chrome with the current cover's dominant colour. */
export async function syncAccentFromArt(artUrl) {
  if (!artUrl || artUrl === lastArt) return;
  lastArt = artUrl;
  try {
    const palette = await paletteFromImage(artUrl);
    const accent = palette.VIBRANT || palette.PROMINENT;
    const rgb = hexToRgb(accent);
    if (!rgb) return;
    root.style.setProperty("--art-accent", accent);
    root.style.setProperty("--art-accent-rgb", rgbStr(rgb));
    themeEvents.emit("accent", { accent, palette });
  } catch { /* keep the previous accent */ }
}

export function resetAccent() {
  root.style.removeProperty("--art-accent");
  root.style.removeProperty("--art-accent-rgb");
  lastArt = "";
}

/* --- Boot ----------------------------------------------------------------- */

export async function initTheme() {
  const themeId = settings.get("activeThemeId");
  if (themeId) {
    try { await applyTheme(themeId); }
    catch { await applyScheme(settings.get("colorScheme") || "spotify"); }
  } else {
    await applyScheme(settings.get("colorScheme") || "spotify");
  }
  await applySnippets();
}
