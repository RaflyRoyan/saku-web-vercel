import { z } from "zod";
import { AppError, validationError, type FieldErrors } from "../common/errors.js";
import type { Row } from "../repositories/rows.js";
import { hitungBagian } from "./split.js";

type T = Row<"Transaksi">["data"];

const MAKS = 1_000_000_000_000;
const tanggal = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Format tanggal harus yyyy-MM-dd." });
const wajib = (pesan: string) => z.string({ error: pesan }).trim().min(1, { error: pesan });
const rupiah = (label: string, min: 0 | 1) =>
  z
    .number({ error: `${label} harus berupa angka.` })
    .int({ error: `${label} harus bilangan bulat.` })
    .min(min, { error: min ? `${label} harus lebih dari 0.` : `${label} tidak boleh minus.` })
    .max(MAKS, { error: `${label} terlalu besar.` });

export const tripBody = z.object({
  nama: wajib("Nama wajib diisi.").pipe(z.string().max(60, { error: "Nama maksimal 60 karakter." })),
  tanggal: tanggal.optional(),
  akunId: wajib("Akun wajib dipilih."),
  kategoriId: wajib("Kategori wajib dipilih."),
  peserta: z
    .array(
      z.object({
        id: z.string().trim().optional(),
        nama: wajib("Nama wajib diisi.").pipe(z.string().max(40, { error: "Nama maksimal 40 karakter." })),
        saya: z.boolean({ error: "Saya harus true/false." }),
      }),
      { error: "Peserta wajib diisi." },
    )
    .max(50, { error: "Maksimal 50 orang." }),
});

export type TripBody = z.infer<typeof tripBody>;

export const notaBody = z.object({
  nama: wajib("Nama nota wajib diisi.").pipe(z.string().max(60, { error: "Nama maksimal 60 karakter." })),
  tanggal: tanggal.optional(),
  pembayarId: wajib("Pembayar wajib dipilih."),
  /** Wajib kalau pembayarnya pengguna sendiri. */
  akunId: z.string().trim().optional(),
  kategoriId: z.string().trim().optional(),
  pajak: rupiah("Pajak", 0).default(0),
  servis: rupiah("Servis", 0).default(0),
  diskon: rupiah("Diskon", 0).default(0),
  items: z
    .array(
      z.object({
        nama: wajib("Nama item wajib diisi.").pipe(z.string().max(80, { error: "Nama item maksimal 80 karakter." })),
        qty: z.number({ error: "Qty harus berupa angka." }).int({ error: "Qty harus bilangan bulat." }).min(1, { error: "Qty minimal 1." }).max(9999, { error: "Qty terlalu besar." }),
        harga: rupiah("Harga", 1),
        /** ID peserta trip pemakai item. */
        peserta: z.array(z.string(), { error: "Pemakai item wajib diisi." }),
      }),
      { error: "Item wajib diisi." },
    )
    .max(200, { error: "Maksimal 200 item." }),
});

export type NotaBody = z.infer<typeof notaBody>;

export const bayarBody = z.object({
  dariId: wajib("Pengirim wajib dipilih."),
  keId: wajib("Penerima wajib dipilih."),
  nominal: rupiah("Nominal", 1),
  tanggal: tanggal.optional(),
});

/** Aturan peserta trip di luar bentuk data. */
export function cekPeserta(peserta: TripBody["peserta"]): void {
  const errors: FieldErrors = {};
  if (peserta.length < 2) errors.peserta = ["Minimal 2 orang."];
  else if (peserta.filter((p) => p.saya).length !== 1) errors.peserta = ['Harus ada tepat 1 peserta "Saya".'];
  const nama = new Set<string>();
  peserta.forEach((p, i) => {
    const key = p.nama.toLowerCase();
    if (nama.has(key)) errors[`peserta.${i}.nama`] = [`Nama ${p.nama} dobel.`];
    nama.add(key);
  });
  if (Object.keys(errors).length) throw validationError(errors);
}

/** Aturan nota di luar bentuk data: item & pemakainya, pembayar, total. `pesertaIds` = peserta trip. */
export function cekNota(body: NotaBody, pesertaIds: readonly string[]): FieldErrors {
  const errors: FieldErrors = {};
  const err = (field: string, pesan: string) => (errors[field] ??= []).push(pesan);
  const ada = new Set(pesertaIds);
  if (!ada.has(body.pembayarId)) err("pembayarId", "Pembayar tidak ditemukan.");
  if (!body.items.length) err("items", "Minimal 1 item.");
  body.items.forEach((it, i) => {
    if (!it.peserta.length) err(`items.${i}.peserta`, "Pilih minimal 1 orang.");
    else if (it.peserta.some((p) => !ada.has(p)) || new Set(it.peserta).size !== it.peserta.length) err(`items.${i}.peserta`, "Peserta tidak valid.");
  });
  const subtotal = body.items.reduce((a, it) => a + it.harga, 0);
  if (body.items.length && subtotal + body.pajak + body.servis - body.diskon <= 0) err("diskon", "Diskon melebihi subtotal.");
  return errors;
}

export interface NotaHitung {
  pembayarId: string;
  pajak: number;
  servis: number;
  diskon: number;
  items: readonly { harga: number; peserta: readonly string[] }[];
}

/**
 * Bagian tiap peserta di satu nota: sama dengan split bill (porsi item dibagi rata antar pemakai, pajak/servis/diskon
 * proporsional), tapi sisa pembulatan masuk ke pembayar nota.
 */
export function bagianNota(nota: NotaHitung, pesertaIds: readonly string[]): { total: number; bagian: Map<string, number> } {
  const indeks = new Map(pesertaIds.map((id, i) => [id, i]));
  const items = nota.items.map((it) => ({ harga: it.harga, peserta: it.peserta.map((p) => indeks.get(p) ?? -1) }));
  const hasil = hitungBagian({ items, pajak: nota.pajak, servis: nota.servis, diskon: nota.diskon }, pesertaIds.length, Math.max(0, indeks.get(nota.pembayarId) ?? 0));
  return { total: hasil.total, bagian: new Map(pesertaIds.map((id, i) => [id, hasil.nominal[i]])) };
}

export interface SaldoPeserta {
  id: string;
  /** Total nota yang dibayar orang ini. */
  dibayar: number;
  /** Total bagiannya dari semua nota. */
  bagian: number;
  /** Pelunasan yang sudah dia kirim / terima. */
  dikirim: number;
  diterima: number;
  /** + = masih harus menerima, − = masih harus transfer. */
  sisa: number;
}

export interface Transfer {
  dariId: string;
  keId: string;
  nominal: number;
}

/** Saldo tiap peserta dari semua nota dan pelunasan yang sudah tercatat. */
export function hitungSaldo(pesertaIds: readonly string[], nota: readonly NotaHitung[], bayar: readonly Transfer[]): SaldoPeserta[] {
  const saldo = new Map(pesertaIds.map((id) => [id, { id, dibayar: 0, bagian: 0, dikirim: 0, diterima: 0, sisa: 0 }]));
  for (const n of nota) {
    const { total, bagian } = bagianNota(n, pesertaIds);
    const pembayar = saldo.get(n.pembayarId);
    if (pembayar) pembayar.dibayar += total;
    for (const [id, x] of bagian) saldo.get(id)!.bagian += x;
  }
  for (const b of bayar) {
    const dari = saldo.get(b.dariId);
    const ke = saldo.get(b.keId);
    if (dari) dari.dikirim += b.nominal;
    if (ke) ke.diterima += b.nominal;
  }
  for (const s of saldo.values()) s.sisa = s.dibayar - s.bagian + s.dikirim - s.diterima;
  return [...saldo.values()];
}

/**
 * Saran transfer paling sedikit (greedy): yang paling banyak berutang membayar ke yang paling banyak harus menerima,
 * diulang sampai semua nol. Paling banyak (jumlah orang − 1) transfer. Urutan seri mengikuti urutan peserta.
 */
export function saranTransfer(saldo: readonly SaldoPeserta[]): Transfer[] {
  const urut = (xs: { id: string; n: number; i: number }[]) => xs.sort((a, b) => b.n - a.n || a.i - b.i);
  const utang = urut(saldo.map((s, i) => ({ id: s.id, n: -s.sisa, i })).filter((x) => x.n > 0));
  const piutang = urut(saldo.map((s, i) => ({ id: s.id, n: s.sisa, i })).filter((x) => x.n > 0));
  const hasil: Transfer[] = [];
  let a = 0;
  let b = 0;
  while (a < utang.length && b < piutang.length) {
    const n = Math.min(utang[a].n, piutang[b].n);
    hasil.push({ dariId: utang[a].id, keId: piutang[b].id, nominal: n });
    utang[a].n -= n;
    piutang[b].n -= n;
    if (utang[a].n === 0) a++;
    if (piutang[b].n === 0) b++;
  }
  return hasil;
}

/** Transaksi yang dibuat trip hanya bisa diubah lewat halaman Trip. */
export function assertBukanTrip(t: T, trip: Row<"Trip">[], nota: Row<"TripNota">[], bayar: Row<"TripBayar">[]) {
  const milik = (r: { data: { transaksi_id: string; transaksi_talangan_id: string } }) => r.data.transaksi_id === t.id || r.data.transaksi_talangan_id === t.id;
  const tripId = nota.find(milik)?.data.trip_id ?? bayar.find(milik)?.data.trip_id;
  if (!tripId) return;
  const nama = trip.find((r) => r.data.id === tripId)?.data.nama ?? "";
  throw new AppError(409, `Transaksi ini bagian dari trip ${nama}. Ubah lewat halaman Trip.`);
}

/**
 * Bagian kategori trip tiap transaksi keluar saya (nota yang saya bayar lalu pelunasan yang saya kirim, urutan tetap).
 * Σ = min(bagian saya, Σ nominal), proporsional terhadap nominal (dibulatkan ke bawah), sisa pembulatan ke transaksi
 * terakhir; tidak pernah minus atau melebihi nominal transaksinya. Sisanya tiap transaksi = talangan.
 */
export function bagiKategoriTrip(nominal: readonly number[], bagianSaya: number): number[] {
  const total = nominal.reduce((a, n) => a + n, 0);
  const target = Math.max(0, Math.min(bagianSaya, total));
  if (total <= 0) return nominal.map(() => 0);
  const hasil = nominal.map((n) => Math.floor((n * target) / total));
  let sisa = target - hasil.reduce((a, n) => a + n, 0);
  for (let i = hasil.length - 1; i >= 0 && sisa > 0; i--) {
    const tambah = Math.min(sisa, nominal[i] - hasil[i]);
    hasil[i] += tambah;
    sisa -= tambah;
  }
  return hasil;
}

/** Tabel trip yang dibutuhkan untuk menghitung saldo & saran transfer. */
export interface TripIsi {
  peserta: Row<"TripPeserta">[];
  nota: Row<"TripNota">[];
  item: Row<"TripItem">[];
  bayar: Row<"TripBayar">[];
}

const urutan = (a: { data: { urutan: number | null } }, b: { data: { urutan: number | null } }) => (a.data.urutan ?? 0) - (b.data.urutan ?? 0);
const idsPeserta = (csv: string) => csv.split(",").filter(Boolean);

/** Peserta satu trip, urut tampil. */
export const pesertaTrip = (s: Pick<TripIsi, "peserta">, tripId: string) => s.peserta.filter((r) => r.data.trip_id === tripId).sort(urutan).map((r) => r.data);

export function notaHitung(s: Pick<TripIsi, "item">, n: Row<"TripNota">["data"]): NotaHitung {
  return {
    pembayarId: n.pembayar_id,
    pajak: n.pajak ?? 0,
    servis: n.servis ?? 0,
    diskon: n.diskon ?? 0,
    items: s.item
      .filter((r) => r.data.nota_id === n.id)
      .sort(urutan)
      .map((r) => ({ harga: r.data.harga ?? 0, peserta: idsPeserta(r.data.peserta) })),
  };
}

/** Saldo tiap peserta satu trip dari semua nota dan pelunasan yang tercatat. */
export function saldoTrip(s: TripIsi, t: { id: string }): SaldoPeserta[] {
  const ids = pesertaTrip(s, t.id).map((p) => p.id);
  const bayar = s.bayar.filter((r) => r.data.trip_id === t.id).map((r) => ({ dariId: r.data.dari_id, keId: r.data.ke_id, nominal: r.data.nominal ?? 0 }));
  const nota = s.nota.filter((r) => r.data.trip_id === t.id).sort(urutan).map((r) => notaHitung(s, r.data));
  return hitungSaldo(ids, nota, bayar);
}
