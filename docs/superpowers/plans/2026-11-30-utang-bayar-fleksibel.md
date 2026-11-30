# Bayar Cicilan Fleksibel Implementation Plan

> Dikerjakan native (superpowers:executing-plans, TDD).

**Goal:** Cicilan utang bisa dibayar berapa pun (lebih / sebagian), dengan pembayaran disimpan di tabel terpisah.

**Spec:** `docs/tugas-utang-bayar-fleksibel.md`

**Keputusan user (30 Nov 2026):** backend dulu. Halaman web Utang belum ada dan dirancang terpisah.

## Global Constraints
- TypeScript strict, import `server/` berakhiran `.js`, pesan Bahasa Indonesia, uang bilangan bulat.
- Migrasi baru, migrasi lama tidak diubah. Isolasi `user_id`; id pengguna lain → 404.
- Satu pembayaran = paling banyak satu transaksi pokok + satu bunga, satu `store.batch` bersama hitung ulang setor.

## Ruling (celah spec)
1. Urutan pembayaran = urutan insert (kolom `no`), bukan `created_at`: baris hasil migrasi punya `created_at` sama.
2. Batas "menutup seluruh pokok" hanya berlaku bila `nominal > sisaTagihan` cicilan berjalan: membayar pas tagihan selalu boleh.
3. Lunasi: cicilan mendatang `bunga = terbayarBunga` (bukan 0) bila bunganya sudah dibayar sebagian, supaya sisa tidak negatif.
4. Batal: setiap cicilan teralokasi dengan `bunga ≠ bunga_jadwal` dikembalikan (mencakup lunasi lama hasil migrasi berjenis `cicilan`).
5. `DELETE /utang/cicilan/{id}/bayar` tetap sebagai alias (app mobile lama).
6. Satu file migrasi (buat tabel, salin data, hapus kolom); jalankan tepat sebelum deploy.

---

### Task 1: `alokasiBayar` (fungsi murni)
**Files:** Modify `server/services/utang-hitung.ts`; Test `tests/utang-alokasi.test.ts`.
**Produces:**
```ts
export interface CicilanTagihan { id: string; pokok: number; bunga: number; terbayarPokok: number; terbayarBunga: number }
export interface Alokasi { cicilanId: string; pokok: number; bunga: number }
export const sisaTagihan: (c: CicilanTagihan) => number;
export function batasBayar(belumLunas: readonly CicilanTagihan[]): number;
export function alokasiBayar(belumLunas: readonly CicilanTagihan[], nominal: number): { alokasi: Alokasi[] } | { error: string };
```
Tes: contoh spec (312.000 dan 50.000), melewati beberapa cicilan, lanjutan setelah sebagian, di atas batas, menutup semua pokok, pas tagihan.

### Task 2: Skema, migrasi, service, route
**Files:** Create `supabase/migrations/20261201000000_utang_pembayaran.sql`, `tests/utang-fleksibel.test.ts`, `tests/utang-migrasi.test.ts`; Modify `server/db/schema.ts`, `server/services/utang.ts`, `server/services/utang-gabungan.ts`, `server/routes/utang.ts`, `server/routes/dashboard.ts`, tes utang lama.
Tes U10–U20 dari spec, ditulis dulu.

### Task 3: Dokumentasi
**Files:** `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md` §15, `CLAUDE.md`, `docs/prompt-mobile-utang-bayar.md`.
Verifikasi: `npm run lint && npm run build && npm test`.
