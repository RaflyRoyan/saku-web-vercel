import { describe, it, expect } from "vitest";
import type { Trip } from "../src/hooks/useTrip";
import { KODE_ARUS_KAS, talanganTrip } from "../src/lib/talangan";

const trip = (o: Partial<Trip>) =>
  ({ peserta: [{ id: "S", saya: true }, { id: "B", saya: false }], nota: [], bayar: [], bagianSaya: 0, ...o }) as unknown as Trip;

describe("talanganTrip", () => {
  it("Σ keluar saya (nota dibayar saya + pelunasan dikirim) − bagian saya, tidak minus", () => {
    expect(talanganTrip(trip({ bagianSaya: 100_000, nota: [{ pembayarId: "S", total: 300_000 }] as Trip["nota"] }))).toBe(200_000);
    expect(talanganTrip(trip({ bagianSaya: 100_000, nota: [{ pembayarId: "B", total: 300_000 }] as Trip["nota"], bayar: [{ dariId: "S", keId: "B", nominal: 100_000 }] as Trip["bayar"] }))).toBe(0);
    expect(talanganTrip(trip({ bagianSaya: 100_000, nota: [{ pembayarId: "B", total: 300_000 }] as Trip["nota"] }))).toBe(0);
  });

  it("kode arus kas = pokok utang + talangan + patungan", () => {
    expect([...KODE_ARUS_KAS].sort()).toEqual(["PATUNGAN", "PIUTANG_BERI", "PIUTANG_TERIMA", "TALANGAN", "UTANG_BAYAR", "UTANG_TERIMA"]);
  });
});
