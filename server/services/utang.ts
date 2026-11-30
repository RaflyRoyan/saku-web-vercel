import { z } from "zod";
import type { Clock } from "../common/clock.js";
import type { FieldErrors } from "../common/errors.js";
import type { Baris } from "../db/schema.js";
import type { Store } from "../db/store.js";
import { newId, newRow, rowsOf, type Row } from "../repositories/rows.js";
import { ensureKategoriSistem } from "./pengguna.js";
import { KODE_UTANG } from "./utang-kode.js";
import { hitungJadwal, type BarisJadwal } from "./utang-hitung.js";

export type U = Row<"Utang">["data"];
export type C = Row<"UtangCicilan">["data"];
export type Arah = "utang" | "piutang";
export type StatusUtang = "aktif" | "terlambat" | "lunas";

const MAKS = 1_000_000_000_000;
const tanggalSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Format tanggal harus yyyy-MM-dd." });

/** Field yang menentukan jadwal. Dipakai bersama oleh pratinjau dan simpan. */
const jadwalFields = {
  pokok: z
    .number({ error: "Pokok harus berupa angka." })
    .int({ error: "Pokok harus bilangan bulat." })
    .gt(0, { error: "Pokok harus lebih dari 0." })
    .max(MAKS, { error: "Pokok terlalu besar." }),
  tanggal: tanggalSchema.optional(),
  metodeBunga: z.enum(["tanpa", "flat", "anuitas"], { error: "Metode bunga harus tanpa, flat, atau anuitas." }).default("tanpa"),
  bungaBps: z
    .number({ error: "Bunga harus berupa angka." })
    .int({ error: "Bunga harus bilangan bulat (persen per tahun × 100)." })
    .min(0, { error: "Bunga tidak boleh minus." })
    .max(100_000, { error: "Bunga terlalu besar." })
    .default(0),
  tenorBulan: z
    .number({ error: "Tenor harus berupa angka." })
    .int({ error: "Tenor harus bilangan bulat." })
    .min(0, { error: "Tenor tidak boleh minus." })
    .max(360, { error: "Tenor maksimal 360 bulan." })
    .default(0),
  tglJatuhTempo: z
    .number({ error: "Tanggal jatuh tempo harus berupa angka." })
    .int({ error: "Tanggal jatuh tempo harus bilangan bulat." })
    .min(1, { error: "Tanggal jatuh tempo 1–31." })
    .max(31, { error: "Tanggal jatuh tempo 1–31." })
    .nullish(),
};

export const pratinjauBody = z.object(jadwalFields);

export const utangBody = z.object({
  ...jadwalFields,
  arah: z.enum(["utang", "piutang"], { error: "Arah harus utang atau piutang." }),
  pihak: z.string({ error: "Pihak wajib diisi." }).trim().min(1, { error: "Pihak wajib diisi." }).max(50, { error: "Pihak maksimal 50 karakter." }),
  akunId: z.string().trim().nullish(),
  /** Ikut mengubah saldo akun lewat transaksi awal. */
  catatSaldo: z.boolean({ error: "Catat saldo harus true/false." }).default(true),
  /** Hanya untuk utang tanpa cicilan. */
  jatuhTempo: tanggalSchema.nullish(),
  ingatkanHMin: z
    .number({ error: "Pengingat harus berupa angka." })
    .int({ error: "Pengingat harus bilangan bulat." })
    .min(0, { error: "Pengingat 0–15 hari." })
    .max(15, { error: "Pengingat 0–15 hari." })
    .default(3),
  keterangan: z.string().trim().max(200, { error: "Keterangan maksimal 200 karakter." }).default(""),
  aktif: z.boolean({ error: "Aktif harus true/false." }).default(true),
});

const akunBayar = z.string({ error: "Akun wajib dipilih." }).trim().min(1, { error: "Akun wajib dipilih." });

/** Bayar satu cicilan atau lunasi sisa. Tanggal kosong = hari ini. */
export const bayarBody = z.object({ tanggal: tanggalSchema.optional(), akunId: akunBayar });

/** Bayar bebas untuk utang tanpa cicilan. */
export const bayarBebasBody = bayarBody.extend({
  nominal: z
    .number({ error: "Nominal harus berupa angka." })
    .int({ error: "Nominal harus bilangan bulat." })
    .gt(0, { error: "Nominal harus lebih dari 0." })
    .max(MAKS, { error: "Nominal terlalu besar." }),
});

export type PratinjauBody = z.infer<typeof pratinjauBody>;
export type UtangBody = z.infer<typeof utangBody>;

/** Aturan jadwal di luar bentuk data. */
export function cekJadwal(b: Pick<PratinjauBody, "metodeBunga" | "bungaBps" | "tenorBulan" | "tglJatuhTempo">): FieldErrors {
  const errors: FieldErrors = {};
  const err = (field: string, pesan: string) => (errors[field] ??= []).push(pesan);
  if (b.metodeBunga !== "tanpa") {
    if (b.bungaBps <= 0) err("bungaBps", "Bunga harus lebih dari 0 untuk metode flat atau anuitas.");
    if (b.tenorBulan <= 0) err("tenorBulan", "Bunga hanya untuk utang bercicilan: isi tenor lebih dari 0.");
  }
  if (b.tenorBulan > 0 && !b.tglJatuhTempo) err("tglJatuhTempo", "Tanggal jatuh tempo cicilan wajib diisi.");
  return errors;
}

export function cekUtang(b: UtangBody): FieldErrors {
  const errors = cekJadwal(b);
  if (b.catatSaldo && !b.akunId) (errors.akunId ??= []).push("Akun wajib dipilih untuk dicatat ke saldo.");
  return errors;
}

type Kolom = Omit<U, "id" | "user_id" | "transaksi_id" | "created_by" | "created_at" | "updated_by" | "updated_at">;

/** Kolom `Utang` yang disimpan dari body (sudah dinormalkan). */
export function kolomUtang(b: UtangBody, hari: string): Kolom {
  const bercicilan = b.tenorBulan > 0;
  return {
    arah: b.arah,
    pihak: b.pihak,
    tanggal: b.tanggal ?? hari,
    pokok: b.pokok,
    akun_id: b.akunId || "",
    catat_saldo: b.catatSaldo,
    metode_bunga: b.metodeBunga,
    bunga_bps: b.metodeBunga === "tanpa" ? 0 : b.bungaBps,
    tenor_bulan: b.tenorBulan,
    tgl_jatuh_tempo: bercicilan ? (b.tglJatuhTempo ?? null) : null,
    jatuh_tempo: bercicilan ? null : (b.jatuhTempo ?? null),
    ingatkan_h_min: b.ingatkanHMin,
    keterangan: b.keterangan,
    aktif: b.aktif,
  };
}

/** Kolom yang tidak boleh berubah setelah ada pembayaran. */
export const KOLOM_TERKUNCI = ["arah", "pokok", "tanggal", "akun_id", "metode_bunga", "bunga_bps", "tenor_bulan", "tgl_jatuh_tempo", "catat_saldo"] as const;

export function jadwalDari(k: Pick<Kolom, "pokok" | "tanggal" | "metode_bunga" | "bunga_bps" | "tenor_bulan" | "tgl_jatuh_tempo">): BarisJadwal[] {
  return hitungJadwal({
    pokok: k.pokok ?? 0,
    tanggal: k.tanggal ?? "",
    metodeBunga: k.metode_bunga as "tanpa" | "flat" | "anuitas",
    bungaBps: k.bunga_bps ?? 0,
    tenorBulan: k.tenor_bulan ?? 0,
    tglJatuhTempo: k.tgl_jatuh_tempo ?? 1,
  });
}

/** ID baru sebanyak `n`, unik terhadap baris yang ada dan satu sama lain. */
export function idBaru(tabel: Parameters<typeof newId>[0], existing: { data: { id: string } }[], n: number): string[] {
  const used = [...existing];
  return Array.from({ length: n }, () => {
    const id = newId(tabel, used);
    used.push({ data: { id } });
    return id;
  });
}

/** Baris cicilan baru (status menunggu) dari jadwal. */
export function barisCicilan(
  utangId: string,
  uid: string,
  jadwal: readonly BarisJadwal[],
  existing: Row<"UtangCicilan">[],
  clock: Clock,
): Baris<"UtangCicilan">[] {
  const ids = idBaru("UtangCicilan", existing, jadwal.length);
  return jadwal.map((j, i) =>
    newRow(
      "UtangCicilan",
      {
        id: ids[i],
        user_id: uid,
        utang_id: utangId,
        no_urut: j.noUrut,
        jatuh_tempo: j.jatuhTempo,
        pokok: j.pokok,
        bunga: j.bunga,
        bunga_jadwal: j.bunga,
        status: "menunggu",
        tanggal_bayar: null,
        akun_id: "",
        transaksi_pokok_id: "",
        transaksi_bunga_id: "",
      },
      uid,
      clock,
    ),
  );
}

/** Kode & tipe transaksi untuk tiap jenis arus, tergantung arah. */
export function kodeArus(arah: string) {
  const utang = arah === "utang";
  return {
    awal: { kode: utang ? "UTANG_TERIMA" : "PIUTANG_BERI", tipe: utang ? "masuk" : "keluar" },
    pokok: { kode: utang ? "UTANG_BAYAR" : "PIUTANG_TERIMA", tipe: utang ? "keluar" : "masuk" },
    bunga: { kode: utang ? "BUNGA_UTANG" : "BUNGA_PIUTANG", tipe: utang ? "keluar" : "masuk" },
  } as const;
}

/** Pastikan keenam kategori sistem utang ada (data lama belum punya). Mengembalikan daftar kategori terbaru. */
export async function pastikanKategoriUtang(store: Store, kategori: Row<"Kategori">[], by: string, clock: Clock): Promise<Row<"Kategori">[]> {
  const ada = new Set(kategori.map((k) => k.data.kode_sistem));
  if ([...KODE_UTANG].every((k) => ada.has(k))) return kategori;
  await ensureKategoriSistem(store, kategori, by, clock);
  return rowsOf(await store.read(["Kategori"]), "Kategori");
}

/** Deskripsi transaksi pembayaran. `urutan` = "(k/n)" untuk cicilan, kosong untuk pembayaran bebas. */
export function deskripsiBayar(u: U, jenis: "pokok" | "bunga", urutan = ""): string {
  const akhir = urutan ? ` ${urutan}` : "";
  if (jenis === "bunga") return `Bunga ${u.arah} ${u.pihak}${akhir}`;
  return `${u.arah === "utang" ? "Bayar utang" : "Terima cicilan"} ${u.pihak}${akhir}`;
}

export const idKategoriDariKode = (kategori: Row<"Kategori">[], kode: string): string => kategori.find((k) => k.data.kode_sistem === kode)?.data.id ?? "";

export const cicilanDari = (cicilan: Row<"UtangCicilan">[], utangId: string): C[] =>
  cicilan.filter((c) => c.data.utang_id === utangId).map((c) => c.data).sort((a, b) => (a.no_urut ?? 0) - (b.no_urut ?? 0));

export function sisaUtang(u: U, cicilan: readonly C[]): { terbayar: number; sisa: number } {
  const terbayar = cicilan.filter((c) => c.status === "lunas").reduce((n, c) => n + (c.pokok ?? 0), 0);
  return { terbayar, sisa: (u.pokok ?? 0) - terbayar };
}

/** Terlambat = ada cicilan menunggu yang lewat jatuh tempo (atau jatuh tempo manual utang tanpa cicilan). */
export function statusUtang(u: U, cicilan: readonly C[], hari: string): StatusUtang {
  const { sisa } = sisaUtang(u, cicilan);
  if (sisa <= 0) return "lunas";
  const telat =
    (u.tenor_bulan ?? 0) > 0
      ? cicilan.some((c) => c.status === "menunggu" && !!c.jatuh_tempo && c.jatuh_tempo < hari)
      : !!u.jatuh_tempo && u.jatuh_tempo < hari;
  return telat ? "terlambat" : "aktif";
}

/** Jatuh tempo terdekat yang belum dibayar. */
export function jatuhTempoTerdekat(u: U, cicilan: readonly C[]): string | null {
  if ((u.tenor_bulan ?? 0) > 0) return cicilan.find((c) => c.status === "menunggu")?.jatuh_tempo ?? null;
  return sisaUtang(u, cicilan).sisa > 0 ? u.jatuh_tempo : null;
}

export interface ItemUtang {
  id: string;
  sumber: "manual" | "split" | "qris" | "trip";
  arah: string;
  pihak: string;
  keterangan: string;
  pokok: number;
  terbayar: number;
  sisa: number;
  jatuhTempo: string | null;
  status: StatusUtang;
  tenorBulan: number;
  cicilanLunas: number;
  cicilanTotal: number;
  /** false = diarsipkan (hanya manual). */
  aktif: boolean;
  rujukan: { tipe: string; id: string };
}

export function itemManual(u: U, cicilan: readonly C[], hari: string): ItemUtang {
  const { terbayar, sisa } = sisaUtang(u, cicilan);
  const bercicilan = (u.tenor_bulan ?? 0) > 0;
  return {
    id: u.id,
    sumber: "manual",
    arah: u.arah,
    pihak: u.pihak,
    keterangan: u.keterangan,
    pokok: u.pokok ?? 0,
    terbayar,
    sisa,
    jatuhTempo: jatuhTempoTerdekat(u, cicilan),
    status: statusUtang(u, cicilan, hari),
    tenorBulan: u.tenor_bulan ?? 0,
    cicilanLunas: bercicilan ? cicilan.filter((c) => c.status === "lunas").length : 0,
    cicilanTotal: bercicilan ? cicilan.length : 0,
    aktif: u.aktif,
    rujukan: { tipe: "manual", id: u.id },
  };
}

export function cicilanDto(c: C) {
  return {
    id: c.id,
    noUrut: c.no_urut ?? 0,
    jatuhTempo: c.jatuh_tempo,
    pokok: c.pokok ?? 0,
    bunga: c.bunga ?? 0,
    bungaJadwal: c.bunga_jadwal ?? 0,
    total: (c.pokok ?? 0) + (c.bunga ?? 0),
    status: c.status,
    tanggalBayar: c.tanggal_bayar,
    akunId: c.akun_id || null,
  };
}

export function detailUtang(u: U, cicilan: readonly C[], hari: string) {
  return {
    ...itemManual(u, cicilan, hari),
    tanggal: u.tanggal ?? "",
    metodeBunga: u.metode_bunga,
    bungaBps: u.bunga_bps ?? 0,
    tglJatuhTempo: u.tgl_jatuh_tempo,
    jatuhTempoManual: u.jatuh_tempo,
    ingatkanHMin: u.ingatkan_h_min ?? 3,
    catatSaldo: u.catat_saldo,
    akunId: u.akun_id || null,
    transaksiId: u.transaksi_id || null,
    cicilan: cicilan.map(cicilanDto),
  };
}
