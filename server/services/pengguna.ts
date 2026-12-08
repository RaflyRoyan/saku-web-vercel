import { z } from "zod";
import { passwordProblem } from "../auth/password.js";
import { nowWibIso, type Clock } from "../common/clock.js";
import { AppError } from "../common/errors.js";
import { newId, newRow, rowsOf, updatedRow, type Row } from "../repositories/rows.js";
import type { Baris } from "../db/schema.js";
import type { Operasi, Store } from "../db/store.js";
import { ensureKelompokBawaan } from "./kelompok.js";
import { KODE_UTANG } from "./utang-kode.js";

// ---------- Schema body ----------

export const usernameSchema = z
  .string({ error: "Username wajib diisi." })
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._]{3,30}$/, { error: "Username 3–30 karakter: huruf kecil, angka, titik, atau garis bawah." });

export const namaSchema = z
  .string({ error: "Nama wajib diisi." })
  .trim()
  .min(1, { error: "Nama wajib diisi." })
  .max(50, { error: "Nama maksimal 50 karakter." });

export const passwordSchema = z.string({ error: "Password wajib diisi." }).superRefine((v, ctx) => {
  const problem = passwordProblem(v);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

export const peranSchema = z.enum(["admin", "user"], { error: "Peran harus 'admin' atau 'user'." });

// ---------- Bentuk response ----------

export interface PenggunaDto {
  id: string;
  username: string;
  nama: string;
  peran: string;
  aktif: boolean;
  lastLogin: string | null;
}

/** `password_hash` dan kolom lockout tidak pernah dikirim. */
export function toDto(p: Pick<Baris<"Pengguna">, "id" | "username" | "nama" | "peran" | "aktif" | "last_login">): PenggunaDto {
  return { id: p.id, username: p.username, nama: p.nama, peran: p.peran, aktif: p.aktif, lastLogin: p.last_login };
}

// ---------- Operasi ----------

export function findByUsername(rows: Row<"Pengguna">[], username: string) {
  const u = username.trim().toLowerCase();
  return rows.find((r) => r.data.username.toLowerCase() === u);
}

export function assertUsernameFree(rows: Row<"Pengguna">[], username: string) {
  if (findByUsername(rows, username)) {
    throw new AppError(409, "Username sudah dipakai.", { username: ["Username sudah dipakai."] });
  }
}

/** Data pengguna baru (belum ditulis). `by` kosong = pengguna membuat dirinya sendiri (setup awal). */
export function buildPengguna(
  existing: Row<"Pengguna">[],
  input: { username: string; nama: string; peran: "admin" | "user"; passwordHash: string },
): Omit<Baris<"Pengguna">, "created_by" | "created_at" | "updated_by" | "updated_at"> {
  return {
    id: newId("Pengguna", existing),
    username: input.username,
    password_hash: input.passwordHash,
    nama: input.nama,
    peran: input.peran,
    aktif: true,
    last_login: null,
    versi_token: 1,
    gagal_login: 0,
    terkunci_sampai: null,
  };
}

/**
 * Buat pengguna yang membuat dirinya sendiri (setup admin / daftar mandiri): tulis baris `Pengguna`
 * (`last_login` = sekarang, `created_by` = id sendiri), lalu pastikan kategori sistem dan kelompok bawaan ada.
 * `petakanBentrokUsername`: kalau penulisan gagal karena username dipakai pendaftar lain pada saat yang sama
 * (unique di database), lempar 409 field `username`, bukan 502.
 */
export async function buatPenggunaBaru(
  store: Store,
  data: { Pengguna: Row<"Pengguna">[]; Kategori: Row<"Kategori">[]; KelompokKategori: Row<"KelompokKategori">[] },
  input: { username: string; nama: string; peran: "admin" | "user"; passwordHash: string },
  clock: Clock,
  opsi: { petakanBentrokUsername?: boolean } = {},
) {
  const user = buildPengguna(data.Pengguna, input);
  user.last_login = nowWibIso(clock);
  try {
    await store.append("Pengguna", [newRow("Pengguna", user, user.id, clock)]);
  } catch (err) {
    if (opsi.petakanBentrokUsername && err instanceof AppError && err.status === 502) {
      const terbaru = rowsOf(await store.read(["Pengguna"]), "Pengguna");
      assertUsernameFree(terbaru, input.username);
    }
    throw err;
  }
  await ensureKategoriSistem(store, data.Kategori, user.id, clock);
  await ensureKelompokBawaan(store, data.KelompokKategori, user.id, clock);
  return user;
}

const KATEGORI_SISTEM = [
  { kode: "BIAYA_ADMIN", nama: "Biaya Admin Bank", tipe: "keluar" },
  { kode: "TARIK_TABUNGAN", nama: "Tarik Tabungan", tipe: "masuk" },
  // Setor langsung ke tabungan di tengah periode; bukan pengeluaran (tidak masuk ringkasan/anggaran)
  { kode: "SETOR_TABUNGAN", nama: "Setor Tabungan", tipe: "keluar" },
  // Pelunasan split bill dari peserta lain. Arus kas (talangan yang kembali), bukan pemasukan
  { kode: "PATUNGAN", nama: "Patungan", tipe: "masuk" },
  // Bagian orang lain di split bill / trip yang dibayar dulu. Arus kas: mengurangi saldo, tidak masuk anggaran/ringkasan/statistik
  { kode: "TALANGAN", nama: "Talangan", tipe: "keluar" },
  // Utang & piutang. Empat pertama = arus kas pokok (tidak masuk ringkasan/anggaran); dua bunga = biaya/pendapatan biasa.
  { kode: "UTANG_TERIMA", nama: "Terima Pinjaman", tipe: "masuk" },
  { kode: "UTANG_BAYAR", nama: "Bayar Utang", tipe: "keluar" },
  { kode: "PIUTANG_BERI", nama: "Beri Pinjaman", tipe: "keluar" },
  { kode: "PIUTANG_TERIMA", nama: "Terima Pembayaran Piutang", tipe: "masuk" },
  { kode: "BUNGA_UTANG", nama: "Bunga Utang", tipe: "keluar" },
  { kode: "BUNGA_PIUTANG", nama: "Bunga Piutang", tipe: "masuk" },
] as const;

/**
 * Pastikan kategori sistem ada di master `Kategori` (02 §2).
 * Kategori aktif dengan nama + tipe sama tapi tanpa kode diberi kode, supaya nama tidak dobel.
 */
export async function ensureKategoriSistem(
  store: Store,
  rows: Row<"Kategori">[],
  by: string,
  clock: Clock,
): Promise<void> {
  const append: Baris<"Kategori">[] = [];
  const updates: Operasi[] = [];
  const used = [...rows];

  // Kode utang & TALANGAN mengunci & mengecualikan transaksi: kategori lama milik pengguna dengan nama sama tidak boleh diambil alih
  const tanpaAmbilAlih = new Set([...KODE_UTANG, "TALANGAN"]);
  for (const sys of KATEGORI_SISTEM) {
    if (rows.some((r) => r.data.kode_sistem === sys.kode)) continue;
    const sameName = tanpaAmbilAlih.has(sys.kode)
      ? undefined
      : rows.find(
      (r) => r.data.aktif && r.data.kode_sistem === "" && r.data.tipe === sys.tipe && r.data.nama.toLowerCase() === sys.nama.toLowerCase(),
    );
    if (sameName) {
      updates.push({ jenis: "update", tabel: "Kategori", baris: updatedRow("Kategori", sameName.data, { kode_sistem: sys.kode }, by, clock) });
      continue;
    }
    const id = newId("Kategori", used);
    used.push({ data: { id } as Baris<"Kategori"> });
    const bentrok = tanpaAmbilAlih.has(sys.kode) && used.some((r) => r.data.tipe === sys.tipe && r.data.nama?.toLowerCase() === sys.nama.toLowerCase());
    append.push(newRow("Kategori", { id, nama: bentrok ? `${sys.nama} (Sistem)` : sys.nama, tipe: sys.tipe, kode_sistem: sys.kode, aktif: true, kelompok_id: "" }, by, clock));
  }

  await store.batch([...updates, ...(append.length ? [{ jenis: "insert", tabel: "Kategori", baris: append } as Operasi] : [])]);
}

/**
 * ID kategori sistem `kode`. Data lama yang belum punya: kategori sistem dibuat dulu (commit sendiri, master bersama),
 * lalu master dibaca ulang. Mengembalikan juga master kategori terbaru.
 */
export async function idKategoriSistem(
  store: Store,
  kategori: Row<"Kategori">[],
  by: string,
  clock: Clock,
  kode: string,
): Promise<{ id: string; kategori: Row<"Kategori">[] }> {
  const ada = kategori.find((k) => k.data.kode_sistem === kode);
  if (ada) return { id: ada.data.id, kategori };
  await ensureKategoriSistem(store, kategori, by, clock);
  const baru = rowsOf(await store.read(["Kategori"]), "Kategori");
  const k = baru.find((r) => r.data.kode_sistem === kode);
  if (!k) throw new AppError(500, `Kategori sistem ${kode} tidak tersedia.`);
  return { id: k.data.id, kategori: baru };
}

/** Jumlah admin aktif kalau `override` diterapkan pada satu pengguna. */
export function countActiveAdmins(rows: Row<"Pengguna">[], override?: { id: string; peran: string; aktif: boolean }) {
  return rows.filter((r) => {
    const d = override && r.data.id === override.id ? override : r.data;
    return d.peran === "admin" && d.aktif;
  }).length;
}
