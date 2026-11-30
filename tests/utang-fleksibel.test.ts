import { describe, expect, it } from "vitest";
import { siap } from "./utang-siap";

type Cic = {
  id: string; noUrut: number; jatuhTempo: string; pokok: number; bunga: number; bungaJadwal: number; total: number;
  terbayarPokok: number; terbayarBunga: number; sisaTagihan: number; status: string; tanggalBayar: string | null;
};
type Bayar = {
  id: string; jenis: string; tanggal: string; akunId: string; nominal: number; pokok: number; bunga: number; bisaDibatalkan: boolean;
  alokasi: { cicilanId: string; noUrut: number; pokok: number; bunga: number }[];
};
type Detail = { id: string; sisa: number; terbayar: number; status: string; cicilanLunas: number; jatuhTempo: string | null; cicilan: Cic[]; pembayaran: Bayar[]; peringatan: string[] };

/** Flat 6 × (200.000 + 12.000). tanggal 1 Agu → jatuh tempo 5 Sep, 5 Okt (lewat), 5 Nov, 5 Des, 5 Jan, 5 Feb. */
async function siapFlat(o: Record<string, unknown> = {}) {
  const t = await siap();
  const r = await t.buat({ pokok: 1_200_000, tanggal: "2026-10-25", metodeBunga: "flat", bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false, ...o });
  const d = r.body as Detail;
  const ids = d.cicilan.map((c) => c.id);
  const bayar = (i: number, body: Record<string, unknown> = {}) => t.budi.post(`/utang/cicilan/${ids[i]}/bayar`, { akunId: t.akun.BCA, ...body });
  const detail = async () => (await t.budi.get(`/utang/${d.id}`)).body as Detail;
  return { ...t, id: d.id, ids, awal: d, bayar, detail };
}

describe("U10 bayar = tagihan", () => {
  it("tanpa nominal = sisa tagihan: dua transaksi, cicilan lunas, tercatat sebagai pembayaran", async () => {
    const { awal, bayar, trx, akun } = await siapFlat();
    expect(awal.pembayaran).toEqual([]);
    expect(awal.cicilan[0]).toMatchObject({ status: "menunggu", terbayarPokok: 0, terbayarBunga: 0, sisaTagihan: 212_000, total: 212_000 });
    const res = await bayar(0);
    expect(res.status).toBe(201);
    const d = res.body as Detail;
    expect(d.cicilan[0]).toMatchObject({ status: "lunas", tanggalBayar: "2026-10-30", terbayarPokok: 200_000, terbayarBunga: 12_000, sisaTagihan: 0 });
    expect(d.cicilan[0]).not.toHaveProperty("akunId");
    expect(d).toMatchObject({ terbayar: 200_000, sisa: 1_000_000, cicilanLunas: 1 });
    expect(d.pembayaran).toHaveLength(1);
    expect(d.pembayaran[0]).toMatchObject({ jenis: "cicilan", nominal: 212_000, pokok: 200_000, bunga: 12_000, akunId: akun.BCA, tanggal: "2026-10-30", bisaDibatalkan: true, alokasi: [{ noUrut: 1, pokok: 200_000, bunga: 12_000 }] });
    expect((await trx()).map((t) => [t.kodeSistem, t.nominal, t.deskripsi]).sort()).toEqual([
      ["BUNGA_UTANG", 12_000, "Bunga utang Andi (1/6)"],
      ["UTANG_BAYAR", 200_000, "Bayar utang Andi (1/6)"],
    ]);
  });
});

describe("U11–U12 lebih bayar", () => {
  it("U11: kelebihan masuk pokok cicilan berikutnya, bunganya tetap ditagih", async () => {
    const { bayar } = await siapFlat();
    const d = (await bayar(0, { nominal: 312_000 })).body as Detail;
    expect(d.cicilan[0]!.status).toBe("lunas");
    expect(d.cicilan[1]).toMatchObject({ status: "sebagian", pokok: 200_000, bunga: 12_000, terbayarPokok: 100_000, terbayarBunga: 0, sisaTagihan: 112_000, tanggalBayar: null });
    expect(d).toMatchObject({ terbayar: 300_000, sisa: 900_000, cicilanLunas: 1 });
  });

  it("U12: melewati beberapa cicilan: alokasi berurutan, satu transaksi pokok + satu bunga", async () => {
    const { bayar, trx } = await siapFlat();
    const d = (await bayar(0, { nominal: 512_000 })).body as Detail;
    expect(d.pembayaran[0]!.alokasi.map((a) => [a.noUrut, a.pokok, a.bunga])).toEqual([[1, 200_000, 12_000], [2, 200_000, 0], [3, 100_000, 0]]);
    expect(d.cicilan[1]).toMatchObject({ status: "sebagian", sisaTagihan: 12_000 });
    expect((await trx()).map((t) => [t.kodeSistem, t.nominal, t.deskripsi]).sort()).toEqual([
      ["BUNGA_UTANG", 12_000, "Bunga utang Andi (cicilan 1–3/6)"],
      ["UTANG_BAYAR", 500_000, "Bayar utang Andi (cicilan 1–3/6)"],
    ]);
  });

  it("cicilan berjalan yang tinggal bunga bisa dibayar dan hanya membuat transaksi bunga", async () => {
    const { bayar, trx } = await siapFlat();
    await bayar(0, { nominal: 412_000 });
    const res = await bayar(1);
    expect(res.status).toBe(201);
    expect((res.body as Detail).cicilan[1]).toMatchObject({ status: "lunas", sisaTagihan: 0 });
    expect((await trx()).filter((t) => t.kodeSistem === "UTANG_BAYAR")).toHaveLength(1);
    expect(await trx()).toHaveLength(3);
  });
});

describe("U13–U14 bayar sebagian", () => {
  it("U13: bunga dulu lalu pokok; status sebagian; lewat jatuh tempo → terlambat; urutan tetap", async () => {
    const { bayar, trx, budi } = await siapFlat({ tanggal: "2026-08-01" });
    const res = await bayar(0, { nominal: 50_000 });
    expect(res.status).toBe(201);
    const d = res.body as Detail;
    expect(d.cicilan[0]).toMatchObject({ status: "sebagian", terbayarBunga: 12_000, terbayarPokok: 38_000, sisaTagihan: 162_000 });
    expect(d).toMatchObject({ status: "terlambat", cicilanLunas: 0, jatuhTempo: "2026-09-05" });
    expect((await trx()).map((t) => [t.kodeSistem, t.nominal]).sort()).toEqual([["BUNGA_UTANG", 12_000], ["UTANG_BAYAR", 38_000]]);
    const lompat = await bayar(1);
    expect(lompat.status).toBe(409);
    expect(lompat.body.title).toBe("Bayar cicilan ke-1 dulu.");
    expect((await budi.get("/utang/pengingat")).body[0]).toMatchObject({ cicilanId: d.cicilan[0]!.id, nominal: 162_000, status: "terlambat" });
  });

  it("bayar hanya bunga: tidak ada transaksi pokok", async () => {
    const { bayar, trx } = await siapFlat();
    expect((await bayar(0, { nominal: 5_000 })).status).toBe(201);
    expect((await trx()).map((t) => [t.kodeSistem, t.nominal])).toEqual([["BUNGA_UTANG", 5_000]]);
  });

  it("U14: dua kali sebagian lalu lunas: tanggalBayar = tanggal pembayaran kedua", async () => {
    const { bayar } = await siapFlat();
    await bayar(0, { nominal: 100_000, tanggal: "2026-10-28" });
    const d = (await bayar(0, { tanggal: "2026-10-29" })).body as Detail;
    expect(d.cicilan[0]).toMatchObject({ status: "lunas", tanggalBayar: "2026-10-29", sisaTagihan: 0 });
    expect(d.pembayaran.map((p) => [p.nominal, p.bisaDibatalkan])).toEqual([[100_000, false], [112_000, true]]);
  });
});

describe("U15 batas nominal", () => {
  it("melebihi batas atau menutup seluruh pokok → 422 errors.nominal; 0 dan pecahan → 400", async () => {
    const { bayar, trx } = await siapFlat();
    for (const nominal of [1_212_001, 1_212_000]) {
      const r = await bayar(0, { nominal });
      expect(r.status).toBe(422);
      expect(r.body.errors.nominal).toBeDefined();
    }
    expect((await bayar(0, { nominal: 1_212_000 })).body.title).toBe("Untuk melunasi semuanya, pakai Lunasi.");
    expect((await bayar(0, { nominal: 0 })).status).toBe(400);
    expect((await bayar(0, { nominal: 100.5 })).status).toBe(400);
    expect(await trx()).toHaveLength(0);
  });
});

describe("U16 batalkan pembayaran", () => {
  it("hanya yang terakhir; potongan di cicilan berikutnya kembali", async () => {
    const { bayar, budi, trx } = await siapFlat();
    const a = (await bayar(0, { nominal: 312_000 })).body as Detail;
    const b = (await bayar(1)).body as Detail;
    const bukan = await budi.del(`/utang/pembayaran/${a.pembayaran[0]!.id}`);
    expect(bukan.status).toBe(409);
    const batalB = await budi.del(`/utang/pembayaran/${b.pembayaran[1]!.id}`);
    expect(batalB.status).toBe(200);
    expect((batalB.body as Detail).cicilan[1]).toMatchObject({ status: "sebagian", terbayarPokok: 100_000, sisaTagihan: 112_000 });
    const batalA = (await budi.del(`/utang/pembayaran/${a.pembayaran[0]!.id}`)).body as Detail;
    expect(batalA.cicilan[1]).toMatchObject({ status: "menunggu", terbayarPokok: 0, sisaTagihan: 212_000 });
    expect(batalA.pembayaran).toEqual([]);
    expect(await trx()).toHaveLength(0);
  });

  it("alias lama DELETE /cicilan/{id}/bayar membatalkan pembayaran terakhir yang menyentuh cicilan itu", async () => {
    const { bayar, budi, ids } = await siapFlat();
    await bayar(0, { nominal: 312_000 });
    await bayar(1, { nominal: 10_000 });
    expect((await budi.del(`/utang/cicilan/${ids[0]}/bayar`)).status).toBe(409);
    expect((await budi.del(`/utang/cicilan/${ids[2]}/bayar`)).status).toBe(409);
    const r = await budi.del(`/utang/cicilan/${ids[1]}/bayar`);
    expect(r.status).toBe(200);
    expect((r.body as Detail).pembayaran).toHaveLength(1);
  });

  it("pembayaran milik pengguna lain → 404", async () => {
    const { bayar, admin, ids, akun } = await siapFlat();
    const d = (await bayar(0)).body as Detail;
    expect((await admin.del(`/utang/pembayaran/${d.pembayaran[0]!.id}`)).status).toBe(404);
    expect((await admin.post(`/utang/cicilan/${ids[1]}/pratinjau-bayar`, { nominal: 1000 })).status).toBe(404);
    expect((await admin.post(`/utang/cicilan/${ids[1]}/bayar`, { akunId: akun.BCA })).status).toBe(404);
  });
});

describe("U17 lunasi setelah lebih bayar & sebagian", () => {
  it("sisa pokok tepat, bunga mendatang 0, satu transaksi pokok + bunga; batal mengembalikan bunga_jadwal", async () => {
    const { bayar, budi, trx, id, akun } = await siapFlat({ tanggal: "2026-08-01" });
    await bayar(0, { nominal: 312_000 }); // cicilan 1 lunas, cicilan 2 pokok 100.000
    await bayar(1, { nominal: 5_000 }); // bunga cicilan 2 sebagian
    const res = await budi.post(`/utang/${id}/lunasi`, { akunId: akun.BCA, tanggal: "2026-10-30" });
    expect(res.status).toBe(200);
    const d = res.body as Detail;
    expect(d).toMatchObject({ status: "lunas", sisa: 0, terbayar: 1_200_000, cicilanLunas: 6 });
    // Cicilan 2 (5 Okt) sudah jatuh tempo: sisa bunga 7.000 + pokok 100.000
    expect(d.cicilan.map((c) => c.bunga)).toEqual([12_000, 12_000, 0, 0, 0, 0]);
    const lunasi = d.pembayaran.at(-1)!;
    expect(lunasi).toMatchObject({ jenis: "lunasi", pokok: 900_000, bunga: 7_000, nominal: 907_000 });
    expect((await trx()).filter((t) => t.deskripsi.includes("cicilan 2–6/6"))).toHaveLength(2);

    const batal = (await budi.del(`/utang/pembayaran/${lunasi.id}`)).body as Detail;
    expect(batal.cicilan.map((c) => c.bunga)).toEqual(Array(6).fill(12_000));
    expect(batal.cicilan[1]).toMatchObject({ status: "sebagian", sisaTagihan: 107_000 });
    expect(batal.cicilan[2]!.sisaTagihan).toBe(212_000);
  });

  it("cicilan mendatang yang bunganya sudah dibayar sebagian: bunga = yang terbayar, sisa tidak negatif", async () => {
    const { bayar, budi, id, akun } = await siapFlat();
    await bayar(0, { nominal: 5_000 });
    const d = (await budi.post(`/utang/${id}/lunasi`, { akunId: akun.BCA, tanggal: "2026-10-30" })).body as Detail;
    expect(d.cicilan[0]).toMatchObject({ bunga: 5_000, bungaJadwal: 12_000, sisaTagihan: 0, status: "lunas" });
    expect(d.pembayaran.at(-1)).toMatchObject({ pokok: 1_200_000, bunga: 0 });
  });
});

describe("U18 tanggal", () => {
  it("sebelum pembayaran terakhir → 400 (cicilan dan lunasi); sama tanggal boleh", async () => {
    const { bayar, budi, id, akun } = await siapFlat();
    await bayar(0, { nominal: 100_000, tanggal: "2026-10-29" });
    const r = await bayar(0, { tanggal: "2026-10-28" });
    expect(r.status).toBe(400);
    expect(r.body.errors.tanggal).toEqual(["Tanggal bayar tidak boleh sebelum pembayaran terakhir (2026-10-29)."]);
    expect((await budi.post(`/utang/${id}/lunasi`, { akunId: akun.BCA, tanggal: "2026-10-28" })).status).toBe(400);
    expect((await bayar(0, { tanggal: "2026-10-29" })).status).toBe(201);
  });

  it("bayar bebas juga tidak boleh mundur", async () => {
    const { buat, budi, akun } = await siap();
    const r = await buat({ pokok: 300_000, tanggal: "2026-10-25", catatSaldo: false });
    const url = `/utang/${r.body.id}/bayar`;
    await budi.post(url, { nominal: 1000, akunId: akun.BCA, tanggal: "2026-10-29" });
    expect((await budi.post(url, { nominal: 1000, akunId: akun.BCA, tanggal: "2026-10-28" })).status).toBe(400);
  });
});

describe("U19 pratinjau", () => {
  it("hasil sama dengan bayar, tidak menyimpan, error sama", async () => {
    const { budi, bayar, ids, trx, detail } = await siapFlat();
    const pra = await budi.post(`/utang/cicilan/${ids[0]}/pratinjau-bayar`, { nominal: 312_000 });
    expect(pra.status).toBe(200);
    expect((await detail()).pembayaran).toEqual([]);
    expect(await trx()).toHaveLength(0);
    const nyata = (await bayar(0, { nominal: 312_000 })).body as Detail;
    expect(pra.body.cicilan).toEqual(nyata.cicilan);
    expect(pra.body.alokasi).toEqual(nyata.pembayaran[0]!.alokasi);

    expect((await budi.post(`/utang/cicilan/${ids[0]}/pratinjau-bayar`, { nominal: 1000 })).status).toBe(409);
    expect((await budi.post(`/utang/cicilan/${ids[2]}/pratinjau-bayar`, { nominal: 1000 })).status).toBe(409);
    const lebih = await budi.post(`/utang/cicilan/${ids[1]}/pratinjau-bayar`, { nominal: 5_000_000 });
    expect(lebih.status).toBe(422);
    expect(lebih.body.errors.nominal).toBeDefined();
    expect((await budi.post(`/utang/cicilan/${ids[1]}/pratinjau-bayar`, {})).status).toBe(400);
  });
});

describe("kunci edit / hapus", () => {
  it("bayar sebagian saja sudah mengunci pokok dan hapus", async () => {
    const { bayar, budi, id } = await siapFlat();
    await bayar(0, { nominal: 1_000 });
    expect((await budi.del(`/utang/${id}`)).status).toBe(409);
    expect((await budi.put(`/utang/${id}`, { arah: "utang", pihak: "Andi", pokok: 600_000, metodeBunga: "flat", bungaBps: 1200, tenorBulan: 6, tglJatuhTempo: 5, catatSaldo: false })).status).toBe(409);
  });
});
