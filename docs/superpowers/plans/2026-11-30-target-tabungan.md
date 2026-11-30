# Target Tabungan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pengguna membuat target tabungan pada satu akun, mengarahkan setor/tarik ke target, dan server menurunkan progres, status, dan saran setor per bulan.

**Architecture:** Tabel baru `target_tabungan` + kolom `target_id` di `tabungan`. Rumus di fungsi murni `server/services/target-tabungan.ts` (gaya `utang-hitung.ts`). Progres tidak disimpan: diturunkan dari baris `Tabungan` ber-`target_id`. Setor/tarik lama dan setor tutup periode tetap berjalan; hanya menambah `targetId` opsional.

**Tech Stack:** Hono, zod, postgres.js, Vitest ke Postgres lokal (`npm run db:start`).

**Spec:** `docs/superpowers/specs/2026-11-30-target-tabungan-design.md`

## Global Constraints
- Hanya API + database. Tanpa UI web, tanpa kode mobile. Perubahan endpoint lama hanya aditif (field/param baru, bukan ubah bentuk).
- TDD: tes ditulis dan dilihat gagal dulu. Commit per task. Perubahan struktur DB = file migrasi baru, jangan edit migrasi lama.
- Import relatif di `server/` berakhiran `.js`. TypeScript strict. Pesan error Bahasa Indonesia.
- Uang bilangan bulat; `nominalTarget` maks `1_000_000_000_000` (sama dengan nominal tabungan).
- Kode error: validasi field = 400 (`validationError`), aturan bisnis = 422 (`AppError(422, …)`), id milik pengguna lain = 404 (`findOwned`), konflik keadaan = 409. Referensi `targetId`/`akunId` di body yang tidak valid = 400 (field `targetId`), sedangkan id di path = 404.
- Waktu: hari ini lewat `todayWib(c.var.clock)`; tes memakai `FakeClock` dari `tests/helpers.ts`.
- File CRLF, Windows: jangan pakai heredoc bash dengan backtick/kutip; pakai Write/Edit.
- Setelah tiap task: `npx vitest run <file>`; sebelum selesai: `npm run lint && npm run build && npm test`.

## Review Focus
Input/kondisi yang tidak otomatis tercakup tes dasar, urut paling mungkin menggigit:
1. Hitung ulang setor periode tertutup (`rencanaSetorTerdampak`) harus mempertahankan `target_id` baris setor yang sudah dipindah ke target → tes di Task 3.
2. Akun yang hanya punya target **arsip** tetapi masih bersaldo: tarik tanpa `targetId` tetap tunduk pada `belumDialokasikan` (ruling di Task 3) → tes di Task 3.
3. Tenggat = hari ini, tenggat sudah lewat, tenggat lintas tahun, target tercapai melewati tenggat → tes di Task 1.
4. Memindahkan baris `Tabungan` yang membuat `terkumpul` target asal atau tujuan negatif harus ditolak (422) → tes di Task 3.
5. Akun dinonaktifkan setelah target dibuat: `GET` target tetap 200 dengan `akunNama` utuh → tes di Task 2.

## File Structure
- Create: `supabase/migrations/20261130000000_target_tabungan.sql`, `server/services/target-tabungan.ts`, `server/routes/target-tabungan.ts`, `tests/target-tabungan-hitung.test.ts`, `tests/target-tabungan.test.ts`, `tests/target-tabungan-gerak.test.ts`
- Modify: `server/db/schema.ts`, `server/app.ts`, `server/routes/tabungan.ts`, `server/services/tabungan.ts`, `server/routes/dashboard.ts`, `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md`, `CLAUDE.md`, `tests/berulang.test.ts` (kunci dashboard baru)

---

### Task 1: Fungsi murni target tabungan

**Files:**
- Create: `server/services/target-tabungan.ts`
- Test: `tests/target-tabungan-hitung.test.ts`

**Interfaces:**
- Consumes: `Row<"Tabungan">["data"]` dari `server/repositories/rows.ts` (kolom `target_id` ditambah di Task 2; di task ini tipe baris dilonggarkan ke `{ akun_id; jenis; nominal; target_id? }`).
- Produces (dipakai Task 2–4):
  ```ts
  export type StatusTarget = "berjalan" | "tercapai" | "lewat_tenggat";
  export interface BarisGerak { akun_id: string; jenis: string; nominal: number | null; target_id?: string | null }
  export interface HasilTarget { persen: number; status: StatusTarget; sisaBulan: number | null; sarankanPerBulan: number }
  export function hitungTarget(i: { nominalTarget: number; terkumpul: number; tenggat: string | null; hari: string }): HasilTarget;
  export function terkumpulPerTarget(rows: BarisGerak[]): Map<string, number>;
  export function belumDialokasikan(rows: BarisGerak[], akunId: string): number;
  ```

- [ ] **Step 1: Tulis tes gagal** di `tests/target-tabungan-hitung.test.ts` (`describe("hitungTarget")`, `describe("terkumpulPerTarget")`, `describe("belumDialokasikan")`). Kasus dan nilai pasti (hari = `2026-11-30` kecuali disebut):
  - target 12_000_000, terkumpul 3_000_000, tenggat `2027-03-15` → `{ persen: 25, status: "berjalan", sisaBulan: 4, sarankanPerBulan: 2_250_000 }`
  - target 1_000_000, terkumpul 0, tenggat `2027-02-28` → `sisaBulan` 3, `sarankanPerBulan` 333_334 (pembulatan ke atas)
  - tenggat `2026-11-30` (= hari ini), target 600_000, terkumpul 100_000 → `status: "berjalan"`, `sisaBulan: 1`, `sarankanPerBulan: 500_000`
  - tenggat `2026-11-29`, target 5_000_000, terkumpul 1_000_000 → `status: "lewat_tenggat"`, `sisaBulan: 1`, `sarankanPerBulan: 4_000_000`
  - tercapai: terkumpul 1_200_000 dari target 1_000_000 → `status: "tercapai"`, `persen: 120`, `sarankanPerBulan: 0`; tercapai menang atas lewat tenggat (tenggat 2026-01-01)
  - tanpa tenggat (`null`) → `sisaBulan: null`, `sarankanPerBulan: 0`, `status: "berjalan"`; tenggat lintas tahun `2027-01-10` → `sisaBulan: 2`
  - `terkumpul` negatif diperlakukan 0 → `persen: 0`
  - `terkumpulPerTarget`: baris `setor` 500_000 + `simpan` 300_000 + `tarik` 200_000 untuk `TT1`, `simpan` 100_000 untuk `TT2`, baris tanpa `target_id` diabaikan → `Map { TT1 => 600_000, TT2 => 100_000 }`
  - `belumDialokasikan(rows, "AK1")`: hanya baris `akun_id` itu **tanpa** target: setor 1_000_000, tarik 300_000, simpan ber-target 400_000 (tidak dihitung), akun lain diabaikan → `700_000`
- [ ] **Step 2: Jalankan** `npx vitest run tests/target-tabungan-hitung.test.ts` — Expected: FAIL (modul tidak ada).
- [ ] **Step 3: Implementasi** tiga fungsi di `server/services/target-tabungan.ts`. `sisaBulan` = selisih bulan kalender (tahun×12+bulan) antara `tenggat` dan `hari`, minimal 1; `null` bila tanpa tenggat. `sarankanPerBulan` = `Math.ceil(sisa / sisaBulan)`, 0 bila tercapai atau tanpa tenggat. `persen` = `Math.round(terkumpul * 100 / nominalTarget)`. `lewat_tenggat` hanya bila belum tercapai dan `tenggat < hari` (string ISO dibandingkan langsung). Jenis `setor`/`simpan` menambah, `tarik` mengurangi (pola `perAkun` di `routes/tabungan.ts`).
- [ ] **Step 4: Jalankan** tes yang sama — Expected: PASS.
- [ ] **Step 5: Commit** `feat(target-tabungan): fungsi hitung progres & saran setor`

---

### Task 2: Skema, migrasi, dan CRUD `/api/target-tabungan`

**Files:**
- Create: `supabase/migrations/20261130000000_target_tabungan.sql`, `server/routes/target-tabungan.ts`
- Modify: `server/db/schema.ts`, `server/app.ts`, `server/services/target-tabungan.ts` (tambah `targetDto`), `server/routes/tabungan.ts` & `server/services/tabungan.ts` (hanya menambah `target_id: ""` pada objek baris `Tabungan` baru agar `tsc` lulus)
- Test: `tests/target-tabungan.test.ts`

**Interfaces:**
- Consumes (Task 1): `hitungTarget`, `terkumpulPerTarget`.
- Produces (Task 3–4):
  ```ts
  // server/db/schema.ts
  TargetTabungan: [["id","teks"],["user_id","teks"],["nama","teks"],["nominal_target","angka"],["tenggat","tanggal"],["akun_id","teks"],["aktif","boolean"], ...AUDIT]
  // Tabungan: tambah kolom TERAKHIR (setelah diteruskan): ["target_id","teks"]
  // ID_PREFIX: TargetTabungan: "TT"
  // server/services/target-tabungan.ts
  export interface TargetDto { id: string; nama: string; nominalTarget: number; tenggat: string | null; akunId: string; akunNama: string; aktif: boolean; terkumpul: number; persen: number; status: StatusTarget; sisaBulan: number | null; sarankanPerBulan: number }
  export function targetDto(t: Row<"TargetTabungan">["data"], akunNama: string, terkumpul: number, hari: string): TargetDto;
  // server/routes/target-tabungan.ts
  export const targetTabungan: Hono<AppEnv>   // dipasang di app.ts pada "/target-tabungan"
  ```

- [ ] **Step 1: Migrasi** `20261130000000_target_tabungan.sql`: tabel `target_tabungan` (kolom sama dengan skema; `nominal_target numeric(16,2)`, `tenggat date`, `aktif boolean default true`, kolom audit), `alter table tabungan add column target_id text;`, index `(user_id)`, RLS aktif tanpa policy dan kolom identity `no` — ikuti persis cara `20261129000000_utang.sql`. Daftarkan skema + `ID_PREFIX` di `server/db/schema.ts`. Jalankan `npm run db:reset`. Expected: migrasi terpasang tanpa error.
- [ ] **Step 2: Tulis tes gagal** di `tests/target-tabungan.test.ts` (pakai `siapkan()`; `POST/GET/PUT/DELETE /target-tabungan`). Kasus:
  - `POST` `{ nama: "Liburan", nominalTarget: 12_000_000, tenggat: "2027-03-15", akunId }` → 201, body `TargetDto` dengan `terkumpul: 0`, `persen: 0`, `status: "berjalan"`, `aktif: true`, `akunNama` terisi
  - 400 per field: `nama` kosong, `nominalTarget` 0 / pecahan / `> 1_000_000_000_000`, `tenggat` format salah, `akunId` tidak ada, akun nonaktif, akun belum dipilih pengguna (pesan dari `pesanBelumDipilih`)
  - `GET /` default hanya `aktif`; `?status=semua` ikut arsip; urut `nama`
  - `PUT /:id` mengganti seluruh badan (`nama`, `nominalTarget`, `tenggat` boleh `null`, `aktif` default `true`); `akunId` tidak berubah walau dikirim; `aktif: false` = arsip, hilang dari daftar default tapi `GET /:id` tetap 200
  - id milik pengguna lain → 404 pada `GET/PUT/DELETE`
  - `DELETE` target kosong → 204; target yang sudah punya baris `tabungan` (sisipkan lewat `sqlTest.unsafe("insert into tabungan …")` dengan `target_id`) → 409 "Target ini sudah punya setoran/penarikan. Arsipkan saja."
  - akun dinonaktifkan lewat `sqlTest` setelah target dibuat → `GET /:id` tetap 200 dengan `akunNama` utuh
- [ ] **Step 3: Jalankan** `npx vitest run tests/target-tabungan.test.ts` — Expected: FAIL (route 404).
- [ ] **Step 4: Implementasi** `routes/target-tabungan.ts`: `requireAuth`, `loadSession(c, ["Akun","AkunPengguna","Tabungan","TargetTabungan"])`, body zod (`nama` trim 1–100, `nominalTarget` int `> 0`, `tenggat` `yyyy-MM-dd` atau `null`, `aktif` boolean default true), validasi akun seperti `tabungan.ts`, `findOwned` untuk id path, tulis lewat `store`. `PUT` memakai `updatedRow`. Daftarkan di `server/app.ts`. Tambah `target_id: ""` di insert `Tabungan` lama (`tabungan.ts` setor/tarik, `rencanaSetor` appends) agar `npx tsc -b` lulus.
- [ ] **Step 5: Jalankan** tes file ini + `npx vitest run tests/tabungan.test.ts` — Expected: PASS semua.
- [ ] **Step 6: Commit** `feat(target-tabungan): skema, migrasi & CRUD target`

---

### Task 3: `targetId` di setor/tarik, pindah target, tampilan tabungan

**Files:**
- Modify: `server/routes/tabungan.ts`, `server/services/target-tabungan.ts` (aturan validasi bersama)
- Test: `tests/target-tabungan-gerak.test.ts`

**Interfaces:**
- Consumes: `terkumpulPerTarget`, `belumDialokasikan`, `TargetDto`, tabel `TargetTabungan`, kolom `Tabungan.target_id`.
- Produces:
  ```ts
  // POST /tabungan/setor & /tabungan/tarik: body tambah  targetId?: string  (kosong/tanpa = perilaku lama)
  // PUT /tabungan/{id}/target  body { targetId: string | null }  → 200 { id, targetId: string | null, targetNama: string }
  // GET /tabungan: perAkun[].belumDialokasikan: number ; riwayat[].targetId: string | null ; riwayat[].targetNama: string
  // server/services/target-tabungan.ts
  export function akunBerstatusTarget(targets: Row<"TargetTabungan">["data"][], rows: BarisGerak[], akunId: string): boolean; // punya target aktif, atau target arsip dengan terkumpul > 0
  ```

**Aturan (ruling terkunci, spec + keputusan perencana):**
- `targetId` di body tidak ditemukan atau milik pengguna lain → 400 `targetId: ["Target tidak ditemukan."]`; akun target ≠ `akunId` → 400; target arsip → 422 "Target … sudah diarsipkan."
- Tarik dengan `targetId` > `terkumpul` target → 422 "Target … hanya terkumpul Rp…". Cek ini setelah cek saldo akun lama.
- Tarik tanpa `targetId`: bila `akunBerstatusTarget` dan nominal > `belumDialokasikan` → 422 "Tabungan yang belum dialokasikan di … hanya Rp…". Akun tanpa target: perilaku lama persis.
- `PUT /tabungan/{id}/target`: id path → `findOwned` 404; target tujuan aktif, satu akun, milik pengguna; setelah pindah `terkumpul` target asal dan tujuan tidak negatif, dan `belumDialokasikan` akun tidak negatif bila `akunBerstatusTarget` → selain itu 422. `targetId: null` melepas. Berlaku untuk jenis `setor`, `simpan`, `tarik` di periode mana pun.
- `rencanaSetor` memakai `updatedRow(…)` yang menyalin baris lama, jadi `target_id` harus bertahan; jangan ditimpa saat hitung ulang.

- [ ] **Step 1: Tulis tes gagal** di `tests/target-tabungan-gerak.test.ts`. Kasus (siapkan target "Liburan" pada akun BCA, periode aktif, saldo cukup):
  - `setor` dengan `targetId` 200_000 → 201; `GET /target-tabungan/:id` `terkumpul` 200_000; `GET /tabungan` `perAkun[BCA].belumDialokasikan` tetap seperti sebelum setor
  - setor tanpa `targetId` → perilaku lama (`belumDialokasikan` naik)
  - 400: `targetId` tak ada / milik pengguna lain / target akun lain; 422: target arsip
  - tarik dengan `targetId` > `terkumpul` → 422; = `terkumpul` → 201 dan `terkumpul` 0
  - tarik tanpa `targetId` pada akun yang punya target aktif: > `belumDialokasikan` → 422, = → 201
  - akun tanpa target: tarik tanpa `targetId` tetap lolos seperti sebelumnya (tidak kena aturan target)
  - akun hanya punya target arsip yang masih bersaldo → tarik tanpa `targetId` > `belumDialokasikan` → 422
  - `PUT /tabungan/{id}/target`: pindahkan baris `setor` hasil tutup periode ke target (200, `terkumpul` naik), lepas dengan `null` (200, turun); pindah yang membuat `terkumpul` target asal negatif (ada `tarik` ber-target) → 422; baris milik pengguna lain → 404
  - hitung ulang: tutup periode (`POST /periode/mulai` ke periode baru), pindahkan `setor` BCA ke target, edit transaksi periode lama (`PUT /transaksi/{id}` menaikkan pengeluaran) → nominal setor berubah, `target_id` tetap, `terkumpul` target ikut berubah
  - hapus `tarik`/`simpan` ber-target via `DELETE /tabungan/{id}` → `terkumpul` target ikut turun
  - `GET /tabungan` `riwayat[]` memuat `targetId` dan `targetNama` (`""` / `null` bila tanpa target)
- [ ] **Step 2: Jalankan** `npx vitest run tests/target-tabungan-gerak.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implementasi** di `routes/tabungan.ts`: `gerakSchema` tambah `targetId` opsional; tambahkan `"TargetTabungan"` ke `loadSession` setor/tarik/GET; isi `target_id` pada baris baru; helper validasi target bersama di `services/target-tabungan.ts`; route `PUT /:id/target` (daftarkan sebelum `DELETE /:id` tidak wajib, tetapi di atas `/:id` lain bila ada konflik pola); `GET /` tambah `belumDialokasikan` (`belumDialokasikan(rows, akunId)`) dan `targetId`/`targetNama` di riwayat. Jangan ubah field respons yang sudah ada.
- [ ] **Step 4: Jalankan** tes file ini + `npx vitest run tests/tabungan.test.ts tests/target-tabungan.test.ts` — Expected: PASS semua.
- [ ] **Step 5: Commit** `feat(target-tabungan): targetId di setor/tarik & pindah target`

---

### Task 4: Dashboard, katalog API, dokumentasi

**Files:**
- Modify: `server/routes/dashboard.ts`, `tests/berulang.test.ts`, `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md`, `CLAUDE.md`
- Test: `tests/target-tabungan.test.ts` (tambah kasus dashboard)

**Interfaces:**
- Consumes: `terkumpulPerTarget`, `hitungTarget`, tabel `TargetTabungan`.
- Produces: `GET /dashboard` tambah kunci `targetTabungan: { aktif: number; tercapai: number; totalTarget: number; totalTerkumpul: number }` (hanya target `aktif`; `tercapai` = jumlah di antaranya berstatus `tercapai`).

- [ ] **Step 1: Tulis tes gagal**: tanpa target → `targetTabungan: { aktif: 0, tercapai: 0, totalTarget: 0, totalTerkumpul: 0 }`; dua target aktif (satu tercapai) + satu arsip → hitungan hanya dari yang aktif. Perbarui assert `toEqual` dashboard di `tests/berulang.test.ts` untuk kunci baru (cari kunci `utang` yang sudah ada sebagai patokan).
- [ ] **Step 2: Jalankan** `npx vitest run tests/target-tabungan.test.ts tests/berulang.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implementasi** blok di `dashboard.ts` (tambah `"TargetTabungan"` ke `TABEL`, tetap satu kali baca). Dokumentasi: bagian baru §16 "Target Tabungan" di `docs/SAKU_API_SPEC.md` (model, rumus, aturan, endpoint, error), grup "Target Tabungan" + perubahan setor/tarik/`GET /tabungan`/dashboard di `src/lib/apiKatalog.ts`, satu bullet ringkas di `CLAUDE.md` (gaya bullet Utang).
- [ ] **Step 4: Verifikasi penuh:** `npm run lint && npm run build && npm test` — Expected: lint bersih, build OK, seluruh suite hijau (sebelumnya 207 tes + tes baru).
- [ ] **Step 5: Commit** `feat(target-tabungan): dashboard, katalog API & dokumentasi`

## Setelah selesai (di luar task, butuh persetujuan user)
- Jalankan `supabase/migrations/20261130000000_target_tabungan.sql` di Supabase produksi (SQL Editor) sebelum deploy.
- Buat `docs/prompt-mobile-target-tabungan.md` bergaya `docs/prompt-mobile-utang.md`.
- Merge ke `dev-postgres`/`main` sesuai arahan user.
