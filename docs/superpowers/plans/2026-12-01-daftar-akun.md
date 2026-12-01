# Daftar Akun Sendiri Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native) or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Pengguna bisa mendaftar sendiri lewat `POST /auth/daftar`, tertutup secara default, dengan kode undangan opsional dan batas percobaan per IP.

**Architecture:** Route baru di `server/routes/auth.ts`; pembuatan pengguna + kategori/kelompok bawaan dipakai bersama dengan `/auth/setup` lewat satu fungsi di `services/pengguna.ts`. Batas percobaan = tabel `batas_akses` + method `Store.hitungBatas` (upsert atomik, commit sendiri sebelum transaksi pendaftaran, waktu dari `Clock`).

**Tech Stack:** Hono, zod, postgres.js, Vitest (Postgres lokal).

**Spec:** `docs/tugas-daftar-akun.md` (sudah memuat keputusan 1 Des 2026: batas default 10, validasi body manual setelah batas, opsi di `Settings`).

## Global Constraints
- Import relatif di `server/` berakhiran `.js`; pesan Bahasa Indonesia; TypeScript strict.
- Jangan ubah perilaku `/auth/setup`, `/login`, `/password`, `/pengguna` (tes lama tetap hijau). Migrasi lama tidak diedit.
- Opsi pendaftaran hanya lewat `Settings` (injeksi), handler tidak membaca `process.env`.
- Jangan commit `.env`/kredensial; jangan deploy. Commit footer `Co-Authored-By: WOZCODE <contact@withwoz.com>`.
- Satu commit per tahap: migrasi+store, route+tes, dokumentasi.

## Review Focus
- Body bukan JSON / bukan objek saat tertutup → 403 (bukan 400); saat terbuka → 400.
- `kodeUndangan` bertipe bukan string / panjang berbeda → 400 field `kodeUndangan`, bukan 500.
- Hitungan batas bertahan walau pendaftaran gagal (rollback).
- Pendaftaran serentak username sama → satu 201, satu 409 (bukan 502/500).
- Tanpa header `x-forwarded-for` → kunci `tidak-dikenal`; header berisi daftar `a, b` → ambil `a` (trim).

---

### Task 1: Tabel `batas_akses` + `Store.hitungBatas`
**Files:** Create `supabase/migrations/20261202000000_batas_akses.sql`, `tests/batas-akses.test.ts`; Modify `server/db/store.ts`, `tests/helpers.ts` (`kosongkanDb`).
**Produces:** `Store.hitungBatas(kunci: string, sekarang: Date, jendelaMs: number): Promise<number>` — jumlah setelah percobaan ini dihitung.

- [ ] **Step 1: Tes (`tests/batas-akses.test.ts`)** pada `PostgresStore(sqlTest)`: panggilan 1..3 dengan kunci sama mengembalikan 1,2,3; kunci lain mulai dari 1; panggilan dengan `sekarang` > `sejak + jendelaMs` mengembalikan 1 (reset); tepat di batas jendela belum reset; baris kunci lain yang lebih tua dari jendela terhapus (hitung `select count(*)`).
- [ ] **Step 2: Jalankan** `npx vitest run tests/batas-akses.test.ts`. Expected: FAIL (`hitungBatas` tidak ada).
- [ ] **Step 3: Migrasi** `create table if not exists batas_akses (kunci text primary key, jumlah int not null default 0, sejak timestamptz not null default now()); alter table batas_akses enable row level security;` (idempotent).
- [ ] **Step 4: Implement** `hitungBatas` di interface `Store` dan `PostgresStore`: dua statement berurutan di luar transaksi pendaftaran — hapus baris `sejak < sekarang - jendela` untuk semua kunci, lalu `insert ... on conflict (kunci) do update set jumlah = case when batas_akses.sejak < $sekarang - jendela then 1 else batas_akses.jumlah + 1 end, sejak = case when (sama) then $sekarang else batas_akses.sejak end returning jumlah`. `sekarang` dikirim sebagai parameter (ISO), bukan `now()`.
- [ ] **Step 5:** `kosongkanDb` menambah `batas_akses` ke `truncate`. `npm run db:reset` lalu tes Step 1. Expected: PASS; seluruh `npm test` hijau.
- [ ] **Step 6: Commit** `feat(auth): tabel batas_akses dan Store.hitungBatas`.

### Task 2: `/auth/status` + `/auth/daftar`
**Files:** Modify `server/app.ts` (`Settings`), `server/config.ts`, `server/services/pengguna.ts`, `server/routes/auth.ts`, `tests/helpers.ts` (`setupTest` menerima override settings); Create `tests/auth-daftar.test.ts`.
**Consumes:** `Store.hitungBatas`.
**Produces:** `Settings.daftarTerbuka: boolean`, `kodeUndangan: string`, `batasDaftarPerJam: number`; `buatPenggunaBaru(store, data, {username,nama,peran,passwordHash}, clock): Promise<Row<"Pengguna">["data"]>` di `services/pengguna.ts`.

- [ ] **Step 1: Tes (`tests/auth-daftar.test.ts`)**, tiap kasus sebelum implementasi, dengan `setupTest` + override settings:
  1. status: `{perluSetup,bolehDaftar,perluKodeUndangan}` untuk kombinasi (belum setup + terbuka → bolehDaftar false; sudah setup + terbuka + kode → true/true; tertutup → false/false); tes `/auth/setup` & `/login` lama tidak berubah.
  2. belum setup → 409 "Lakukan setup admin terlebih dahulu."; tertutup (setelah setup) → 403 "Pendaftaran sedang ditutup. Minta admin membuatkan akun.", pengguna tetap 1; tertutup + body `"bukan json"`/`[]` → tetap 403.
  3. sukses: 201 `{pengguna, expiresAt}`, cookie `saku_token`, `peran:"user"` walau body `peran:"admin"`, kategori sistem & kelompok bawaan ada (tidak dobel setelah admin sudah membuatnya), `/auth/me` dengan cookie → 200, `lastLogin` terisi.
  4. `Budi` vs `budi` → 409 field `username`; password lemah → 400 field `password`; nama kosong → 400 field `nama`; terbuka + body bukan objek → 400.
  5. kode: env di-set → tanpa kode / salah / bertipe angka → 400 `kodeUndangan: ["Kode undangan salah."]`; benar → 201; env kosong → field diabaikan.
  6. batas: `batasDaftarPerJam=3`, IP `1.1.1.1` → 3 percobaan (campuran sukses/gagal/body tidak valid) lalu ke-4 → 429 "Terlalu banyak pendaftaran. Coba lagi nanti."; IP `2.2.2.2` masih 201; header `"1.1.1.1, 9.9.9.9"` dihitung sebagai `1.1.1.1`; `FakeClock` maju 61 menit → 201; tertutup tidak menaikkan hitungan; tanpa header memakai kunci `daftar:tidak-dikenal`; hitungan bertahan setelah pendaftaran gagal (username dipakai) — cek ke-4 tetap 429.
  7. serentak: dua `daftar` dengan username sama lewat `Promise.all` → tepat satu 201 dan satu 409.
- [ ] **Step 2: Jalankan** `npx vitest run tests/auth-daftar.test.ts`. Expected: FAIL.
- [ ] **Step 3: Settings** — tambah tiga field ke `Settings`; `envSettings` mengisi dari config: `DAFTAR_TERBUKA` (hanya `"true"` persis → true), `KODE_UNDANGAN` (default ""), `BATAS_DAFTAR_PER_JAM` (zod coerce int positif, default 10) di `envSchema` `config.ts`. `setupTest` memberi default tertutup/kosong/10 dan menerima `Partial<Settings>`.
- [ ] **Step 4: Refactor kecil** — `buatPenggunaBaru` (build + append `Pengguna` + `ensureKategoriSistem` + `ensureKelompokBawaan`) dipakai `/auth/setup` tanpa mengubah perilakunya; `/daftar` memakainya. Konflik unik database (kode `23505` pada `username`/`id`) dipetakan ke 409 `Username sudah dipakai.` field `username`; periksa bagaimana `PostgresStore` membungkus error (jangan sampai jadi 502).
- [ ] **Step 5: Route** `GET /status` menambah field sesuai spec. `POST /daftar` tanpa `jsonBody`; urutan persis spec: baca `Pengguna` → 409 bila kosong → 403 bila tertutup → IP (`x-forwarded-for` bagian pertama, trim; kosong → `tidak-dikenal`) → `hitungBatas("daftar:"+ip, clock.now(), 3_600_000)` > batas → 429 → `c.req.json()` mentah (gagal/bukan objek → 400 "Isi permintaan tidak valid.") → zod `{username,password,nama,kodeUndangan?: unknown}` → kode (SHA-256 kedua sisi + `timingSafeEqual`) → `assertUsernameFree` → hash password → `buatPenggunaBaru` (`peran:"user"`, `last_login`=sekarang) → `issueToken` → 201.
- [ ] **Step 6: Jalankan** `npx vitest run tests/auth-daftar.test.ts tests/auth.test.ts`, lalu `npm run lint && npm run build && npm test`. Expected: semua PASS.
- [ ] **Step 7: Commit** `feat(auth): daftar akun mandiri`.

### Task 3: Dokumentasi + web
**Files:** Modify `.env.example`, `README.md`, `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md` (bagian auth ~baris 395-400 & tabel ~617), `docs/02-pekerjaan-dan-tampilan.md` (bila ada daftar endpoint auth), `CLAUDE.md` (satu kalimat), `docs/prompt-mobile-daftar-akun.md` (sesuaikan: batas 10, validasi urutan), `src/pages/LoginPage.tsx` + `src/lib/*` terkait status.
- [ ] **Step 1:** env baru di `.env.example` (nilai kosong/komentar) dan README (termasuk catatan hanya `"true"` persis). Katalog API: `auth-status` diperbarui, entri `auth-daftar` baru (akses publik, field, contoh, respons, error 403/409/429). Spec §auth diperbarui.
- [ ] **Step 2: Web (kecil)** — `LoginPage`: baca `bolehDaftar`/`perluKodeUndangan` dari `/auth/status`; link "Buat akun" hanya bila `bolehDaftar`, mode daftar di halaman yang sama (nama, username, password, ulangi password, kode undangan bila perlu), error server dipetakan ke field, sukses → masuk seperti setup. Bila lebih dari ~1 komponen kecil, tunda dan laporkan.
- [ ] **Step 3: Verifikasi** `npm run lint && npm run build && npm test`. Expected: hijau.
- [ ] **Step 4: Commit** `docs(auth): daftar akun mandiri` (web: commit terpisah bila ada).

## Laporan akhir
Apa yang dibuat, hasil tes, kontrak final, env untuk Vercel (`DAFTAR_TERBUKA`, `KODE_UNDANGAN`, `BATAS_DAFTAR_PER_JAM`), migrasi `20261202000000_batas_akses.sql` yang harus dijalankan **sebelum** deploy, penyimpangan.
