# Spicefy

Client Spotify mobile (PWA) dengan **runtime kompatibel Spicetify** di dalamnya.
Ekstensi `.js`, tema (`user.css` + `color.ini`), dan snippet CSS dari **Spicetify
Marketplace** bisa dipasang dan dijalankan langsung di HP.

---

## Baca ini dulu: apa yang mungkin dan tidak

**Spicetify tidak bisa dipasang ke aplikasi Spotify mobile resmi.** Spicetify
bekerja dengan menambal `xpui.spa` — UI klien desktop Spotify yang kebetulan
berbasis web (HTML/CSS/JS). Aplikasi Spotify Android dan iOS adalah aplikasi
native; tidak ada `xpui` untuk ditambal, dan tidak ada mekanisme ekstensi di
dalamnya. Tidak ada cara resmi maupun tidak resmi yang didukung untuk itu.

Spicefy mengambil jalan lain: **ia adalah client-nya sendiri.** Ia memakai
Spotify Web API resmi dengan akun dan Client ID milikmu, lalu menyediakan objek
global `Spicetify` dengan bentuk yang sama seperti di desktop — sehingga ekstensi
Spicetify yang tidak dimodifikasi bisa berjalan di dalamnya.

Spicefy **tidak** menambal, membongkar, atau memodifikasi aplikasi Spotify mana
pun, dan **tidak** melewati batasan akun. Kontrol pemutaran lewat Web API
memang hanya tersedia untuk akun Premium — itu aturan Spotify, bukan sesuatu
yang bisa atau akan diakali di sini.

---

## Mulai cepat

### 1. Jalankan

Tidak ada langkah build. Berkas statis biasa.

```bash
cd spicefy-mobile
python3 -m http.server 8080
```

Buka `http://127.0.0.1:8080` (pakai IP loopback, bukan `localhost` — lihat catatan
di langkah 3). Aplikasi langsung jalan dalam **mode demo**:
katalog contoh offline, pemutar simulasi, dan runtime Spicetify yang berfungsi
penuh — tanpa akun, tanpa jaringan.

### 2. Host agar bisa dipakai di HP

**Tidak perlu perangkat sendiri dan tidak ada server yang berjalan.** Spicefy
tidak punya backend: tidak ada Node, tidak ada database, tidak ada proses yang
harus hidup. Yang dibutuhkan hanya tempat menaruh berkas statis di origin HTTPS
yang tetap, karena login Spotify mensyaratkan itu. Token, ekstensi, tema, dan
pengaturan semuanya tersimpan di browser HP-mu, bukan di host.

Artinya hosting gratis sudah cukup, dan tetap hidup walau semua perangkatmu
mati.

**Vercel** (disertakan `vercel.json`):

```bash
npx vercel --prod
```

> Wajib pakai `--prod`. Tanpa flag itu Vercel membuat *preview deployment*
> dengan URL acak yang berubah setiap deploy (`spicefy-k3j9x2.vercel.app`),
> sehingga tidak akan pernah cocok dengan redirect URI yang terdaftar di
> Spotify dan login selalu gagal. Hanya domain produksi
> (`spicefy.vercel.app`) yang stabil.

Alternatif lain:

```bash
npx netlify deploy --prod --dir .
```

Atau GitHub Pages: push isi folder ini ke sebuah repo, lalu aktifkan Pages di
Settings → Pages → Deploy from branch. Catatan: Pages melayani repo di
sub-path (`https://nama.github.io/spicefy/`), jadi redirect URI-nya ikut
menyertakan nama repo — sedangkan di Vercel situsnya di root.

Self-host di perangkat sendiri (PC di rumah, Termux di HP) juga bisa, tapi
justru lebih repot: perangkatnya harus selalu menyala, dan karena Spotify
menolak redirect URI HTTP non-loopback kamu masih perlu tunnel HTTPS
(`cloudflared`, `ngrok`) atau sertifikat sendiri. Hosting statis gratis
menghindari semua itu.

### 3. Hubungkan akun Spotify

1. Buka <https://developer.spotify.com/dashboard> → **Create app**.
2. Centang **Web API** dan **Web Playback SDK**.
3. Di **Redirect URIs**, tempel persis URL yang ditampilkan Spicefy di
   **Pengaturan → Akun Spotify → Redirect URI** (contoh:
   `https://spicefy.vercel.app/`). Harus sama persis, termasuk garis miring.

   Spotify hanya menerima redirect URI `https://…`, dengan satu pengecualian
   untuk pengembangan lokal: alamat loopback `http://127.0.0.1:<port>`.
   `http://localhost:<port>` ditolak. Karena itu langkah 1 memakai
   `http://127.0.0.1:8080`.
4. Salin **Client ID** ke Pengaturan di Spicefy, lalu tekan **Hubungkan akun Spotify**.

Token disimpan hanya di perangkat ini (`localStorage`) dan di-refresh otomatis.
Tidak ada server perantara; PKCE dipakai sehingga tidak ada client secret.

### 4. Pasang sebagai aplikasi

- **Android (Chrome):** menu ⋮ → *Add to Home screen*.
- **iOS (Safari):** tombol Bagikan → *Add to Home Screen*.

Service worker meng-cache shell aplikasi, jadi Spicefy tetap terbuka saat
offline. Strateginya *stale-while-revalidate*: aplikasi dibuka dari cache
(instan), lalu berkasnya disegarkan di latar belakang — jadi setelah kamu
deploy ulang, versi baru aktif pada pembukaan berikutnya tanpa perlu
menghapus data situs.

---

## Memasang ekstensi dan tema

Tab **Marketplace** memakai sumber yang sama persis dengan Marketplace Spicetify asli:

| Sumber | Dipakai untuk |
| --- | --- |
| GitHub repo search `topic:spicetify-extensions` | daftar ekstensi |
| GitHub repo search `topic:spicetify-themes` | daftar tema |
| `manifest.json` di root repo (via `raw.githubusercontent.com`) | metadata, `main`, `usercss`, `schemes` |
| `spicetify/marketplace` → `resources/snippets.json` | snippet CSS |
| `spicetify/marketplace` → `resources/blacklist.json` | repo yang disaring |

Tiga cara memasang:

1. **Marketplace** — telusuri, lalu tekan Pasang.
2. **Dari URL** — tautan `raw.githubusercontent.com`, tautan `blob` GitHub,
   jsDelivr, URL `.js`/`.css` langsung, atau `owner/repo`.
3. **Tempel kode** — tempel JavaScript atau CSS apa pun. Cara ini jalan bahkan
   tanpa jaringan sama sekali.

Sebelum sebuah ekstensi dijalankan, Spicefy menampilkan **analisis statis**
kodenya: apakah ia mengakses jaringan, membaca token Spotify, memakai
`eval`/`new Function`, dan **API Spicetify mana yang kemungkinan tidak jalan di
sini**. Kamu juga bisa membaca kode sumbernya langsung di dialog itu.

Batas rate GitHub tanpa token adalah 10 pencarian/menit. Isi GitHub token
(scope publik saja) di Pengaturan untuk menaikkannya ke 30/menit.

---

## Tema: integrasi yang sebenarnya, bukan kosmetik

Seluruh antarmuka Spicefy ditulis di atas variabel CSS `--spice-*` — variabel
yang sama yang dipakai tema Spicetify. Konsekuensinya: **`color.ini` apa pun
langsung mengubah seluruh aplikasi**, bukan sekadar kotak pratinjau.

- `color.ini` di-parse dengan aturan yang sama seperti Marketplace asli,
  termasuk melewati baris `xrdb` dan komentar `;`.
- Kunci yang tidak diisi tema diisi balik dari skema Spotify, jadi `color.ini`
  yang tidak lengkap tidak pernah menghasilkan teks yang tak terbaca.
- `user.css` ikut disuntikkan. Perlu jujur: sebagian besar `user.css` tema
  Spicetify menyasar nama kelas internal klien desktop (`.main-trackList-row`
  dan sejenisnya) yang tidak ada di sini, jadi **skema warna yang bekerja
  paling kuat**, sementara CSS-nya hanya berlaku untuk yang kebetulan cocok.
- Sembilan skema bawaan tersedia offline: Spotify, Dracula, Catppuccin Mocha,
  Nord, Rosé Pine, Gruvbox, Tokyo Night, Sunset, Terang.
- Warna aksen pemutar diambil dari sampul album yang sedang diputar
  (kuantisasi histogram di `<canvas>`).

---

## Kompatibilitas: angka yang sebenarnya

Spicefy diaudit secara statis terhadap **40 entri ekstensi dari 24 repo
Spicetify paling populer di GitHub**, dengan mencocokkan setiap referensi
`Spicetify.*` di kodenya terhadap permukaan API yang disediakan runtime ini:

```
Ekstensi dianalisis: 40
  semua API yang dirujuk tersedia          : 31
  tersedia, tapi memakai internal desktop  :  4
  merujuk API yang tidak ada di runtime    :  5
```

Lima yang tersisa: dua butuh React (berhasil di browser sungguhan — CDN React
diblokir di lingkungan uji), dua adalah ekstensi pemblokir iklan yang memakai
`Platform.AdManagers` / `RemoteConfigResolver` (**sengaja tidak diimplementasikan**),
dan satu adalah positif palsu alat audit.

### Berfungsi penuh

`Player` (data, kontrol, `addEventListener` untuk `songchange` / `onplaypause` /
`onprogress`, volume, shuffle, repeat, heart) · `URI` (parse, `Type`, seluruh
keluarga `is*`) · `Menu.Item` / `SubMenu` · `ContextMenu.Item` / `SubMenu` ·
`Topbar.Button` · `Playbar.Button` / `Widget` · `PopupModal` ·
`showNotification` · `Snackbar` · `LocalStorage` (di-namespace per ekstensi) ·
`Platform.Session` / `UserAPI` / `LibraryAPI` / `PlaylistAPI` / `RootlistAPI` /
`ClipboardAPI` · `Queue` · `Events` · `SVGIcons` · `Config` · `AppTitle` ·
`addToQueue` · `classnames`

### Berfungsi sebagian

| API | Perbedaannya |
| --- | --- |
| `CosmosAsync` | `https://api.spotify.com` diteruskan ke Web API; beberapa endpoint `sp://core-collection` dipetakan; `hm://` / `wg://` gagal dengan pesan yang menyebut endpoint-nya |
| `Platform.History` | Rute diteruskan ke router Spicefy; rute kustom memunculkan notifikasi, bukan halaman |
| `React` / `ReactDOM` | React 18 asli dari CDN, tapi `ReactComponent` hanya pengganti sederhana — tampilannya berbeda dari desktop |
| `colorExtractor` | Dihitung dari sampul di `<canvas>`, bukan layanan warna Spotify |
| `Keyboard` / `Mousetrap` | Butuh keyboard fisik; `Mousetrap` hanya kombinasi dasar |
| `Tippy` | Diganti atribut `title` bawaan browser |

### Tidak tersedia

`GraphQL` · `BridgeAPI` · `LiveAPI` · `CosmosAPI` · `Platform.AdManagers` ·
`Platform.UpdateAPI` · `getAudioData` (Spotify membatasi endpoint
`audio-features` / `audio-analysis` untuk aplikasi yang dibuat setelah
November 2024)

Semua ini adalah internal klien desktop Spotify yang tidak punya padanan di web
publik. Runtime melaporkannya dengan jelas, bukan gagal diam-diam.

**Lihat sendiri:** pasang ekstensi bawaan **Uji Kompatibilitas**, lalu buka
**Pengaturan → Konsol Spicetify**. Setiap panggilan API yang benar-benar terjadi
dicatat sebagai `ok`, `partial`, atau `missing`, lengkap dengan nama ekstensi
yang memanggilnya.

---

## Keamanan

Ekstensi berjalan dengan **hak akses penuh di halaman ini** — persis seperti
ekstensi Spicetify di desktop. Sebuah ekstensi bisa membaca token akses Spotify
kamu, mengubah apa pun di layar, dan mengirim data ke mana pun.

- Pasang hanya dari sumber yang kamu percaya.
- Baca analisis statis dan kode sumbernya di dialog pemasangan.
- Token Spotify dan GitHub **tidak** disertakan saat mengekspor konfigurasi.
- Setiap ekstensi mendapat ruang `localStorage` sendiri, jadi tidak bisa
  menimpa kunci ekstensi lain atau pengaturan aplikasi.

Catatan jujur soal menonaktifkan: JavaScript tidak bisa benar-benar dilepas
setelah dijalankan. Mematikan ekstensi akan menghapus tombol dan menu yang ia
daftarkan, tapi timer atau listener yang terlanjur ia pasang baru benar-benar
hilang setelah aplikasi dimuat ulang. Spicefy mengatakan ini di antarmukanya.

---

## Mode pemutaran

| Mode | Kapan aktif | Yang terjadi |
| --- | --- | --- |
| `demo` | belum login | Pemutar simulasi atas katalog contoh. Tanpa audio. Semua event (`songchange`, `onprogress`) tetap terpicu, jadi ekstensi bisa diuji penuh. |
| `connect` | login, di HP | Mengendalikan perangkat Spotify lain lewat Web API. Buka Spotify di HP/desktop/speaker, lalu pilih perangkat. |
| `sdk` | login, Premium, browser desktop | Browser ini menjadi perangkat Spotify Connect lewat Web Playback SDK dan memutar audio sendiri. |

Spotify **tidak mendukung Web Playback SDK di browser mobile** — itu batasan
dari Spotify. Karena itu di HP, Spicefy memakai mode `connect`: ia mengendalikan
pemutaran, bukan memutarnya sendiri.

---

## Struktur project

```
index.html            Shell: topbar, view, dock, sheet Sedang Diputar, host overlay
manifest.webmanifest  Metadata PWA
sw.js                 Service worker (cache shell)
css/base.css          Kontrak variabel --spice-*, reset, token
css/app.css           Komponen dan layout
js/app.js             Bootstrap: tema → auth → runtime → pemutar → UI → ekstensi
js/spicetify.js       Runtime kompatibel Spicetify + log kompatibilitas
js/extensions.js      Pemasangan, analisis statis, eksekusi, atribusi error
js/marketplace.js     Client Spicetify Marketplace (GitHub)
js/theme.js           Parser color.ini, skema, user.css, snippet, aksen sampul
js/player.js          Abstraksi pemutar: demo / connect / sdk
js/api.js             Spotify Web API + OAuth PKCE
js/ui.js              Router, view, overlay, permukaan injeksi ekstensi
js/bundled.js         Lima ekstensi contoh (tanpa jaringan)
js/demo.js            Katalog demo + sampul yang dibuat secara prosedural
js/icons.js           Set ikon; juga dipakai sebagai Spicetify.SVGIcons
js/store.js           IndexedDB + pengaturan + ekspor/impor
js/util.js            Helper bersama
```

---

## Menulis ekstensi sendiri

Pakai API Spicetify biasa. Boilerplate yang sama dengan ekstensi Marketplace:

```js
(function myExtension() {
  if (!Spicetify?.Player?.data) {
    setTimeout(myExtension, 300);
    return;
  }

  new Spicetify.Topbar.Button("Halo", "heart", () => {
    const { item } = Spicetify.Player.data;
    Spicetify.showNotification(`Sedang diputar: ${item.name}`);
  });

  Spicetify.Player.addEventListener("songchange", () => {
    console.log("lagu berganti:", Spicetify.Player.data.item.name);
  });
})();
```

Tempel lewat **Marketplace → Tempel kode**. Ekstensi langsung berjalan; error
runtime-nya diatribusikan ke namanya di Konsol Spicetify.

Ekstensi yang kamu tulis di sini berjalan apa adanya di Spicetify desktop juga,
selama kamu hanya memakai API yang ditandai "Berfungsi penuh" di atas.

---

## Lisensi dan afiliasi

Spicefy bukan produk Spotify maupun Spicetify, dan tidak berafiliasi dengan
keduanya. Ia adalah client pihak ketiga yang memakai Spotify Web API resmi.
Spotify adalah merek dagang Spotify AB. Nama Spicetify dipakai hanya untuk
menerangkan kompatibilitas API.
