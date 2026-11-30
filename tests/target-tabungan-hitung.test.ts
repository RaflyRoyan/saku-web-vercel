import { describe, it, expect } from "vitest";
import { belumDialokasikan, hitungTarget, terkumpulPerTarget, type BarisGerak } from "../server/services/target-tabungan";

const HARI = "2026-11-30";
const hitung = (nominalTarget: number, terkumpul: number, tenggat: string | null, hari = HARI) =>
  hitungTarget({ nominalTarget, terkumpul, tenggat, hari });

describe("hitungTarget", () => {
  it("berjalan: persen, sisa bulan, saran per bulan", () => {
    expect(hitung(12_000_000, 3_000_000, "2027-03-15")).toEqual({ persen: 25, status: "berjalan", sisaBulan: 4, sarankanPerBulan: 2_250_000 });
  });
  it("saran per bulan dibulatkan ke atas", () => {
    const h = hitung(1_000_000, 0, "2027-02-28");
    expect(h.sisaBulan).toBe(3);
    expect(h.sarankanPerBulan).toBe(333_334);
  });
  it("tenggat = hari ini masih berjalan, sisa bulan minimal 1", () => {
    expect(hitung(600_000, 100_000, "2026-11-30")).toEqual({ persen: 17, status: "berjalan", sisaBulan: 1, sarankanPerBulan: 500_000 });
  });
  it("tenggat kemarin dan belum tercapai = lewat tenggat, saran = seluruh sisa", () => {
    expect(hitung(5_000_000, 1_000_000, "2026-11-29")).toEqual({ persen: 20, status: "lewat_tenggat", sisaBulan: 1, sarankanPerBulan: 4_000_000 });
  });
  it("tercapai: persen boleh > 100, saran 0", () => {
    expect(hitung(1_000_000, 1_200_000, "2027-06-01")).toEqual({ persen: 120, status: "tercapai", sisaBulan: 7, sarankanPerBulan: 0 });
  });
  it("tercapai menang atas lewat tenggat", () => {
    expect(hitung(1_000_000, 1_000_000, "2026-01-01").status).toBe("tercapai");
  });
  it("tanpa tenggat: sisa bulan null, saran 0", () => {
    expect(hitung(1_000_000, 100_000, null)).toEqual({ persen: 10, status: "berjalan", sisaBulan: null, sarankanPerBulan: 0 });
  });
  it("tenggat lintas tahun", () => {
    expect(hitung(1_000_000, 0, "2027-01-10").sisaBulan).toBe(2);
  });
  it("terkumpul negatif dianggap 0", () => {
    expect(hitung(1_000_000, -50_000, "2027-02-28").persen).toBe(0);
  });
});

const g = (akun_id: string, jenis: string, nominal: number, target_id?: string): BarisGerak => ({ akun_id, jenis, nominal, target_id });

describe("terkumpulPerTarget", () => {
  it("setor + simpan − tarik per target, baris tanpa target diabaikan", () => {
    const rows = [g("AK1", "setor", 500_000, "TT1"), g("AK1", "simpan", 300_000, "TT1"), g("AK1", "tarik", 200_000, "TT1"), g("AK1", "simpan", 100_000, "TT2"), g("AK1", "setor", 900_000), g("AK1", "setor", 900_000, "")];
    expect(terkumpulPerTarget(rows)).toEqual(new Map([["TT1", 600_000], ["TT2", 100_000]]));
  });
});

describe("belumDialokasikan", () => {
  it("hanya baris akun itu tanpa target", () => {
    const rows = [g("AK1", "setor", 1_000_000), g("AK1", "tarik", 300_000), g("AK1", "simpan", 400_000, "TT1"), g("AK2", "setor", 777_000)];
    expect(belumDialokasikan(rows, "AK1")).toBe(700_000);
  });
});
