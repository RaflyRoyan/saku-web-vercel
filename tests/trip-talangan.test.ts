import { describe, it, expect } from "vitest";
import { bagiKategoriTrip } from "../server/services/trip";
import { siapkan } from "./helpers";

type Tr = { id: string; tipe: string; akunId: string; kategoriId: string | null; nominal: number; deskripsi: string; kodeSistem: string | null };

describe("bagiKategoriTrip: Σ bagian kategori trip = min(S, K)", () => {
  it("satu transaksi: bagian saya di kategori trip, sisanya talangan", () => {
    expect(bagiKategoriTrip([300_000], 100_000)).toEqual([100_000]);
  });

  it("proporsional terhadap nominal, sisa pembulatan ke transaksi terakhir", () => {
    expect(bagiKategoriTrip([300_000, 100_000], 100_000)).toEqual([75_000, 25_000]);
    expect(bagiKategoriTrip([100_000, 100_000, 100_000], 100_000)).toEqual([33_333, 33_333, 33_334]);
  });

  it("S ≥ K → semua kategori trip; S = 0 → semua talangan; kosong → kosong", () => {
    expect(bagiKategoriTrip([50_000, 20_000], 100_000)).toEqual([50_000, 20_000]);
    expect(bagiKategoriTrip([50_000, 20_000], 0)).toEqual([0, 0]);
    expect(bagiKategoriTrip([], 10_000)).toEqual([]);
  });

  it("tidak ada bagian minus atau melebihi nominal transaksinya", () => {
    const hasil = bagiKategoriTrip([1, 1, 1, 1, 7], 9);
    expect(hasil.reduce((a, b) => a + b, 0)).toBe(9);
    expect(hasil.every((x, i) => x >= 0 && x <= [1, 1, 1, 1, 7][i])).toBe(true);
  });
});

async function siapTrip() {
  const t = await siapkan();
  await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] });
  const trip = (
    await t.budi.post("/trip", {
      nama: "Bali",
      tanggal: "2026-10-28",
      akunId: t.akun.GoPay,
      kategoriId: t.makan,
      peserta: ["Saya", "Bob", "Cici"].map((nama, i) => ({ nama, saya: i === 0 })),
    })
  ).body;
  const [S, B, C] = (trip.peserta as { id: string }[]).map((p) => p.id);
  const url = `/trip/${trip.id}`;
  // Nota 300.000 dipakai bertiga → bagian tiap orang 100.000
  const nota = (nama: string, pembayarId: string) => ({
    nama,
    tanggal: "2026-10-29",
    pembayarId,
    ...(pembayarId === S ? { akunId: t.akun.BCA, kategoriId: t.makan } : {}),
    pajak: 0,
    servis: 0,
    diskon: 0,
    items: [{ nama, qty: 1, harga: 300_000, peserta: [S, B, C] }],
  });
  const keluar = async () => ((await t.budi.get("/transaksi")).body.data as Tr[]).filter((x) => x.tipe === "keluar");
  return { ...t, trip, url, S, B, C, nota, keluar };
}

describe("trip: talangan", () => {
  it("saya bayar nota 300 (bagian 100) → kategori trip 100 + talangan 200", async () => {
    const { budi, url, S, nota, keluar, makan } = await siapTrip();
    const res = await budi.post(`${url}/nota`, nota("Villa", S));
    expect(res.status).toBe(201);
    expect(res.body.bagianSaya).toBe(100_000);
    const n = res.body.nota[0];
    expect(n.transaksiTalanganId).toEqual(expect.any(String));
    const list = await keluar();
    expect(list).toHaveLength(2);
    expect(list.find((x) => x.id === n.transaksiId)).toMatchObject({ kategoriId: makan, nominal: 100_000, deskripsi: "Trip Bali — Villa" });
    expect(list.find((x) => x.id === n.transaksiTalanganId)).toMatchObject({ kodeSistem: "TALANGAN", nominal: 200_000, deskripsi: "Talangan Trip Bali — Villa" });
  });

  it("Bob juga bayar nota 300 → kategori trip 200 (dari nota saya), talangan 100; hapus nota Bob → kembali 100/200", async () => {
    const { budi, url, S, B, nota, keluar } = await siapTrip();
    const n1 = (await budi.post(`${url}/nota`, nota("Villa", S))).body.nota[0];
    const r2 = await budi.post(`${url}/nota`, nota("Makan", B));
    expect(r2.body.bagianSaya).toBe(200_000);
    let list = await keluar();
    expect(list.find((x) => x.id === n1.transaksiId)?.nominal).toBe(200_000);
    expect(list.find((x) => x.id === n1.transaksiTalanganId)?.nominal).toBe(100_000);
    expect(r2.body.nota[0]).toMatchObject({ transaksiId: n1.transaksiId, transaksiTalanganId: n1.transaksiTalanganId });

    await budi.del(`${url}/nota/${r2.body.nota[1].id}`);
    list = await keluar();
    expect(list.find((x) => x.id === n1.transaksiId)?.nominal).toBe(100_000);
    expect(list.find((x) => x.id === n1.transaksiTalanganId)?.nominal).toBe(200_000);
  });

  it("saya tidak bayar nota apa pun → pelunasan keluar = bagian saya, semuanya kategori trip", async () => {
    const { budi, url, S, B, nota, keluar, makan, akun } = await siapTrip();
    await budi.post(`${url}/nota`, nota("Villa", B));
    const r = await budi.post(`${url}/bayar`, { dariId: S, keId: B, nominal: 100_000 });
    expect(r.status).toBe(201);
    expect(r.body.bayar[0].transaksiTalanganId).toBeNull();
    const list = await keluar();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ akunId: akun.GoPay, kategoriId: makan, nominal: 100_000 });
  });

  it("saya bayar nota & masih kirim pelunasan: Σ kategori trip = bagian saya, dibagi proporsional", async () => {
    const { budi, url, S, B, C, nota, keluar, makan, akun } = await siapTrip();
    // Saya bayar 60.000 untuk Bob & Cici saja (bagian saya 0 di nota ini); Bob bayar 300.000 bertiga (bagian saya 100.000)
    await budi.post(`${url}/nota`, { ...nota("Parkir", S), items: [{ nama: "Parkir", qty: 1, harga: 60_000, peserta: [B, C] }] });
    await budi.post(`${url}/nota`, nota("Villa", B));
    // Saldo saya: dibayar 60 − bagian 100 = −40 → kirim 40 ke Bob. K = 60 + 40 = 100 = S
    const r = await budi.post(`${url}/bayar`, { dariId: S, keId: B, nominal: 40_000 });
    expect(r.status).toBe(201);
    const list = await keluar();
    const trip = list.filter((x) => x.kategoriId === makan);
    expect(trip.reduce((a, x) => a + x.nominal, 0)).toBe(100_000);
    expect(list.filter((x) => x.kodeSistem === "TALANGAN")).toHaveLength(0);
    expect(list.find((x) => x.akunId === akun.GoPay)?.nominal).toBe(40_000);
  });

  it("transaksi talangan trip terkunci di /transaksi; hapus trip menghapus semuanya", async () => {
    const { budi, url, S, nota, keluar, akun, makan } = await siapTrip();
    const n = (await budi.post(`${url}/nota`, nota("Villa", S))).body.nota[0];
    const ubah = await budi.put(`/transaksi/${n.transaksiTalanganId}`, { tipe: "keluar", akunId: akun.BCA, kategoriId: makan, nominal: 1 });
    expect(ubah.status).toBe(409);
    expect(ubah.body.title).toBe("Transaksi ini bagian dari trip Bali. Ubah lewat halaman Trip.");
    expect((await budi.del(`/transaksi/${n.transaksiTalanganId}`)).status).toBe(409);
    expect((await budi.del(url)).status).toBe(204);
    expect(await keluar()).toHaveLength(0);
  });

  it("ringkasan: pengeluaran trip hanya bagian saya", async () => {
    const { budi, url, S, nota } = await siapTrip();
    await budi.post(`${url}/nota`, nota("Villa", S));
    const periode = (await budi.get("/periode")).body[0].id;
    const r = (await budi.get(`/periode/${periode}/ringkasan`)).body;
    expect(r.totalPengeluaran).toBe(100_000);
    expect(r.totalSaldoAkhir).toBe(700_000);
  });
});
