import { describe, expect, it, vi } from "vitest";
import { barisDari } from "./helpers";
import { siap, type Cicilan } from "./utang-siap";

const ANUITAS = { pokok: 1_200_000, metodeBunga: "anuitas", bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false };

describe("bayar cicilan", () => {
  it("U4: bayar cicilan membuat transaksi pokok + bunga; bunga masuk anggaran, pokok tidak", async () => {
    const { buat, budi, trx, ringkasan, periodeId, akun } = await siap();
    const r = await buat(ANUITAS);
    const c1 = r.body.cicilan[0] as Cicilan;
    const res = await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA });
    expect(res.status).toBe(201);
    expect(res.body.cicilanLunas).toBe(1);
    expect(res.body.terbayar).toBe(c1.pokok);
    expect(res.body.cicilan[0]).toMatchObject({ status: "lunas", tanggalBayar: "2026-10-30" });
    expect(res.body.pembayaran[0]).toMatchObject({ akunId: akun.BCA, jenis: "cicilan" });

    const semua = await trx();
    expect(semua).toHaveLength(2);
    const pokok = semua.find((t) => t.kodeSistem === "UTANG_BAYAR")!;
    const bunga = semua.find((t) => t.kodeSistem === "BUNGA_UTANG")!;
    expect(pokok).toMatchObject({ tipe: "keluar", nominal: c1.pokok, deskripsi: "Bayar utang Andi (1/6)" });
    expect(bunga).toMatchObject({ tipe: "keluar", nominal: 12_000, deskripsi: "Bunga utang Andi (1/6)" });

    expect((await ringkasan()).totalPengeluaran).toBe(12_000);
    const anggaran = (await budi.get(`/periode/${periodeId}/anggaran`)).body;
    expect(anggaran.total.terpakai).toBe(12_000);
  });

  it("U5: bayar cicilan melompat urutan → 409; sudah lunas → 409", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat(ANUITAS);
    const [c1, c2] = r.body.cicilan as Cicilan[];
    const lompat = await budi.post(`/utang/cicilan/${c2.id}/bayar`, { akunId: akun.BCA });
    expect(lompat.status).toBe(409);
    expect((await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA })).status).toBe(201);
    // Retry jaringan: cicilan yang sama dua kali, cicilan 2 tidak ikut terbayar
    const ulang = await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA });
    expect(ulang.status).toBe(409);
    const detail = (await budi.get("/utang/" + r.body.id)).body;
    expect(detail.cicilanLunas).toBe(1);
  });

  it("U6: batalkan pembayaran hanya yang terakhir; transaksi terhapus, bunga kembali ke jadwal", async () => {
    const { buat, budi, trx, akun } = await siap();
    const r = await buat(ANUITAS);
    const [c1, c2] = r.body.cicilan as Cicilan[];
    await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA });
    await budi.post(`/utang/cicilan/${c2.id}/bayar`, { akunId: akun.BCA });
    expect(await trx()).toHaveLength(4);

    expect((await budi.del(`/utang/cicilan/${c1.id}/bayar`)).status).toBe(409);
    const batal = await budi.del(`/utang/cicilan/${c2.id}/bayar`);
    expect(batal.status).toBe(200);
    expect(batal.body.cicilan[1]).toMatchObject({ status: "menunggu", bunga: c2.bunga, bungaJadwal: c2.bunga, tanggalBayar: null });
    expect(await trx()).toHaveLength(2);
    // Yang belum dibayar tidak bisa dibatalkan
    expect((await budi.del(`/utang/cicilan/${c2.id}/bayar`)).status).toBe(409);
    expect((await budi.del(`/utang/cicilan/${c1.id}/bayar`)).status).toBe(200);
    expect(await trx()).toHaveLength(0);
  });

  it("piutang: pokok masuk PIUTANG_TERIMA, bunga masuk BUNGA_PIUTANG", async () => {
    const { buat, budi, trx, akun } = await siap();
    const r = await buat({ ...ANUITAS, arah: "piutang", pihak: "Citra" });
    await budi.post(`/utang/cicilan/${r.body.cicilan[0].id}/bayar`, { akunId: akun.BCA });
    const semua = await trx();
    expect(semua.find((t) => t.kodeSistem === "PIUTANG_TERIMA")).toMatchObject({ tipe: "masuk", deskripsi: "Terima cicilan Citra (1/6)" });
    expect(semua.find((t) => t.kodeSistem === "BUNGA_PIUTANG")).toMatchObject({ tipe: "masuk", deskripsi: "Bunga piutang Citra (1/6)" });
  });

  it("akun dinonaktifkan setelah utang dibuat → bayar ditolak 400 akunId; tanggal sebelum utang → 400 tanggal", async () => {
    const { buat, budi, admin, akun } = await siap();
    const r = await buat(ANUITAS);
    const c1 = r.body.cicilan[0] as Cicilan;
    const lebihAwal = await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA, tanggal: "2026-10-26" });
    expect(lebihAwal.status).toBe(400);
    expect(lebihAwal.body.errors.tanggal).toEqual(["Tanggal bayar tidak boleh sebelum tanggal utang."]);

    // Akun Mandiri tanpa saldo boleh dinonaktifkan
    await admin.put(`/akun/${akun.Mandiri}/aktif`, { aktif: false });
    const mati = await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.Mandiri });
    expect(mati.status).toBe(400);
    expect(mati.body.errors.akunId).toBeDefined();
    expect((await budi.get("/utang/" + r.body.id)).body.cicilanLunas).toBe(0);
  });

  it("bayar di periode yang sudah ditutup menghitung ulang setor tabungan periode itu", async () => {
    const { buat, budi, clock, akun, periodeId } = await siap();
    const r = await buat({ ...ANUITAS, tanggal: "2026-10-25" });
    clock.set("2026-11-25T03:00:00Z");
    expect((await budi.post("/periode/mulai", { saldoAwal: [{ akunId: akun.BCA, saldo: 0 }] })).status).toBe(201);
    const setor = async () => ((await budi.get(`/periode/${periodeId}/ringkasan`)).body.setorTabungan as { akunId: string; nominal: number }[]).find((s) => s.akunId === akun.BCA)!.nominal;
    expect(await setor()).toBe(1_000_000);
    const c1 = r.body.cicilan[0] as Cicilan;
    const res = await budi.post(`/utang/cicilan/${c1.id}/bayar`, { akunId: akun.BCA, tanggal: "2026-10-27" });
    expect(res.status).toBe(201);
    expect(await setor()).toBe(1_000_000 - c1.pokok - c1.bunga);
  });
});

describe("bayar bebas & lunasi", () => {
  it("U7: bayar bebas > sisa → 422; sisa & status turunan; lunas saat sisa 0; batal pembayaran terakhir", async () => {
    const { buat, budi, trx, akun } = await siap();
    const r = await buat({ pokok: 300_000, catatSaldo: false, akunId: undefined });
    const id = r.body.id as string;
    const lebih = await budi.post(`/utang/${id}/bayar`, { nominal: 400_000, akunId: akun.BCA });
    expect(lebih.status).toBe(422);
    expect(lebih.body.errors.nominal).toBeDefined();
    expect((await budi.post(`/utang/${id}/bayar`, { nominal: 0, akunId: akun.BCA })).status).toBe(400);

    const a = await budi.post(`/utang/${id}/bayar`, { nominal: 100_000, akunId: akun.BCA });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ terbayar: 100_000, sisa: 200_000, status: "aktif" });
    expect(a.body.cicilan).toEqual([]);
    expect(a.body.pembayaran).toHaveLength(1);
    expect(a.body.pembayaran[0]).toMatchObject({ jenis: "bebas", pokok: 100_000, bunga: 0, alokasi: [] });
    expect((await trx())[0]).toMatchObject({ kodeSistem: "UTANG_BAYAR", nominal: 100_000, deskripsi: "Bayar utang Andi" });

    const b = await budi.post(`/utang/${id}/bayar`, { nominal: 200_000, akunId: akun.BCA });
    expect(b.body).toMatchObject({ sisa: 0, status: "lunas" });
    expect((await budi.post(`/utang/${id}/bayar`, { nominal: 1, akunId: akun.BCA })).status).toBe(422);

    const batal = await budi.del(`/utang/pembayaran/${b.body.pembayaran[1].id}`);
    expect(batal.status).toBe(200);
    expect(batal.body).toMatchObject({ sisa: 200_000, status: "aktif" });
    expect(batal.body.pembayaran).toHaveLength(1);
    expect(await trx()).toHaveLength(1);
    // Pembayaran pertama bukan yang terakhir lagi? Sekarang ia satu-satunya, jadi boleh
    expect((await budi.del(`/utang/pembayaran/${batal.body.pembayaran[0].id}`)).status).toBe(200);
    expect(await trx()).toHaveLength(0);
  });

  it("bayar bebas pada utang bercicilan → 409", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat(ANUITAS);
    expect((await budi.post(`/utang/${r.body.id}/bayar`, { nominal: 1000, akunId: akun.BCA })).status).toBe(409);
  });

  it("U8: lunasi dipercepat — bunga hanya untuk cicilan yang sudah jatuh tempo, sisanya 0 dengan bungaJadwal tetap", async () => {
    const { buat, budi, trx, akun } = await siap();
    // Jatuh tempo: 5 Sep, 5 Okt (sudah lewat), 5 Nov, 5 Des, 5 Jan, 5 Feb
    const r = await buat({ arah: "piutang", pokok: 1_200_000, tanggal: "2026-08-01", metodeBunga: "flat", bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false });
    const res = await budi.post(`/utang/${r.body.id}/lunasi`, { tanggal: "2026-10-30", akunId: akun.BCA });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "lunas", sisa: 0, terbayar: 1_200_000, cicilanLunas: 6 });
    const cicilan = res.body.cicilan as Cicilan[];
    expect(cicilan.map((c) => c.bunga)).toEqual([12_000, 12_000, 0, 0, 0, 0]);
    expect(cicilan.map((c) => (c as Cicilan & { bungaJadwal: number }).bungaJadwal)).toEqual(Array(6).fill(12_000));
    const semua = await trx();
    expect(semua.filter((t) => t.kodeSistem === "PIUTANG_TERIMA").map((t) => t.nominal)).toEqual([1_200_000]);
    expect(semua.filter((t) => t.kodeSistem === "BUNGA_PIUTANG").map((t) => t.nominal)).toEqual([24_000]);
    expect((await budi.post(`/utang/${r.body.id}/lunasi`, { tanggal: "2026-10-30", akunId: akun.BCA })).status).toBe(409);
  });

  it("U8: lunasi atomik — gagal di tengah → tidak ada perubahan", async () => {
    const { buat, budi, trx, akun, store } = await siap();
    const r = await buat({ pokok: 1_200_000, tanggal: "2026-08-01", metodeBunga: "flat", bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false });
    const asli = store.batch.bind(store);
    const spy = vi.spyOn(store, "batch").mockImplementationOnce((ops) =>
      // Operasi terakhir melanggar foreign key sehingga seluruh transaksi database dibatalkan
      asli([...ops, { jenis: "insert", tabel: "Pengaturan", baris: [barisDari("Pengaturan", ["PG-gagal", "US-tidakada", "k", "v"])] }]),
    );
    const res = await budi.post(`/utang/${r.body.id}/lunasi`, { tanggal: "2026-10-30", akunId: akun.BCA });
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(await trx()).toHaveLength(0);
    const detail = (await budi.get("/utang/" + r.body.id)).body;
    expect(detail).toMatchObject({ cicilanLunas: 0, status: "terlambat" });
    expect((detail.cicilan as Cicilan[]).every((c) => c.status === "menunggu")).toBe(true);
  });

  it("lunasi utang tanpa cicilan membayar seluruh sisa", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat({ pokok: 300_000, catatSaldo: false, akunId: undefined });
    await budi.post(`/utang/${r.body.id}/bayar`, { nominal: 100_000, akunId: akun.BCA });
    const res = await budi.post(`/utang/${r.body.id}/lunasi`, { tanggal: "2026-10-30", akunId: akun.BCA });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sisa: 0, status: "lunas", terbayar: 300_000 });
    expect(res.body.pembayaran.map((p: { jenis: string; pokok: number }) => [p.jenis, p.pokok])).toEqual([["bebas", 100_000], ["lunasi", 200_000]]);
  });
});

describe("utang berpembayaran dikunci", () => {
  it("U9a: setelah ada pembayaran ubah pokok → 409; ubah pihak saja → 200", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat({ ...ANUITAS, akunId: akun.BCA });
    await budi.post(`/utang/cicilan/${r.body.cicilan[0].id}/bayar`, { akunId: akun.BCA });
    const dasar = { ...ANUITAS, arah: "utang", pihak: "Andi", akunId: akun.BCA, catatSaldo: false };
    expect((await budi.put("/utang/" + r.body.id, { ...dasar, pokok: 1_000_000 })).status).toBe(409);
    const ok = await budi.put("/utang/" + r.body.id, { ...dasar, pihak: "Andi Wijaya" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ pihak: "Andi Wijaya", cicilanLunas: 1 });
  });

  it("U10a: hapus utang yang sudah ada pembayaran → 409", async () => {
    const { buat, budi, akun, jumlah } = await siap();
    const r = await buat(ANUITAS);
    await budi.post(`/utang/cicilan/${r.body.cicilan[0].id}/bayar`, { akunId: akun.BCA });
    expect((await budi.del("/utang/" + r.body.id)).status).toBe(409);
    expect(await jumlah("utang")).toBe(1);
    expect(await jumlah("utang_cicilan")).toBe(6);
  });

  it("U14: cicilan milik pengguna lain → 404", async () => {
    const { buat, admin, akun } = await siap();
    const r = await buat(ANUITAS);
    const id = r.body.cicilan[0].id as string;
    expect((await admin.post(`/utang/cicilan/${id}/bayar`, { akunId: akun.BCA })).status).toBe(404);
    expect((await admin.del(`/utang/cicilan/${id}/bayar`)).status).toBe(404);
    expect((await admin.post(`/utang/${r.body.id}/bayar`, { nominal: 1, akunId: akun.BCA })).status).toBe(404);
    expect((await admin.post(`/utang/${r.body.id}/lunasi`, { akunId: akun.BCA })).status).toBe(404);
  });
});
