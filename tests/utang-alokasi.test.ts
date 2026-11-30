import { describe, expect, it } from "vitest";
import { alokasiBayar, batasBayar, sisaTagihan, type CicilanTagihan } from "../server/services/utang-hitung";

const c = (id: string, o: Partial<CicilanTagihan> = {}): CicilanTagihan => ({ id, pokok: 200_000, bunga: 12_000, terbayarPokok: 0, terbayarBunga: 0, ...o });
const tiga = [c("A"), c("B"), c("C")];

describe("alokasiBayar", () => {
  it("lebih bayar: cicilan berjalan lunas, kelebihan memotong pokok berikutnya (bunga tidak disentuh)", () => {
    expect(alokasiBayar(tiga, 312_000)).toEqual({ alokasi: [{ cicilanId: "A", pokok: 200_000, bunga: 12_000 }, { cicilanId: "B", pokok: 100_000, bunga: 0 }] });
  });
  it("bayar sebagian: bunga dulu lalu pokok", () => {
    expect(alokasiBayar(tiga, 50_000)).toEqual({ alokasi: [{ cicilanId: "A", pokok: 38_000, bunga: 12_000 }] });
    expect(alokasiBayar(tiga, 5_000)).toEqual({ alokasi: [{ cicilanId: "A", pokok: 0, bunga: 5_000 }] });
  });
  it("melewati beberapa cicilan berurutan", () => {
    expect(alokasiBayar([c("A"), c("B"), c("C"), c("D")], 512_000)).toEqual({
      alokasi: [{ cicilanId: "A", pokok: 200_000, bunga: 12_000 }, { cicilanId: "B", pokok: 200_000, bunga: 0 }, { cicilanId: "C", pokok: 100_000, bunga: 0 }],
    });
  });
  it("memperhitungkan yang sudah terbayar dan melewati cicilan yang pokoknya sudah habis", () => {
    const rows = [c("A", { terbayarBunga: 12_000, terbayarPokok: 38_000 }), c("B", { terbayarPokok: 200_000 }), c("C"), c("D")];
    expect(sisaTagihan(rows[0]!)).toBe(162_000);
    expect(alokasiBayar(rows, 200_000)).toEqual({ alokasi: [{ cicilanId: "A", pokok: 162_000, bunga: 0 }, { cicilanId: "C", pokok: 38_000, bunga: 0 }] });
  });
  it("batas = tagihan berjalan + sisa pokok sesudahnya; di atasnya ditolak", () => {
    expect(batasBayar(tiga)).toBe(612_000);
    expect(alokasiBayar(tiga, 612_001)).toEqual({ error: "Nominal melebihi batas Rp 612.000." });
  });
  it("menutup seluruh pokok saat masih ada cicilan sesudahnya → pakai Lunasi", () => {
    expect(alokasiBayar(tiga, 612_000)).toEqual({ error: "Untuk melunasi semuanya, pakai Lunasi." });
    expect(alokasiBayar(tiga, 611_999)).toHaveProperty("alokasi");
  });
  it("cicilan terakhir boleh dibayar penuh", () => {
    expect(alokasiBayar([c("C")], 212_000)).toEqual({ alokasi: [{ cicilanId: "C", pokok: 200_000, bunga: 12_000 }] });
  });
  it("membayar pas tagihan selalu boleh walau cicilan sesudahnya tanpa sisa pokok", () => {
    expect(alokasiBayar([c("A"), c("B", { pokok: 0 })], 212_000)).toHaveProperty("alokasi");
  });
});
