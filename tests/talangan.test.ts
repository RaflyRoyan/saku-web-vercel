import { describe, it, expect } from "vitest";
import { ringkasanLabel } from "../server/services/label";
import { rowsDari, siapkan } from "./helpers";

type Tr = { id: string; tipe: string; akunId: string; kategoriId: string | null; nominal: number; deskripsi: string; kodeSistem: string | null };
type Kategori = { id: string; nama: string; kodeSistem: string | null };

async function siapTalangan() {
  const t = await siapkan();
  const periode = (await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] })).body.periode.id as string;
  const kategori = (await t.admin.get("/kategori")).body as Kategori[];
  const talangan = kategori.find((k) => k.kodeSistem === "TALANGAN")?.id ?? "";
  const patungan = kategori.find((k) => k.kodeSistem === "PATUNGAN")?.id ?? "";
  const peserta = [
    { nama: "Saya", saya: true },
    { nama: "Andi", saya: false },
  ];
  // Nonton: total 300.000, bagian saya 60.000
  const body = (o: Record<string, unknown> = {}) => ({
    nama: "Nonton",
    tanggal: "2026-10-29",
    akunId: t.akun.BCA,
    kategoriId: t.makan,
    akunTerimaId: t.akun.GoPay,
    peserta,
    items: [
      { nama: "Tiket saya", qty: 1, harga: 60_000, peserta: [0] },
      { nama: "Tiket Andi", qty: 1, harga: 240_000, peserta: [1] },
    ],
    ...o,
  });
  const trx = async () => (await t.budi.get("/transaksi")).body.data as Tr[];
  const ringkasan = async () => (await t.budi.get(`/periode/${periode}/ringkasan`)).body;
  return { ...t, periode, talangan, patungan, body, trx, ringkasan };
}

describe("kategori Talangan", () => {
  it("kategori sistem TALANGAN (keluar) tersedia", async () => {
    const { talangan, admin } = await siapTalangan();
    expect(talangan).not.toBe("");
    const k = ((await admin.get("/kategori")).body as (Kategori & { tipe: string })[]).find((x) => x.id === talangan);
    expect(k).toMatchObject({ nama: "Talangan", tipe: "keluar" });
  });

  it("transaksi manual dengan kategori Talangan → 400", async () => {
    const { budi, akun, talangan } = await siapTalangan();
    const res = await budi.post("/transaksi", { tipe: "keluar", akunId: akun.BCA, kategoriId: talangan, nominal: 10_000 });
    expect(res.status).toBe(400);
    expect(res.body.errors.kategoriId).toEqual(["Kategori ini hanya untuk split bill & trip."]);
  });

  it("anggaran untuk Talangan → 400", async () => {
    const { budi, periode, talangan } = await siapTalangan();
    const res = await budi.put(`/periode/${periode}/anggaran`, { items: [{ kategoriId: talangan, nominal: 100_000 }] });
    expect(res.status).toBe(400);
    expect(res.body.errors["items.0.kategoriId"]).toEqual(["Talangan bukan pengeluaran, tidak bisa dianggarkan."]);
  });

  it("data lama tanpa TALANGAN: dibuat saat dipakai, kategori pengguna bernama Talangan tidak diambil alih", async () => {
    const { budi, admin, store, talangan, body } = await siapTalangan();
    await store.deleteRow("Kategori", talangan);
    const milikPengguna = (await admin.post("/kategori", { nama: "Talangan", tipe: "keluar" })).body.id as string;

    expect((await budi.post("/split", body())).status).toBe(201);
    const kategori = (await admin.get("/kategori")).body as Kategori[];
    expect(kategori.find((k) => k.id === milikPengguna)?.kodeSistem).toBeNull();
    expect(kategori.find((k) => k.kodeSistem === "TALANGAN")?.nama).toBe("Talangan (Sistem)");
  });

  it("ringkasan label tidak menghitung Talangan & Patungan", () => {
    const kategori = rowsDari("Kategori", [
      ["KT1", "Makan", "keluar", "", true],
      ["KT2", "Talangan", "keluar", "TALANGAN", true],
      ["KT3", "Patungan", "masuk", "PATUNGAN", true],
    ]);
    // id, user_id, periode_id, tanggal, tipe, akun_id, akun_tujuan_id, kategori_id, nominal, biaya_admin, deskripsi, berulang_id, audit ×4, label
    const tr = rowsDari("Transaksi", [
      ["TR1", "U1", "P1", "2026-10-29", "keluar", "A1", "", "KT1", 60_000, 0, "Nonton", "", "", "", "", "", "jogja"],
      ["TR2", "U1", "P1", "2026-10-29", "keluar", "A1", "", "KT2", 240_000, 0, "Talangan Nonton", "", "", "", "", "", "jogja"],
      ["TR3", "U1", "P1", "2026-10-30", "masuk", "A1", "", "KT3", 240_000, 0, "Patungan", "", "", "", "", "", "jogja"],
    ]);
    expect(ringkasanLabel(tr, kategori, "U1", "jogja")).toMatchObject({ jumlah: 3, masuk: 0, keluar: 60_000, perKategori: [{ kategoriId: "KT1", nominal: 60_000 }] });
  });
});

describe("split bill: talangan", () => {
  it("POST: dua transaksi (bagian saya + talangan), Σ = total, saldo berkurang total, ringkasan & anggaran hanya bagian saya", async () => {
    const { budi, body, trx, ringkasan, makan, talangan, periode, akun } = await siapTalangan();
    await budi.put(`/periode/${periode}/anggaran`, { items: [{ kategoriId: makan, nominal: 100_000 }] });
    const res = await budi.post("/split", body());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ total: 300_000, bagianSaya: 60_000 });
    expect(res.body.transaksiTalanganId).toEqual(expect.any(String));
    expect(res.body.peringatan).toEqual([]);

    const list = await trx();
    expect(list).toHaveLength(2);
    expect(list.find((t) => t.id === res.body.transaksiId)).toMatchObject({ tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 60_000, deskripsi: "Nonton" });
    expect(list.find((t) => t.id === res.body.transaksiTalanganId)).toMatchObject({
      tipe: "keluar",
      akunId: akun.BCA,
      kategoriId: talangan,
      kodeSistem: "TALANGAN",
      nominal: 240_000,
      deskripsi: "Talangan Nonton",
    });

    const r = await ringkasan();
    expect(r.totalPengeluaran).toBe(60_000);
    expect(r.pengeluaranPerKategori.map((k: { kategoriId: string }) => k.kategoriId)).toEqual([makan]);
    const bca = r.perAkun.find((a: { akunId: string }) => a.akunId === akun.BCA);
    expect(bca).toMatchObject({ keluar: 60_000, talanganKeluar: 240_000, saldoAkhir: 700_000 });
    const anggaran = (await budi.get(`/periode/${periode}/anggaran`)).body;
    expect(anggaran.total.terpakai).toBe(60_000);
  });

  it("bagian saya = total → tanpa talangan; PUT memunculkan lalu menghilangkan talangan", async () => {
    const { budi, body, trx, talangan } = await siapTalangan();
    // Andi 1 rupiah, diskon besar → bagian Andi dibulatkan 0
    const items0 = [
      { nama: "Tiket saya", qty: 1, harga: 100_000, peserta: [0] },
      { nama: "Permen", qty: 1, harga: 1, peserta: [1] },
    ];
    const awal = (await budi.post("/split", body({ items: items0, diskon: 60_000 }))).body;
    expect(awal).toMatchObject({ total: 40_001, bagianSaya: 40_001, transaksiTalanganId: null });
    expect(await trx()).toHaveLength(1);

    const peserta = awal.peserta.map((p: { id: string; nama: string; saya: boolean }) => ({ id: p.id, nama: p.nama, saya: p.saya }));
    const muncul = (await budi.put(`/split/${awal.id}`, body({ peserta }))).body;
    expect(muncul).toMatchObject({ transaksiId: awal.transaksiId, bagianSaya: 60_000 });
    expect((await trx()).find((t) => t.kategoriId === talangan)).toMatchObject({ id: muncul.transaksiTalanganId, nominal: 240_000 });

    const hilang = (await budi.put(`/split/${awal.id}`, body({ peserta, items: items0, diskon: 60_000 }))).body;
    expect(hilang).toMatchObject({ transaksiId: awal.transaksiId, transaksiTalanganId: null, bagianSaya: 40_001 });
    const list = await trx();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: awal.transaksiId, nominal: 40_001 });
  });

  it("PUT ubah item → kedua transaksi diperbarui, ID tetap", async () => {
    const { budi, body, trx } = await siapTalangan();
    const awal = (await budi.post("/split", body())).body;
    const peserta = awal.peserta.map((p: { id: string; nama: string; saya: boolean }) => ({ id: p.id, nama: p.nama, saya: p.saya }));
    const ubah = await budi.put(
      `/split/${awal.id}`,
      body({ peserta, nama: "Nonton Malam", items: [{ nama: "Tiket", qty: 5, harga: 250_000, peserta: [0, 1], porsi: [2, 3] }] }),
    );
    expect(ubah.status).toBe(200);
    expect(ubah.body).toMatchObject({ transaksiId: awal.transaksiId, transaksiTalanganId: awal.transaksiTalanganId, bagianSaya: 100_000, total: 250_000 });
    const list = await trx();
    expect(list.find((t) => t.id === awal.transaksiId)).toMatchObject({ nominal: 100_000, deskripsi: "Nonton Malam" });
    expect(list.find((t) => t.id === awal.transaksiTalanganId)).toMatchObject({ nominal: 150_000, deskripsi: "Talangan Nonton Malam" });
  });

  it("DELETE menghapus keduanya; PUT/DELETE /transaksi/{talangan} → 409", async () => {
    const { budi, body, trx, akun, makan } = await siapTalangan();
    const awal = (await budi.post("/split", body())).body;
    const pesan = "Transaksi ini bagian dari split bill Nonton. Ubah lewat halaman Split Bill.";
    const ubah = await budi.put(`/transaksi/${awal.transaksiTalanganId}`, { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 1 });
    expect(ubah.status).toBe(409);
    expect(ubah.body.title).toBe(pesan);
    expect((await budi.del(`/transaksi/${awal.transaksiTalanganId}`)).status).toBe(409);

    expect((await budi.del(`/split/${awal.id}`)).status).toBe(204);
    expect(await trx()).toEqual([]);
  });

  it("lunas → masuk Patungan tidak menambah pemasukan ringkasan", async () => {
    const { budi, body, ringkasan, akun, patungan } = await siapTalangan();
    const awal = (await budi.post("/split", body())).body;
    const andi = awal.peserta.find((p: { saya: boolean }) => !p.saya);
    await budi.put(`/split/${awal.id}/peserta/${andi.id}/lunas`, { lunas: true });
    const r = await ringkasan();
    expect(r.totalMasuk).toBe(0);
    expect(r.pemasukanPerKategori.map((k: { kategoriId: string }) => k.kategoriId)).not.toContain(patungan);
    const gopay = r.perAkun.find((a: { akunId: string }) => a.akunId === akun.GoPay);
    expect(gopay).toMatchObject({ masuk: 0, talanganMasuk: 240_000, saldoAkhir: 240_000 });
    expect(r.totalSaldoAkhir).toBe(940_000);
  });
});
