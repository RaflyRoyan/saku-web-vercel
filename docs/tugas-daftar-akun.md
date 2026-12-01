# Tugas: daftar akun sendiri (tanpa admin)

Repo: D:\code\saku-web-vercel (Hono di Vercel, data di Postgres/Supabase).
Baca dulu `server/routes/auth.ts` (terutama `/status`, `/setup`, `/login`), `server/services/pengguna.ts`, `server/routes/pengguna.ts`, `server/auth/token.ts`, dan tes auth yang ada sebelum mengubah apa pun.

## Latar
- Sekarang akun hanya bisa dibuat dengan dua cara:
  - `POST /auth/setup`: pengguna pertama, dan dia jadi admin.
  - `POST /pengguna`: dibuat oleh admin di "Kelola pengguna".
- Ganti password sudah ada (`PUT /auth/password`) dan tidak termasuk tugas ini.
- Tambahkan pendaftaran mandiri dari layar Login.
- Aplikasi ini untuk keluarga atau kenalan, bukan publik. Karena itu pendaftaran **tertutup secara default** dan dibuka lewat env.

## Kontrak API

### GET /auth/status (tambah field, tetap kompatibel)
`{ perluSetup: boolean, bolehDaftar: boolean, perluKodeUndangan: boolean }`
- `bolehDaftar` = `DAFTAR_TERBUKA === "true"` dan `perluSetup === false`. Sebelum setup, yang berlaku tetap alur setup admin.
- `perluKodeUndangan` = `bolehDaftar` dan env `KODE_UNDANGAN` tidak kosong.
- Field lama `perluSetup` tidak berubah. Mobile versi lama hanya membaca field ini.

### POST /auth/daftar (publik, tanpa cookie)
Body: `{ username, password, nama, kodeUndangan? }`. Validasi memakai schema yang sudah ada: `usernameSchema`, `passwordSchema`, `namaSchema`.

Validasi body **tidak** lewat `jsonBody(zod)` di route ini: handler membaca JSON mentah (body bukan JSON/objek → 400) dan memvalidasi dengan schema di atas **setelah langkah 3**, supaya tertutup selalu 403 dan percobaan dengan body tidak valid tetap dihitung ke batas.

Urutan pemeriksaan:
1. Belum ada pengguna sama sekali: 409 "Lakukan setup admin terlebih dahulu.".
2. `DAFTAR_TERBUKA` bukan `"true"`: 403 "Pendaftaran sedang ditutup. Minta admin membuatkan akun.".
3. Batas percobaan terlampaui: 429 "Terlalu banyak pendaftaran. Coba lagi nanti.". Lihat bagian Batas percobaan.
4. Validasi body dengan `usernameSchema`, `passwordSchema`, `namaSchema` (error per field, 400).
5. `KODE_UNDANGAN` di-set dan `kodeUndangan` salah: 400 dengan error `kodeUndangan: ["Kode undangan salah."]`. Bandingkan hash SHA-256 kedua nilai dengan `timingSafeEqual` (panjang buffer sama, tidak melempar `RangeError`).
6. Username sudah dipakai: pakai `assertUsernameFree`, sehingga status dan pesannya sama dengan `POST /pengguna`. Error dipetakan ke field `username`. Bentrok unik di database karena dua pendaftaran serentak juga dijadikan 409 yang sama, bukan 502.
7. Hash password (PBKDF2) baru dijalankan di sini, setelah semua pemeriksaan murah lolos.
8. Buat pengguna:
   - `peran: "user"`, dan peran tidak pernah diambil dari body;
   - `aktif: true`, `last_login` = sekarang, `created_by` = id dirinya sendiri (sama seperti setup);
   - panggil `ensureKategoriSistem` dan `ensureKelompokBawaan` seperti di `/auth/setup`.
9. `issueToken` (cookie `saku_token`), lalu balas `201 { pengguna, expiresAt }`. Bentuknya sama dengan `/auth/setup`, supaya client bisa langsung masuk.

Path ini tetap kena guard CSRF `X-Requested-With` seperti POST lain. Pastikan path ini tidak masuk daftar yang wajib login.

### Batas percobaan (wajib, karena endpoint publik)
- Kunci per IP: header `x-forwarded-for`, ambil bagian pertama. Di Vercel header ini diisi oleh platform.
- Maksimal 10 percobaan per IP dalam 1 jam, dihitung dari semua hasil, sukses maupun gagal (termasuk body tidak valid). Percobaan saat pendaftaran tertutup/belum setup tidak dihitung (ditolak sebelum langkah 3). Simpan di Postgres, karena Vercel tidak punya memori bersama.
- Tanpa header IP (dev lokal, tes): kunci `daftar:tidak-dikenal`.
- Penghitungan jalan di query terpisah yang langsung commit, **sebelum** transaksi pembuatan pengguna, supaya rollback tidak menghapus hitungan.
- Waktu memakai `Clock` aplikasi (dikirim sebagai parameter), bukan `now()` SQL, supaya bisa diuji dengan clock palsu.
- Karena `Store` bekerja lewat `SCHEMA` (tanpa `user_id`/`no` di tabel ini), tambahkan method khusus `hitungBatas(kunci: string, sekarang: Date, jendelaMs: number): Promise<number>` di `Store` + `PostgresStore` (mengembalikan jumlah setelah dihitung). Baris yang lebih tua dari jendela dihapus secara oportunistik. `kosongkanDb` di tes juga mengosongkan tabel ini. Usulan tabel:
  ```sql
  create table if not exists batas_akses (
    kunci text primary key,          -- 'daftar:<ip>'
    jumlah int not null default 0,
    sejak timestamptz not null default now()
  );
  alter table batas_akses enable row level security;
  ```
- Kalau `now - sejak > 1 jam`, reset ke 1. Upsert dibuat atomik dalam satu query `insert ... on conflict do update ... returning jumlah`.
- Kalau `BATAS_DAFTAR_PER_JAM` di-set, pakai nilai itu (default 10).

### Env baru
Tambahkan ke `.env.example` dan README, tanpa nilai asli:
- `DAFTAR_TERBUKA`: default kosong, yang berarti pendaftaran ditutup.
- `KODE_UNDANGAN`: opsional.
- `BATAS_DAFTAR_PER_JAM`: opsional, default 10.
- Ketiganya masuk `Settings` (`server/app.ts`, diisi dari env di `envSettings`/`config.ts`) yang bisa diinjeksi lewat `createApp({ settings })`. Handler tidak membaca `process.env`, dan tes tidak mengubah env global. Hanya nilai persis `"true"` yang membuka pendaftaran (`TRUE`, `1` = tertutup); catat di README.

## Yang perlu diperbarui
- `server/routes/auth.ts`: route `/daftar` dan field baru di `/status`.
- `server/services/pengguna.ts`: kalau perlu, fungsi bersama "buat pengguna + kategori/kelompok bawaan" supaya setup dan daftar tidak menduplikasi kode.
- Migrasi `supabase/migrations/<timestamp>_batas_akses.sql`.
- `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md` (bagian auth), dan `docs/02-pekerjaan-dan-tampilan.md` kalau ada daftar endpoint di sana.
- Web (opsional, kerjakan kalau kecil): link "Buat akun" di halaman login, hanya tampil kalau `bolehDaftar`.

## Tes (vitest)
- Tertutup (env kosong): 403, dan tidak ada pengguna baru.
- Belum setup: 409.
- Sukses:
  - 201, cookie di-set, `peran` = `user` walau body mengirim `peran: "admin"`;
  - kategori sistem dan kelompok bawaan terbentuk;
  - `/auth/me` dengan cookie itu berhasil.
- Username dipakai (case-insensitive, `Budi` vs `budi`): error di field `username`.
- Password lemah dan nama kosong: error di field masing-masing.
- Kode undangan: wajib kalau env di-set, salah menghasilkan 400 di field `kodeUndangan`, benar berhasil. Tanpa env, field ini diabaikan.
- Batas percobaan:
  - percobaan ke-11 dari IP yang sama dalam 1 jam menghasilkan 429 (dengan `BATAS_DAFTAR_PER_JAM` di Settings tes, pakai nilai kecil);
  - body tidak valid ikut dihitung; tertutup tidak dihitung;
  - hitungan bertahan walau pendaftaran gagal (rollback);
  - tanpa header IP memakai kunci `tidak-dikenal`;
  - dua pendaftaran serentak dengan username sama: satu 201, satu 409;
  - IP lain tetap bisa;
  - lewat 1 jam (clock palsu) bisa lagi.
- `/auth/status` mengembalikan `bolehDaftar` dan `perluKodeUndangan` sesuai env. `perluSetup` tetap.
- Tes setup dan login yang lama tetap hijau.

## Aturan
- Jangan ubah perilaku `/auth/setup`, `/auth/login`, `/auth/password`, `/pengguna`.
- Jangan commit `.env` atau kredensial. Jangan deploy tanpa konfirmasi saya.
- Satu commit kecil per tahap: migrasi, route + tes, dokumentasi.
- Footer commit: `Co-Authored-By: WOZCODE <contact@withwoz.com>`.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
- `docs/prompt-mobile-daftar-akun.md` sudah ada. Kalau kontrak final berbeda dari dokumen ini, perbarui file itu dan sebutkan bedanya.

## Laporan akhir
Berisi: apa yang dibuat, hasil tes, kontrak final, env yang perlu diisi di Vercel, migrasi yang harus dijalankan, dan hal yang menyimpang dari dokumen ini.
