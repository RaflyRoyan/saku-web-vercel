import { describe, it, expect } from "vitest";
import { aturPorsi, dariSplit, hapusPesertaItem, langkahUntuk, togglePemilik } from "../src/components/split/form";
import type { Split } from "../src/hooks/useSplit";

const esTeh = { nama: "Es Teh", qty: 5, harga: 25_000, peserta: [0, 2], porsi: [2, 3] };

describe("form split: porsi tetap sejajar dengan pemilik", () => {
  it("togglePemilik: tambah orang → porsi 1 di posisi urutnya; lepas → porsinya ikut hilang", () => {
    expect(togglePemilik(esTeh, 1)).toMatchObject({ peserta: [0, 1, 2], porsi: [2, 1, 3] });
    expect(togglePemilik(esTeh, 0)).toMatchObject({ peserta: [2], porsi: [3] });
    expect(togglePemilik({ ...esTeh, porsi: null }, 1)).toMatchObject({ peserta: [0, 1, 2], porsi: null });
  });

  it("hapusPesertaItem: indeks bergeser, porsi orang yang dihapus hilang", () => {
    expect(hapusPesertaItem(esTeh, 0)).toMatchObject({ peserta: [1], porsi: [3] });
    expect(hapusPesertaItem({ ...esTeh, porsi: undefined }, 1)).toEqual({ ...esTeh, peserta: [0, 1], porsi: undefined });
  });

  it("aturPorsi: mode aktif = semua 1, nonaktif = null", () => {
    expect(aturPorsi(esTeh, true).porsi).toEqual([1, 1]);
    expect(aturPorsi(esTeh, false).porsi).toBeNull();
  });

  it("dariSplit: porsi dari server dipetakan sejajar dengan indeks peserta", () => {
    const s = {
      peserta: [
        { id: "P1", nama: "Saya", saya: true, lunas: true },
        { id: "P2", nama: "Najib", saya: false, lunas: false },
      ],
      items: [
        { id: "I1", nama: "Es Teh", qty: 3, harga: 15_000, peserta: ["P1", "P2"], porsi: [1, 2] },
        { id: "I2", nama: "Pizza", qty: 1, harga: 50_000, peserta: ["P1", "P2"], porsi: null },
      ],
    } as unknown as Split;
    expect(dariSplit(s).items).toEqual([
      { nama: "Es Teh", qty: 3, harga: 15_000, peserta: [0, 1], porsi: [1, 2] },
      { nama: "Pizza", qty: 1, harga: 50_000, peserta: [0, 1], porsi: null },
    ]);
  });
});

describe("langkahUntuk", () => {
  it("error pemilik & porsi item → langkah Peserta; field item lain → langkah Item", () => {
    expect(langkahUntuk("items.0.porsi")).toBe(2);
    expect(langkahUntuk("items.3.peserta")).toBe(2);
    expect(langkahUntuk("items.0.harga")).toBe(1);
    expect(langkahUntuk("akunTerimaId")).toBe(3);
  });
});
