/* Spicefy — offline demo catalogue.

   Everything here is invented, with procedurally generated artwork, so the
   whole client (and every installed extension) can be exercised with no
   Spotify account and no network. */

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministic gradient cover as a data: URI (works with no network). */
export function cover(seed, label = "", size = 640) {
  const h = hash(seed);
  const hue1 = h % 360;
  const hue2 = (hue1 + 40 + (h % 90)) % 360;
  const initials = (label || seed)
    .split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase();
  const rot = h % 180;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">
<defs><linearGradient id="g" gradientTransform="rotate(${rot} .5 .5)">
<stop offset="0" stop-color="hsl(${hue1} 62% 46%)"/><stop offset="1" stop-color="hsl(${hue2} 58% 22%)"/>
</linearGradient></defs>
<rect width="${size}" height="${size}" fill="url(#g)"/>
<circle cx="${size * 0.74}" cy="${size * 0.26}" r="${size * 0.22}" fill="hsl(${hue2} 70% 60%)" opacity=".28"/>
<circle cx="${size * 0.2}" cy="${size * 0.82}" r="${size * 0.3}" fill="hsl(${hue1} 80% 70%)" opacity=".18"/>
<text x="50%" y="54%" text-anchor="middle" font-family="system-ui,sans-serif" font-size="${size * 0.3}" font-weight="800" fill="rgba(255,255,255,.88)">${initials}</text>
</svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

const img = (seed, label) => [{ url: cover(seed, label), width: 640, height: 640 }];

const mkArtist = (name) => ({
  id: "a" + hash(name).toString(36).slice(0, 10),
  uri: "spotify:artist:" + hash(name).toString(36).padEnd(22, "0").slice(0, 22),
  name,
  type: "artist",
  images: img("artist:" + name, name),
  genres: ["demo"],
  followers: { total: 1000 + (hash(name) % 900000) }
});

const ARTISTS = [
  "Kafka Hijau", "Nocturne Rakyat", "Laut Tenang", "Vermilion Tape",
  "Sunda Static", "Pulau Kecil", "Mesin Waktu", "Aster & Ember"
].map(mkArtist);

function mkAlbum(name, artist, year, trackTitles) {
  const id = "al" + hash(name).toString(36).slice(0, 10);
  const album = {
    id,
    uri: "spotify:album:" + hash("album" + name).toString(36).padEnd(22, "0").slice(0, 22),
    name,
    type: "album",
    album_type: trackTitles.length > 3 ? "album" : "single",
    release_date: `${year}-0${1 + (hash(name) % 9)}-1${hash(name) % 9}`,
    images: img("album:" + name, name),
    artists: [{ id: artist.id, uri: artist.uri, name: artist.name, type: "artist" }],
    total_tracks: trackTitles.length
  };
  album.tracks = trackTitles.map((title, i) => ({
    id: "t" + hash(name + title).toString(36).slice(0, 12),
    uri: "spotify:track:" + hash("track" + name + title).toString(36).padEnd(22, "0").slice(0, 22),
    name: title,
    type: "track",
    track_number: i + 1,
    disc_number: 1,
    explicit: false,
    duration_ms: 132000 + (hash(title) % 168000),
    popularity: 20 + (hash(title) % 70),
    artists: album.artists,
    album: { ...album, tracks: undefined },
    is_playable: true,
    preview_url: null
  }));
  return album;
}

export const ALBUMS = [
  mkAlbum("Kabut Pagi", ARTISTS[0], 2024, ["Kabut Pagi", "Jalan Setapak", "Seberang Kota", "Lampu Jalan", "Pulang"]),
  mkAlbum("Sinyal Malam", ARTISTS[1], 2023, ["Sinyal Malam", "Radio Tua", "Antena", "Gelombang Pendek"]),
  mkAlbum("Arus Balik", ARTISTS[2], 2025, ["Arus Balik", "Pasang Surut", "Dermaga", "Angin Timur", "Karang"]),
  mkAlbum("Pita Merah", ARTISTS[3], 2022, ["Pita Merah", "Kaset Kosong", "Rewind", "Noise Floor"]),
  mkAlbum("Statik", ARTISTS[4], 2024, ["Statik", "Frekuensi", "Derau"]),
  mkAlbum("Pulau Kecil", ARTISTS[5], 2021, ["Pulau Kecil", "Teluk", "Batu Karang", "Senja di Dermaga"]),
  mkAlbum("Mesin Waktu", ARTISTS[6], 2025, ["Mesin Waktu", "Detik", "Jarum Jam", "Putar Balik", "Besok Lusa"]),
  mkAlbum("Ember", ARTISTS[7], 2023, ["Ember", "Bara", "Asap Tipis", "Abu"])
];

export const TRACKS = ALBUMS.flatMap((a) => a.tracks);

function mkPlaylist(name, description, trackList) {
  const id = "p" + hash(name).toString(36).slice(0, 10);
  return {
    id,
    uri: "spotify:playlist:" + hash("pl" + name).toString(36).padEnd(22, "0").slice(0, 22),
    name,
    type: "playlist",
    description,
    images: img("playlist:" + name, name),
    owner: { display_name: "Spicefy Demo", id: "spicefy" },
    public: false,
    collaborative: false,
    tracks: { total: trackList.length, items: trackList.map((t) => ({ added_at: new Date().toISOString(), track: t })) }
  };
}

export const PLAYLISTS = [
  mkPlaylist("Fokus Malam", "Loop tenang untuk kerja larut.", TRACKS.filter((_, i) => i % 3 === 0)),
  mkPlaylist("Perjalanan Pagi", "Set ringan buat berangkat.", TRACKS.filter((_, i) => i % 4 === 1)),
  mkPlaylist("Arsip Kaset", "Rekaman lama yang diputar ulang.", TRACKS.filter((_, i) => i % 5 === 2)),
  mkPlaylist("Uji Ekstensi", "Playlist bahan uji untuk ekstensi Spicetify.", TRACKS.slice(0, 12))
];

export const USER = {
  id: "spicefy-demo",
  uri: "spotify:user:spicefy-demo",
  display_name: "Mode Demo",
  email: "demo@localhost",
  product: "demo",
  images: [{ url: cover("user:demo", "Demo"), width: 300, height: 300 }],
  followers: { total: 0 }
};

export const DEVICES = [
  { id: "demo-device", is_active: true, is_private_session: false, is_restricted: false, name: "Spicefy (Demo)", type: "Smartphone", volume_percent: 70, supports_volume: true }
];

export const RECENT = TRACKS.slice(0, 10).map((t) => ({ track: t, played_at: new Date(Date.now() - hash(t.name) % 864e5).toISOString() }));

export function search(query) {
  const q = String(query || "").toLowerCase().trim();
  const match = (s) => String(s || "").toLowerCase().includes(q);
  if (!q) return { tracks: { items: [] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } };
  return {
    tracks: { items: TRACKS.filter((t) => match(t.name) || t.artists.some((a) => match(a.name))).slice(0, 20) },
    artists: { items: ARTISTS.filter((a) => match(a.name)).slice(0, 10) },
    albums: { items: ALBUMS.filter((a) => match(a.name) || a.artists.some((x) => match(x.name))).slice(0, 10) },
    playlists: { items: PLAYLISTS.filter((p) => match(p.name) || match(p.description)).slice(0, 10) }
  };
}

export const byUri = (uri) =>
  TRACKS.find((t) => t.uri === uri) ||
  ALBUMS.find((a) => a.uri === uri) ||
  ARTISTS.find((a) => a.uri === uri) ||
  PLAYLISTS.find((p) => p.uri === uri) ||
  null;

export { ARTISTS };
