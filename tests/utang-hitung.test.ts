import { describe, expect, it } from "vitest";
import { hitungJadwal, totalJadwal, type JadwalInput } from "../server/services/utang-hitung";

const dasar: JadwalInput = { pokok: 1_200_000, tanggal: "2026-10-30", metodeBunga: "tanpa", bungaBps: 0, tenorBulan: 6, tglJatuhTempo: 5 };

describe("hitungJadwal", () => {
  it("flat 1.200.000 / 12% / 6 bulan: tiap cicilan pokok 200.000 + bunga 12.000", () => {
    const j = hitungJadwal({ ...dasar, metodeBunga: "flat", bungaBps: 1200 });
    expect(j).toHaveLength(6);
    for (const b of j) expect([b.pokok, b.bunga]).toEqual([200_000, 12_000]);
    expect(j.map((b) => b.jatuhTempo)).toEqual(["2026-11-05", "2026-12-05", "2027-01-05", "2027-02-05", "2027-03-05", "2027-04-05"]);
    expect(j.map((b) => b.noUrut)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("anuitas 1.200.000 / 12% / 6 bulan: angsuran 207.058, Σ pokok = pokok", () => {
    const j = hitungJadwal({ ...dasar, metodeBunga: "anuitas", bungaBps: 1200 });
    expect(j).toHaveLength(6);
    for (const b of j.slice(0, 5)) expect(b.pokok + b.bunga).toBe(207_058);
    expect(j.reduce((n, b) => n + b.pokok, 0)).toBe(1_200_000);
    expect(j[0].bunga).toBe(12_000);
    const t = totalJadwal(j);
    expect(t.totalPokok).toBe(1_200_000);
    expect(t.totalBunga).toBeGreaterThan(41_000);
    expect(t.totalBunga).toBeLessThan(43_000);
    expect(t.totalBayar).toBe(t.totalPokok + t.totalBunga);
  });

  it("tanpa bunga: sisa pembulatan ke cicilan terakhir", () => {
    const j = hitungJadwal({ ...dasar, pokok: 1_000_000, tenorBulan: 3 });
    expect(j.map((b) => b.pokok)).toEqual([333_333, 333_333, 333_334]);
    expect(j.every((b) => b.bunga === 0)).toBe(true);
  });

  it("flat: sisa bunga ke cicilan terakhir", () => {
    const j = hitungJadwal({ ...dasar, pokok: 1_000_000, tenorBulan: 3, metodeBunga: "flat", bungaBps: 1000 });
    expect(j.map((b) => b.bunga)).toEqual([8333, 8333, 8334]);
  });

  it("tenor 1: satu baris pokok penuh (flat & anuitas)", () => {
    for (const metodeBunga of ["flat", "anuitas"] as const) {
      const j = hitungJadwal({ ...dasar, tenorBulan: 1, metodeBunga, bungaBps: 1200 });
      expect(j).toHaveLength(1);
      expect(j[0].pokok).toBe(1_200_000);
    }
  });

  it("tenor 0: jadwal kosong", () => {
    expect(hitungJadwal({ ...dasar, tenorBulan: 0 })).toEqual([]);
  });

  it("tgl 31 dipotong ke akhir bulan, termasuk Februari", () => {
    const j = hitungJadwal({ ...dasar, tanggal: "2027-01-10", tenorBulan: 2, tglJatuhTempo: 31 });
    expect(j.map((b) => b.jatuhTempo)).toEqual(["2027-02-28", "2027-03-31"]);
    const k = hitungJadwal({ ...dasar, tanggal: "2027-12-31", tenorBulan: 3, tglJatuhTempo: 30 });
    expect(k.map((b) => b.jatuhTempo)).toEqual(["2028-01-30", "2028-02-29", "2028-03-30"]);
  });

  it("invarian: Σ pokok = pokok, pokok ≥ 0, panjang = tenor, bps tinggi", () => {
    for (const metodeBunga of ["tanpa", "flat", "anuitas"] as const) {
      for (const pokok of [1, 7, 999_999, 12_345_678]) {
        for (const tenorBulan of [1, 2, 7, 24, 60]) {
          for (const bungaBps of [1, 1200, 10_000, 100_000]) {
            const j = hitungJadwal({ ...dasar, pokok, tenorBulan, metodeBunga, bungaBps });
            expect(j).toHaveLength(tenorBulan);
            expect(j.reduce((n, b) => n + b.pokok, 0)).toBe(pokok);
            expect(j.every((b) => b.pokok >= 0 && b.bunga >= 0)).toBe(true);
          }
        }
      }
    }
  });
});
