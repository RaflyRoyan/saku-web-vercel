import { describe, expect, it } from "vitest";
import { hitungJadwal } from "../server/services/utang-hitung";
import { appendRaw, siapkan, sqlTest } from "./helpers";

type Kat = { id: string; kodeSistem: string | null };
type Cicilan = { id: string; noUrut: number; jatuhTempo: string; pokok: number; bunga: number; total: number; status: string; tanggalBayar: string | null };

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
  const buat = (o: Record<string, unknown> = {}) => t.budi.post("/utang", { arah: "utang", pihak: "Andi", pokok: 500_000, akunId: t.akun.BCA, ...o });
  const trx = async () =>
    (await t.budi.get("/transaksi?periodeId=semua")).body.data as { id: string; tipe: string; kodeSistem: string | null; nominal: number; akunId: string; deskripsi: string }[];
  const jumlah = async (tabel: "utang" | "utang_cicilan") => (await sqlTest.unsafe(`select count(*)::int as n from ${tabel}`))[0].n as number;
  return { ...t, kat, uid, periodeId, mentah, ringkasan, bca, buat, trx, jumlah };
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

describe("utang: buat, pratinjau, ubah, hapus", () => {
  it("U1: catatSaldo membuat transaksi UTANG_TERIMA; saldo naik, total masuk tidak", async () => {
    const { buat, trx, bca, ringkasan } = await siap();
    const masuk0 = (await ringkasan()).totalMasuk;
    const r = await buat();
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ sumber: "manual", arah: "utang", pihak: "Andi", pokok: 500_000, terbayar: 0, sisa: 500_000, status: "aktif", tenorBulan: 0, cicilan: [], peringatan: [] });
    const semua = await trx();
    expect(semua).toHaveLength(1);
    expect(semua[0]).toMatchObject({ tipe: "masuk", kodeSistem: "UTANG_TERIMA", nominal: 500_000, deskripsi: "Pinjaman dari Andi" });
    expect(r.body.transaksiId).toBe(semua[0].id);
    expect((await bca()).saldoAkhir).toBe(1_500_000);
    expect((await ringkasan()).totalMasuk).toBe(masuk0);
  });

  it("U1b: catatSaldo=false tidak membuat transaksi", async () => {
    const { buat, trx } = await siap();
    const r = await buat({ catatSaldo: false, akunId: undefined });
    expect(r.status).toBe(201);
    expect(r.body.transaksiId).toBeNull();
    expect(await trx()).toHaveLength(0);
  });

  it("U2: piutang melebihi saldo tetap sukses dengan peringatan saldo", async () => {
    const { buat, trx } = await siap();
    const r = await buat({ arah: "piutang", pihak: "Citra", pokok: 2_000_000 });
    expect(r.status).toBe(201);
    expect(r.body.peringatan).toEqual(["Saldo BCA menjadi minus Rp 1.000.000"]);
    expect((await trx())[0]).toMatchObject({ tipe: "keluar", kodeSistem: "PIUTANG_BERI", deskripsi: "Pinjaman ke Citra" });
  });

  it("U3: jadwal flat & anuitas tersimpan sesuai fungsi hitung, jumlah baris = tenor; pratinjau tidak menyimpan", async () => {
    const { buat, budi, trx, jumlah } = await siap();
    for (const metodeBunga of ["flat", "anuitas"] as const) {
      const o = { pokok: 1_200_000, metodeBunga, bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false, akunId: undefined };
      const r = await buat(o);
      expect(r.status).toBe(201);
      const harap = hitungJadwal({ pokok: 1_200_000, tanggal: "2026-10-30", metodeBunga, bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5 });
      expect(r.body.cicilan).toHaveLength(6);
      expect((r.body.cicilan as Cicilan[]).map((c) => [c.noUrut, c.jatuhTempo, c.pokok, c.bunga])).toEqual(harap.map((b) => [b.noUrut, b.jatuhTempo, b.pokok, b.bunga]));
      expect(r.body.cicilan[0]).toMatchObject({ total: harap[0].pokok + harap[0].bunga, status: "menunggu", tanggalBayar: null });
      expect(r.body).toMatchObject({ cicilanTotal: 6, cicilanLunas: 0, jatuhTempo: "2026-11-05", metodeBunga, bungaBps: 1200, tglJatuhTempo: 5 });
      expect((await budi.get("/utang/" + r.body.id)).body.cicilan).toEqual(r.body.cicilan);

      const pra = await budi.post("/utang/pratinjau-jadwal", o);
      expect(pra.status).toBe(200);
      expect((pra.body.cicilan as Cicilan[]).map((c) => [c.pokok, c.bunga])).toEqual(harap.map((b) => [b.pokok, b.bunga]));
      expect(pra.body.totalBunga).toBe(harap.reduce((n, b) => n + b.bunga, 0));
      expect(pra.body.totalBayar).toBe(1_200_000 + pra.body.totalBunga);
    }
    expect(await trx()).toHaveLength(0);
    // Pratinjau tidak menyimpan: hanya dua utang yang dibuat di atas
    expect(await jumlah("utang")).toBe(2);
    expect(await jumlah("utang_cicilan")).toBe(12);
  });

  it("validasi: bunga tanpa bps/tenor, tenor tanpa tanggal, pokok bukan bilangan bulat, catatSaldo tanpa akun", async () => {
    const { buat } = await siap();
    const a = await buat({ metodeBunga: "flat", bungaBps: 0, tenorBulan: 6, tglJatuhTempo: 5 });
    expect(a.status).toBe(400);
    expect(a.body.errors.bungaBps).toBeDefined();
    const b = await buat({ metodeBunga: "flat", bungaBps: 1200, tenorBulan: 0 });
    expect(b.status).toBe(400);
    expect(b.body.errors.tenorBulan).toBeDefined();
    const c = await buat({ tenorBulan: 3 });
    expect(c.status).toBe(400);
    expect(c.body.errors.tglJatuhTempo).toBeDefined();
    expect((await buat({ pokok: 1.5 })).body.errors.pokok).toBeDefined();
    expect((await buat({ pokok: 0 })).status).toBe(400);
    const d = await buat({ akunId: undefined });
    expect(d.status).toBe(400);
    expect(d.body.errors.akunId).toBeDefined();
  });

  it("U9b: sebelum ada pembayaran, ubah pokok/tenor membuat ulang jadwal dan transaksi awal; catatSaldo=false menghapusnya", async () => {
    const { buat, budi, trx, bca, jumlah, akun } = await siap();
    const r = await buat({ tenorBulan: 2, tglJatuhTempo: 5 });
    const id = r.body.id as string;
    expect(r.body.cicilan).toHaveLength(2);
    const trId = r.body.transaksiId as string;

    const dasar = { arah: "utang", pihak: "Andi", akunId: akun.BCA };
    const u = await budi.put("/utang/" + id, { ...dasar, pokok: 600_000, tenorBulan: 3, tglJatuhTempo: 10 });
    expect(u.status).toBe(200);
    expect(u.body.cicilan).toHaveLength(3);
    expect((u.body.cicilan as Cicilan[]).reduce((n, c) => n + c.pokok, 0)).toBe(600_000);
    expect(u.body.transaksiId).toBe(trId);
    expect((await trx())[0]).toMatchObject({ id: trId, nominal: 600_000 });
    expect((await bca()).saldoAkhir).toBe(1_600_000);
    expect(await jumlah("utang_cicilan")).toBe(3);

    const v = await budi.put("/utang/" + id, { ...dasar, pokok: 600_000, tenorBulan: 3, tglJatuhTempo: 10, catatSaldo: false });
    expect(v.status).toBe(200);
    expect(v.body.transaksiId).toBeNull();
    expect(await trx()).toHaveLength(0);

    const w = await budi.put("/utang/" + id, { ...dasar, pokok: 600_000, tenorBulan: 3, tglJatuhTempo: 10, catatSaldo: true });
    expect(w.status).toBe(200);
    expect(await trx()).toHaveLength(1);
    expect((await bca()).saldoAkhir).toBe(1_600_000);
  });

  it("ubah pihak/keterangan/aktif selalu boleh dan tidak membuat ulang jadwal", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat({ tenorBulan: 2, tglJatuhTempo: 5 });
    const cicilanId = r.body.cicilan[0].id;
    const u = await budi.put("/utang/" + r.body.id, { arah: "utang", pihak: "Andi S.", pokok: 500_000, akunId: akun.BCA, tenorBulan: 2, tglJatuhTempo: 5, keterangan: "Motor", aktif: false });
    expect(u.status).toBe(200);
    expect(u.body).toMatchObject({ pihak: "Andi S.", keterangan: "Motor", aktif: false });
    expect(u.body.cicilan[0].id).toBe(cicilanId);
  });

  it("U10b: hapus utang tanpa pembayaran membersihkan cicilan dan transaksi awal", async () => {
    const { buat, budi, trx, bca, jumlah } = await siap();
    const r = await buat({ tenorBulan: 3, tglJatuhTempo: 5 });
    expect((await budi.del("/utang/" + r.body.id)).status).toBe(204);
    expect((await budi.get("/utang/" + r.body.id)).status).toBe(404);
    expect(await trx()).toHaveLength(0);
    expect(await jumlah("utang_cicilan")).toBe(0);
    expect(await jumlah("utang")).toBe(0);
    expect((await bca()).saldoAkhir).toBe(1_000_000);
  });

  it("U14: ID milik pengguna lain → 404", async () => {
    const { buat, admin } = await siap();
    const r = await buat();
    const body = { arah: "utang", pihak: "X", pokok: 1000, catatSaldo: false };
    expect((await admin.get("/utang/" + r.body.id)).status).toBe(404);
    expect((await admin.put("/utang/" + r.body.id, body)).status).toBe(404);
    expect((await admin.del("/utang/" + r.body.id)).status).toBe(404);
  });

  it("data lama tanpa kategori sistem utang: kategori dibuat otomatis, bukan 500", async () => {
    const { buat, trx } = await siap();
    await sqlTest`delete from kategori where kode_sistem in ('UTANG_TERIMA', 'PIUTANG_BERI')`;
    const r = await buat();
    expect(r.status).toBe(201);
    expect((await trx())[0].kodeSistem).toBe("UTANG_TERIMA");
  });
});
