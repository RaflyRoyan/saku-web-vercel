import type { Trip } from "../hooks/useTrip";

/**
 * Kode kategori sistem arus kas: mengubah saldo, tapi bukan pemasukan/pengeluaran (tidak dianggarkan).
 * Sama dengan server/services/utang-kode.ts `KODE_ARUS_KAS`.
 */
export const KODE_ARUS_KAS: ReadonlySet<string> = new Set(["UTANG_TERIMA", "UTANG_BAYAR", "PIUTANG_BERI", "PIUTANG_TERIMA", "TALANGAN", "PATUNGAN"]);

/** Talangan trip = Σ keluar saya (nota yang saya bayar + pelunasan yang saya kirim) − bagian saya, minimal 0. */
export function talanganTrip(t: Pick<Trip, "peserta" | "nota" | "bayar" | "bagianSaya">): number {
  const saya = t.peserta.find((p) => p.saya)?.id;
  const keluar = t.nota.filter((n) => n.pembayarId === saya).reduce((a, n) => a + n.total, 0) + t.bayar.filter((b) => b.dariId === saya).reduce((a, b) => a + b.nominal, 0);
  return Math.max(0, keluar - t.bagianSaya);
}
