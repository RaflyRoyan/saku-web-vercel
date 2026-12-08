import { describe, it, expect } from "vitest";
import { AppError } from "../server/common/errors";
import { cekSplit, hitungBagian as hitungServer, type SplitBody } from "../server/services/split";
import { hitungBagian as hitungBrowser } from "../src/lib/splitHitung";

const item = (harga: number, peserta: number[], nama = "Item") => ({ nama, qty: 1, harga, peserta });

describe.each([
  ["server", hitungServer],
  ["browser", hitungBrowser],
] as const)("hitungBagian (%s)", (_, hitungBagian) => {
  it("per item + pajak proporsional; sisa pembulatan ke saya", () => {
    const body = { items: [item(30_000, [0]), item(20_000, [1]), item(10_000, [0, 1, 2])], pajak: 6_000, servis: 0, diskon: 0 };
    expect(hitungBagian(body, 3, 0)).toEqual({ subtotal: 60_000, total: 66_000, nominal: [36_666, 25_667, 3_667] });
  });

  it("bagi rata 100.000 untuk 3 orang", () => {
    const body = { items: [item(100_000, [0, 1, 2])], pajak: 0, servis: 0, diskon: 0 };
    expect(hitungBagian(body, 3, 0)).toEqual({ subtotal: 100_000, total: 100_000, nominal: [33_334, 33_333, 33_333] });
  });

  it("diskon & servis dibagi proporsional", () => {
    const body = { items: [item(25_000, [0]), item(25_000, [1])], pajak: 0, servis: 0, diskon: 10_000 };
    expect(hitungBagian(body, 2, 0).nominal).toEqual([20_000, 20_000]);
    const servis = { items: [item(30_000, [0]), item(10_000, [1])], pajak: 4_000, servis: 2_000, diskon: 0 };
    expect(hitungBagian(servis, 2, 1)).toEqual({ subtotal: 40_000, total: 46_000, nominal: [34_500, 11_500] });
  });

  // Kasus porsi: dipakai juga oleh mobile (lib/split/split_hitung.dart), angka ditulis eksplisit
  it("porsi: 5 Es Teh 25.000, Saya 1 / Najib 2 / Bimo 2 → 5.000 / 10.000 / 10.000", () => {
    const body = { items: [{ harga: 25_000, peserta: [0, 1, 2], porsi: [1, 2, 2] }], pajak: 0, servis: 0, diskon: 0 };
    expect(hitungBagian(body, 3, 0)).toEqual({ subtotal: 25_000, total: 25_000, nominal: [5_000, 10_000, 10_000] });
  });

  it("porsi + item rata + pajak 10% + diskon: Σ = total", () => {
    // Es Teh 25.000 porsi 1/2/2 → 5.000/10.000/10.000; Pizza 90.000 rata → 30.000 ×3; subtotal 115.000
    // pajak 11.500, diskon 5.000 → total 121.500; faktor 121.500/115.000
    const body = {
      items: [
        { harga: 25_000, peserta: [0, 1, 2], porsi: [1, 2, 2] },
        { harga: 90_000, peserta: [0, 1, 2], porsi: null },
      ],
      pajak: 11_500,
      servis: 0,
      diskon: 5_000,
    };
    const hasil = hitungBagian(body, 3, 0);
    expect(hasil).toEqual({ subtotal: 115_000, total: 121_500, nominal: [36_978, 42_261, 42_261] });
    expect(hasil.nominal.reduce((a, b) => a + b, 0)).toBe(hasil.total);
  });

  it("porsi[k] milik peserta[k] walau peserta tidak berurut", () => {
    const body = { items: [{ harga: 30_000, peserta: [2, 0], porsi: [2, 1] }], pajak: 0, servis: 0, diskon: 0 };
    expect(hitungBagian(body, 3, 0).nominal).toEqual([10_000, 0, 20_000]);
  });

  it("porsi semua 1 dengan qty = jumlah orang → sama dengan bagi rata", () => {
    const rata = { items: [{ harga: 100_000, peserta: [0, 1, 2] }], pajak: 0, servis: 0, diskon: 0 };
    const porsi = { items: [{ harga: 100_000, peserta: [0, 1, 2], porsi: [1, 1, 1] }], pajak: 0, servis: 0, diskon: 0 };
    expect(hitungBagian(porsi, 3, 0)).toEqual(hitungBagian(rata, 3, 0));
    expect(hitungBagian(porsi, 3, 0).nominal).toEqual([33_334, 33_333, 33_333]);
  });

  it("tanpa porsi (tidak dikirim / undefined) → hasil identik dengan sebelum perubahan", () => {
    const body = { items: [item(30_000, [0]), item(20_000, [1]), { ...item(10_000, [0, 1, 2]), porsi: undefined }], pajak: 6_000, servis: 0, diskon: 0 };
    expect(hitungBagian(body, 3, 0)).toEqual({ subtotal: 60_000, total: 66_000, nominal: [36_666, 25_667, 3_667] });
  });
});

const valid = (): SplitBody => ({
  nama: "Makan Bakmi",
  akunId: "AK1",
  kategoriId: "KT1",
  akunTerimaId: "AK2",
  pajak: 0,
  servis: 0,
  diskon: 0,
  peserta: [
    { nama: "Saya", saya: true },
    { nama: "Andi", saya: false },
  ],
  items: [item(20_000, [0]), item(15_000, [1])],
});

function errors(body: SplitBody): Record<string, string[]> {
  try {
    cekSplit(body);
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return (e as AppError).errors ?? {};
  }
  return {};
}

describe("cekSplit", () => {
  it("body valid tidak melempar", () => {
    expect(() => cekSplit(valid())).not.toThrow();
  });

  it("aturan validasi → key error per field", () => {
    expect(Object.keys(errors({ ...valid(), items: [] }))).toEqual(["items"]);
    expect(errors({ ...valid(), items: [item(20_000, []), item(15_000, [1, 5]), item(1_000, [0, 0])] })).toMatchObject({
      "items.0.peserta": ["Pilih minimal 1 orang."],
      "items.1.peserta": ["Peserta tidak valid."],
      "items.2.peserta": ["Peserta tidak valid."],
    });
    expect(errors({ ...valid(), peserta: [{ nama: "Saya", saya: true }], items: [item(1_000, [0])] })).toMatchObject({ peserta: ["Minimal 2 orang."] });
    expect(errors({ ...valid(), peserta: [{ nama: "Saya", saya: false }, { nama: "Andi", saya: false }] })).toMatchObject({
      peserta: ["Harus ada tepat 1 peserta \"Saya\"."],
    });
    const dobel = { ...valid(), peserta: [...valid().peserta, { nama: "andi", saya: false }], items: [item(1_000, [0]), item(1_000, [1]), item(1_000, [2])] };
    expect(errors(dobel)).toMatchObject({ "peserta.2.nama": ["Nama andi dobel."] });
  });

  it("peserta tanpa item → 422 di nama peserta", () => {
    const body = { ...valid(), peserta: [...valid().peserta, { nama: "Budi", saya: false }] };
    expect(errors(body)).toEqual({ "peserta.2.nama": ["Budi belum punya item."] });
  });

  it("porsi: panjang beda / jumlah ≠ qty → items.{i}.porsi", () => {
    const esTeh = (porsi: number[], peserta = [0, 1]) => ({ nama: "Es Teh", qty: 5, harga: 25_000, peserta, porsi });
    expect(errors({ ...valid(), items: [esTeh([1, 2, 2])] })).toEqual({ "items.0.porsi": ["Porsi tidak valid."] });
    expect(errors({ ...valid(), items: [esTeh([2, 2])] })).toEqual({ "items.0.porsi": ["Jumlah porsi (4) harus sama dengan jumlah item (5)."] });
    expect(() => cekSplit({ ...valid(), items: [esTeh([2, 3])] })).not.toThrow();
  });

  it("porsi: error peserta didahulukan, porsi tidak dicek", () => {
    const body = { ...valid(), items: [item(1_000, [0, 1]), { nama: "X", qty: 5, harga: 1_000, peserta: [0, 9], porsi: [1] }] };
    expect(errors(body)).toEqual({ "items.1.peserta": ["Peserta tidak valid."] });
  });

  it("diskon melebihi subtotal", () => {
    expect(errors({ ...valid(), diskon: 35_000 })).toEqual({ diskon: ["Diskon melebihi subtotal."] });
  });
});
