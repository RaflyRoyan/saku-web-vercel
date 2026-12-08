import { describe, it, expect } from "vitest";
import { hitungSaldo, saranTransfer } from "../server/services/trip";
import { siapkan } from "./helpers";

type Peserta = { id: string; nama: string; saya: boolean; dibayar: number; bagian: number; sisa: number };
type Tr = { id: string; tipe: string; akunId: string; kategoriId: string | null; nominal: number; deskripsi: string; kodeSistem: string | null };

describe("hitung trip", () => {
  it("contoh 5 orang, 3 pembayar, item per pemakai → 4 transfer", () => {
    const [K, N, R, A, B] = ["K", "N", "R", "A", "B"];
    const nota = [
      { pembayarId: K, pajak: 0, servis: 0, diskon: 0, items: [{ harga: 100_000, peserta: [K, N, R, A, B] }, { harga: 50_000, peserta: [N, R, A, B] }] },
      { pembayarId: N, pajak: 0, servis: 0, diskon: 0, items: [{ harga: 40_000, peserta: [K, N] }] },
      { pembayarId: R, pajak: 0, servis: 0, diskon: 0, items: [{ harga: 70_000, peserta: [R, A] }] },
    ];
    const saldo = hitungSaldo([K, N, R, A, B], nota, []);
    expect(saldo.map((s) => [s.id, s.dibayar, s.bagian, s.sisa])).toEqual([
      [K, 150_000, 40_000, 110_000],
      [N, 40_000, 52_500, -12_500],
      [R, 70_000, 67_500, 2_500],
      [A, 0, 67_500, -67_500],
      [B, 0, 32_500, -32_500],
    ]);
    expect(saranTransfer(saldo)).toEqual([
      { dariId: A, keId: K, nominal: 67_500 },
      { dariId: B, keId: K, nominal: 32_500 },
      { dariId: N, keId: K, nominal: 10_000 },
      { dariId: N, keId: R, nominal: 2_500 },
    ]);
    // Pelunasan yang sudah tercatat mengurangi saran
    expect(saranTransfer(hitungSaldo([K, N, R, A, B], nota, [{ dariId: A, keId: K, nominal: 67_500 }]))).toHaveLength(3);
  });

  it("pembulatan: sisa ke pembayar, Σ bagian = total", () => {
    const saldo = hitungSaldo(["a", "b", "c"], [{ pembayarId: "b", pajak: 0, servis: 0, diskon: 0, items: [{ harga: 100_000, peserta: ["a", "b", "c"] }] }], []);
    expect(saldo.map((s) => s.bagian)).toEqual([33_333, 33_334, 33_333]);
    expect(saldo.reduce((a, s) => a + s.sisa, 0)).toBe(0);
  });
});

async function siapTrip() {
  const t = await siapkan();
  await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] });
  const res = await t.budi.post("/trip", {
    nama: "Liburan X",
    tanggal: "2026-10-28",
    akunId: t.akun.GoPay,
    kategoriId: t.makan,
    peserta: ["Saya", "Najib", "Ria", "Andi", "Budi"].map((nama, i) => ({ nama, saya: i === 0 })),
  });
  const trip = res.body;
  const [K, N, R, A, B] = (trip.peserta as Peserta[]).map((p) => p.id);
  const nota = (o: Record<string, unknown>) => ({ tanggal: "2026-10-29", pajak: 0, servis: 0, diskon: 0, ...o });
  const notaSaya = nota({
    nama: "Villa & makan",
    pembayarId: K,
    akunId: t.akun.BCA,
    kategoriId: t.makan,
    items: [
      { nama: "Villa", qty: 1, harga: 100_000, peserta: [K, N, R, A, B] },
      { nama: "Makan", qty: 1, harga: 50_000, peserta: [N, R, A, B] },
    ],
  });
  const trx = async () => (await t.budi.get("/transaksi")).body.data as Tr[];
  const url = `/trip/${trip.id}`;
  return { ...t, res, trip, url, K, N, R, A, B, nota, notaSaya, trx };
}

describe("trip", () => {
  it("nota: yang dibayar saya → transaksi keluar total; dibayar teman → tanpa transaksi; saran transfer", async () => {
    const { budi, res, url, K, N, R, A, B, nota, notaSaya, trx, akun } = await siapTrip();
    expect(res.status).toBe(201);
    const r1 = await budi.post(`${url}/nota`, notaSaya);
    expect(r1.status).toBe(201);
    await budi.post(`${url}/nota`, nota({ nama: "Bensin", pembayarId: N, items: [{ nama: "Bensin", qty: 1, harga: 40_000, peserta: [K, N] }] }));
    const r3 = await budi.post(`${url}/nota`, nota({ nama: "Tiket", pembayarId: R, items: [{ nama: "Tiket", qty: 2, harga: 70_000, peserta: [R, A] }] }));
    expect(r3.status).toBe(201);
    const d = r3.body;
    expect(d.total).toBe(260_000);
    expect(d.peserta.map((p: Peserta) => p.sisa)).toEqual([110_000, -12_500, 2_500, -67_500, -32_500]);
    expect(d.saran).toEqual([
      { dariId: A, keId: K, nominal: 67_500 },
      { dariId: B, keId: K, nominal: 32_500 },
      { dariId: N, keId: K, nominal: 10_000 },
      { dariId: N, keId: R, nominal: 2_500 },
    ]);
    expect(d.belumLunas).toEqual({ jumlah: 4, nominal: 112_500 });
    expect(d.nota[0]).toMatchObject({ akunNama: "BCA", total: 150_000, bagian: { [K]: 20_000, [N]: 32_500 } });
    expect(d.nota[1]).toMatchObject({ akunId: null, transaksiId: null });

    // Nota saya 150.000 dipecah: bagian saya di trip (Villa 20.000 + Bensin 20.000) + talangan sisanya
    expect(d.bagianSaya).toBe(40_000);
    const list = await trx();
    expect(list).toHaveLength(2);
    expect(list.find((x) => x.id === d.nota[0].transaksiId)).toMatchObject({ tipe: "keluar", akunId: akun.BCA, nominal: 40_000, deskripsi: "Trip Liburan X — Villa & makan" });
    expect(list.find((x) => x.id === d.nota[0].transaksiTalanganId)).toMatchObject({ tipe: "keluar", akunId: akun.BCA, nominal: 110_000, kodeSistem: "TALANGAN" });

    const daftar = (await budi.get("/trip")).body;
    expect(daftar).toEqual([{ id: d.id, nama: "Liburan X", tanggal: "2026-10-28", total: 260_000, jumlahPeserta: 5, jumlahNota: 3, belumLunas: { jumlah: 4, nominal: 112_500 } }]);
  });

  it("pelunasan: ke saya → masuk Patungan; dari saya → keluar kategori trip; antar teman → tanpa transaksi; batal menghapus", async () => {
    const { budi, url, K, N, R, A, nota, trx, akun, makan } = await siapTrip();
    // Ria bayar semua, dipakai saya & Andi & Najib
    await budi.post(`${url}/nota`, nota({ nama: "Makan", pembayarId: R, items: [{ nama: "Makan", qty: 1, harga: 90_000, peserta: [K, A, N] }] }));
    // Saya bayar 60rb untuk Andi & Najib
    await budi.post(`${url}/nota`, nota({ nama: "Parkir", pembayarId: K, akunId: akun.BCA, kategoriId: makan, items: [{ nama: "Parkir", qty: 1, harga: 60_000, peserta: [A, N] }] }));
    // K: 60 − 30 = +30; A: −30 −30 = −60; N: −60; R: +90
    const awal = (await budi.get(url)).body;
    expect(awal.peserta.map((p: Peserta) => p.sisa)).toEqual([30_000, -60_000, 90_000, -60_000, 0]);

    const masuk = await budi.post(`${url}/bayar`, { dariId: A, keId: K, nominal: 30_000, tanggal: "2026-10-30" });
    expect(masuk.status).toBe(201);
    const keluarRes = await budi.post(`${url}/bayar`, { dariId: N, keId: R, nominal: 60_000 });
    expect(keluarRes.status).toBe(201);
    expect(keluarRes.body.saran).toEqual([{ dariId: A, keId: R, nominal: 30_000 }]);

    const tr = await trx();
    const patungan = tr.find((x) => x.tipe === "masuk")!;
    expect(patungan).toMatchObject({ akunId: akun.GoPay, nominal: 30_000, kodeSistem: "PATUNGAN", deskripsi: "Trip Liburan X — dari Andi" });
    // Hanya nota parkir: bagian saya di trip 30.000 (makan Ria) + talangan 30.000
    expect(tr.filter((x) => x.tipe === "keluar").map((x) => x.nominal).sort()).toEqual([30_000, 30_000]);

    // Ketukan ganda / melebihi sisa ditolak
    const lagi = await budi.post(`${url}/bayar`, { dariId: A, keId: K, nominal: 30_000 });
    expect(lagi.status).toBe(422);
    expect((await budi.post(`${url}/bayar`, { dariId: A, keId: A, nominal: 1 })).status).toBe(400);

    // Batalkan pelunasan masuk → transaksinya hilang
    const bid = keluarRes.body.bayar.find((b: { dariId: string }) => b.dariId === A).id;
    const batal = await budi.del(`${url}/bayar/${bid}`);
    expect(batal.status).toBe(200);
    expect((await trx()).filter((x) => x.tipe === "masuk")).toHaveLength(0);
  });

  it("saya berutang → pelunasan dari saya jadi transaksi keluar kategori trip dari akun trip", async () => {
    const { budi, url, K, R, nota, trx, akun, makan } = await siapTrip();
    await budi.post(`${url}/nota`, nota({ nama: "Makan", pembayarId: R, items: [{ nama: "Makan", qty: 1, harga: 50_000, peserta: [K, R] }] }));
    const r = await budi.post(`${url}/bayar`, { dariId: K, keId: R, nominal: 25_000 });
    expect(r.status).toBe(201);
    expect(r.body.belumLunas).toEqual({ jumlah: 0, nominal: 0 });
    const [t] = await trx();
    expect(t).toMatchObject({ tipe: "keluar", akunId: akun.GoPay, kategoriId: makan, nominal: 25_000, deskripsi: "Trip Liburan X — ke Ria" });
  });

  it("ubah nota: ganti pembayar menghapus / membuat transaksi; transaksi trip terkunci di halaman transaksi", async () => {
    const { budi, url, R, notaSaya, trx } = await siapTrip();
    const n = (await budi.post(`${url}/nota`, notaSaya)).body.nota[0];
    const [t] = await trx();
    expect((await budi.put(`/transaksi/${t.id}`, { tipe: "keluar", akunId: t.akunId, kategoriId: t.kategoriId, nominal: 1 })).status).toBe(409);
    expect((await budi.del(`/transaksi/${t.id}`)).status).toBe(409);

    const ria = await budi.put(`${url}/nota/${n.id}`, { ...notaSaya, pembayarId: R });
    expect(ria.status).toBe(200);
    expect(ria.body.nota[0]).toMatchObject({ pembayarId: R, transaksiId: null, akunId: null });
    expect(await trx()).toHaveLength(0);

    const balik = await budi.put(`${url}/nota/${n.id}`, { ...notaSaya, diskon: 10_000 });
    expect(balik.body.nota[0].total).toBe(140_000);
    expect((await trx()).reduce((a, x) => a + x.nominal, 0)).toBe(140_000);

    expect((await budi.del(`${url}/nota/${n.id}`)).status).toBe(200);
    expect(await trx()).toHaveLength(0);
  });

  it("validasi: pembayar saya wajib akun & kategori; item wajib pemakai valid", async () => {
    const { budi, url, notaSaya } = await siapTrip();
    const r = await budi.post(`${url}/nota`, { ...notaSaya, akunId: undefined, kategoriId: undefined, items: [{ nama: "X", qty: 1, harga: 1_000, peserta: ["TE-asing"] }] });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.errors).sort()).toEqual(["akunId", "items.0.peserta", "kategoriId"]);
    expect((await budi.post(`${url}/nota`, { ...notaSaya, items: [{ nama: "X", qty: 1, harga: 1_000, peserta: [] }] })).body.errors).toHaveProperty("items.0.peserta");
    expect((await budi.post(`${url}/nota`, { ...notaSaya, pembayarId: "TE-asing" })).body.errors).toHaveProperty("pembayarId");
  });

  it("ubah trip: peserta terpakai tidak bisa dihapus, saya tidak bisa pindah; nama trip ikut ke deskripsi transaksi", async () => {
    const { budi, url, trip, notaSaya, trx, akun, makan } = await siapTrip();
    await budi.post(`${url}/nota`, notaSaya);
    const peserta = (trip.peserta as Peserta[]).map((p) => ({ id: p.id, nama: p.nama, saya: p.saya }));
    const dasar = { nama: "Liburan Y", akunId: akun.GoPay, kategoriId: makan };

    const hapusNajib = await budi.put(url, { ...dasar, peserta: peserta.filter((p) => p.nama !== "Najib") });
    expect(hapusNajib.status).toBe(422);
    const pindahSaya = await budi.put(url, { ...dasar, peserta: peserta.map((p) => ({ ...p, saya: p.nama === "Ria" })) });
    expect(pindahSaya.status).toBe(422);

    const ok = await budi.put(url, { ...dasar, peserta: [...peserta.map((p) => (p.nama === "Najib" ? { ...p, nama: "Najib A" } : p)), { nama: "Cici", saya: false }] });
    expect(ok.status).toBe(200);
    expect(ok.body.peserta.map((p: Peserta) => p.nama)).toEqual(["Saya", "Najib A", "Ria", "Andi", "Budi", "Cici"]);
    expect((await trx())[0].deskripsi).toBe("Trip Liburan Y — Villa & makan");
  });

  it("hapus trip menghapus nota, pelunasan & transaksinya; trip pengguna lain → 404", async () => {
    const { budi, admin, url, A, K, notaSaya, trx } = await siapTrip();
    await budi.post(`${url}/nota`, notaSaya);
    await budi.post(`${url}/bayar`, { dariId: A, keId: K, nominal: 30_000 });
    expect(await trx()).toHaveLength(3); // nota (bagian trip + talangan) + pelunasan masuk
    expect((await admin.get(url)).status).toBe(404);
    expect((await budi.del(url)).status).toBe(204);
    expect(await trx()).toHaveLength(0);
    expect((await budi.get("/trip")).body).toEqual([]);
  });
});
