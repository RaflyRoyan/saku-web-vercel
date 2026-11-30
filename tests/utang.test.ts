import { describe, expect, it } from "vitest";
import { appendRaw, siapkan } from "./helpers";

type Kat = { id: string; kodeSistem: string | null };

async function siap() {
  const t = await siapkan();
  await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] });
  const kategori = (await t.admin.get("/kategori")).body as Kat[];
  const kat = (kode: string) => kategori.find((k) => k.kodeSistem === kode)!.id;
  const uid = (await t.budi.get("/auth/me")).body.id as string;
  const periodeId = (await t.budi.get("/periode/aktif")).body.id as string;
  /** Transaksi mentah dengan kategori sistem, tanpa lewat route utang. */
  const mentah = async (id: string, kode: string, tipe: "masuk" | "keluar", nominal: number) => {
    await appendRaw(t.store, "Transaksi", [[id, uid, periodeId, "2026-10-30", tipe, t.akun.BCA, "", kat(kode), nominal, 0, "mentah", "", "budi"]]);
  };
  const ringkasan = async () => (await t.budi.get(`/periode/${periodeId}/ringkasan`)).body;
  const bca = async () => (await ringkasan()).perAkun.find((a: { akunId: string }) => a.akunId === t.akun.BCA);
  return { ...t, kat, uid, periodeId, mentah, ringkasan, bca };
}

describe("kategori sistem utang", () => {
  it("U11a: POST /transaksi dengan kategori sistem utang ditolak", async () => {
    const { budi, kat, akun } = await siap();
    for (const [kode, tipe] of [["UTANG_TERIMA", "masuk"], ["UTANG_BAYAR", "keluar"], ["PIUTANG_BERI", "keluar"], ["PIUTANG_TERIMA", "masuk"], ["BUNGA_UTANG", "keluar"], ["BUNGA_PIUTANG", "masuk"]] as const) {
      const r = await budi.post("/transaksi", { tipe, akunId: akun.BCA, kategoriId: kat(kode), nominal: 1000 });
      expect(r.status, kode).toBe(400);
      expect(r.body.errors.kategoriId, kode).toEqual(["Kategori ini hanya untuk menu Utang."]);
    }
  });

  it("U11b: transaksi pokok terkunci (PUT/DELETE 409) tapi label bulk boleh; saldo naik, total masuk tidak", async () => {
    const { budi, mentah, bca, ringkasan } = await siap();
    const sebelum = await ringkasan();
    await mentah("TR-utang1", "UTANG_TERIMA", "masuk", 500_000);
    const body = { tipe: "masuk", akunId: "x", nominal: 1 };
    expect((await budi.put("/transaksi/TR-utang1", body)).status).toBe(409);
    expect((await budi.del("/transaksi/TR-utang1")).status).toBe(409);
    expect((await budi.put("/transaksi/label", { ids: ["TR-utang1"], label: "Pinjaman" })).status).toBe(200);

    const sesudah = await ringkasan();
    const a = await bca();
    expect(a.saldoAkhir).toBe(1_500_000);
    expect(a.utangMasuk).toBe(500_000);
    expect(a.utangKeluar).toBe(0);
    expect(a.masuk).toBe(0);
    expect(sesudah.totalMasuk).toBe(sebelum.totalMasuk);
    expect(sesudah.pemasukanPerKategori).toEqual([]);
  });

  it("U11c: bunga tetap masuk pengeluaran, pokok keluar tidak", async () => {
    const { mentah, bca, ringkasan } = await siap();
    await mentah("TR-pokok", "UTANG_BAYAR", "keluar", 200_000);
    await mentah("TR-bunga", "BUNGA_UTANG", "keluar", 12_000);
    const r = await ringkasan();
    expect(r.totalPengeluaran).toBe(12_000);
    expect(r.pengeluaranPerKategori).toHaveLength(1);
    expect((await bca()).saldoAkhir).toBe(1_000_000 - 200_000 - 12_000);
  });
});
