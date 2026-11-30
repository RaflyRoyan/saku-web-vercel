// Rumus jadwal cicilan utang/piutang. Fungsi murni (tanpa DB) supaya bisa diport 1:1 ke Dart.
// Uang = bilangan bulat rupiah; pembulatan Math.round, pembagian rata Math.floor + sisa ke cicilan terakhir.
import { addMonths, jatuhTempo } from "./berulang.js";

export type MetodeBunga = "tanpa" | "flat" | "anuitas";

export interface JadwalInput {
  pokok: number;
  /** yyyy-MM-dd, tanggal utang dibuat. Cicilan ke-1 jatuh tempo di bulan berikutnya. */
  tanggal: string;
  metodeBunga: MetodeBunga;
  /** Persen per tahun × 100 (12% = 1200). */
  bungaBps: number;
  /** 0 = tanpa cicilan. */
  tenorBulan: number;
  /** 1–31. */
  tglJatuhTempo: number;
}

export interface BarisJadwal {
  noUrut: number;
  jatuhTempo: string;
  pokok: number;
  bunga: number;
}

export function hitungJadwal(input: JadwalInput): BarisJadwal[] {
  const { pokok, tenorBulan: tenor } = input;
  if (tenor <= 0) return [];
  const bulanAwal = input.tanggal.slice(0, 7);
  const tempo = (k: number) => jatuhTempo(input.tglJatuhTempo, addMonths(bulanAwal, k));
  const baris: BarisJadwal[] = [];

  if (input.metodeBunga === "anuitas") {
    const r = input.bungaBps / 10000 / 12;
    const pmt = Math.round((pokok * r) / (1 - (1 + r) ** -tenor));
    let sisa = pokok;
    for (let k = 1; k <= tenor; k++) {
      const bunga = Math.round(sisa * r);
      const pokokK = k === tenor ? sisa : Math.min(Math.max(pmt - bunga, 0), sisa);
      baris.push({ noUrut: k, jatuhTempo: tempo(k), pokok: pokokK, bunga });
      sisa -= pokokK;
    }
    return baris;
  }

  const bungaTotal = input.metodeBunga === "flat" ? Math.round((pokok * input.bungaBps * tenor) / 120000) : 0;
  const pokokRata = Math.floor(pokok / tenor);
  const bungaRata = Math.floor(bungaTotal / tenor);
  for (let k = 1; k <= tenor; k++) {
    const akhir = k === tenor;
    baris.push({
      noUrut: k,
      jatuhTempo: tempo(k),
      pokok: akhir ? pokok - pokokRata * (tenor - 1) : pokokRata,
      bunga: akhir ? bungaTotal - bungaRata * (tenor - 1) : bungaRata,
    });
  }
  return baris;
}

export function totalJadwal(j: readonly BarisJadwal[]): { totalPokok: number; totalBunga: number; totalBayar: number } {
  const totalPokok = j.reduce((n, b) => n + b.pokok, 0);
  const totalBunga = j.reduce((n, b) => n + b.bunga, 0);
  return { totalPokok, totalBunga, totalBayar: totalPokok + totalBunga };
}
