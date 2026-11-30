import { AppError } from "../common/errors.js";
import type { Row } from "../repositories/rows.js";

/** Arus kas pokok: mengubah saldo akun, tapi bukan pemasukan/pengeluaran (tidak masuk ringkasan, anggaran, label). */
export const KODE_UTANG_POKOK: ReadonlySet<string> = new Set(["UTANG_TERIMA", "UTANG_BAYAR", "PIUTANG_BERI", "PIUTANG_TERIMA"]);

/** Semua kategori sistem utang: pokok + bunga. Bunga dihitung biaya/pendapatan biasa. */
export const KODE_UTANG: ReadonlySet<string> = new Set([...KODE_UTANG_POKOK, "BUNGA_UTANG", "BUNGA_PIUTANG"]);

/** ID kategori yang kode sistemnya termasuk `kode`. */
export function idKategoriKode(kategori: readonly Row<"Kategori">[], kode: ReadonlySet<string>): Set<string> {
  return new Set(kategori.filter((k) => kode.has(k.data.kode_sistem)).map((k) => k.data.id));
}

/** Transaksi pokok/bunga utang hanya bisa diubah lewat menu Utang. */
export function assertBukanUtang(t: Row<"Transaksi">["data"], kategori: readonly Row<"Kategori">[]): void {
  if (idKategoriKode(kategori, KODE_UTANG).has(t.kategori_id)) {
    throw new AppError(409, "Transaksi ini bagian dari menu Utang. Ubah lewat menu Utang.");
  }
}
