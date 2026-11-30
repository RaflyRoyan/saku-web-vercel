import { describe, expect, it } from "vitest";
import { BUDI } from "./helpers";
import { siap } from "./utang-siap";

type Item = { id: string; sumber: string; arah: string; pihak: string; keterangan: string; pokok: number; terbayar: number; sisa: number; jatuhTempo: string | null; status: string; rujukan: { tipe: string; id: string } };
type Peserta = { id: string; nama: string; saya: boolean; nominal: number };

/** Satu split (Andi belum lunas), satu tagihan QRIS, satu trip (Saya berutang 50.000 ke Najib). */
async function siapGabungan() {
  const t = await siap();
  const split = (
    await t.budi.post("/split", {
      nama: "Makan Bakmi",
      tanggal: "2026-10-29",
      akunId: t.akun.BCA,
      kategoriId: t.makan,
      akunTerimaId: t.akun.GoPay,
      pajak: 6_000,
      peserta: [{ nama: "Saya", saya: true }, { nama: "Andi", saya: false }],
      items: [{ nama: "Bakmi", qty: 1, harga: 30_000, peserta: [0] }, { nama: "Nasi", qty: 1, harga: 30_000, peserta: [1] }],
    })
  ).body;
  const andi = (split.peserta as Peserta[]).find((p) => p.nama === "Andi")!;
  const qris = (await t.budi.post("/tagihan-qris", { nominal: 25_000, keterangan: "Kaos L", akunId: t.akun.GoPay, kategoriId: t.gaji })).body;
  const trip = (
    await t.budi.post("/trip", {
      nama: "Liburan X",
      tanggal: "2026-10-28",
      akunId: t.akun.GoPay,
      kategoriId: t.makan,
      peserta: ["Saya", "Najib"].map((nama, i) => ({ nama, saya: i === 0 })),
    })
  ).body;
  const [saya, najib] = trip.peserta as Peserta[];
  await t.budi.post(`/trip/${trip.id}/nota`, {
    nama: "Villa",
    tanggal: "2026-10-29",
    pembayarId: najib.id,
    items: [{ nama: "Villa", qty: 1, harga: 100_000, peserta: [saya.id, najib.id] }],
  });
  const daftar = async (q = "") => (await t.budi.get(`/utang${q}`)).body as { ringkasan: Record<string, number>; items: Item[] };
  return { ...t, split, andi, qris, trip, saya, najib, daftar };
}

describe("daftar gabungan", () => {
  it("U12: split belum lunas, QRIS menunggu, dan saran trip muncul read-only dengan rujukan benar; hilang setelah lunas", async () => {
    const { budi, daftar, split, andi, qris, trip, najib, saya } = await siapGabungan();
    const d = await daftar();
    expect(d.items).toHaveLength(3);
    const s = d.items.find((i) => i.sumber === "split")!;
    expect(s).toMatchObject({ id: andi.id, arah: "piutang", pihak: "Andi", keterangan: "Makan Bakmi", pokok: andi.nominal, sisa: andi.nominal, terbayar: 0, status: "aktif", jatuhTempo: null, rujukan: { tipe: "split", id: split.id } });
    const q = d.items.find((i) => i.sumber === "qris")!;
    expect(q).toMatchObject({ id: qris.id, arah: "piutang", keterangan: "Kaos L", sisa: 25_000, rujukan: { tipe: "qris", id: qris.id } });
    const tr = d.items.find((i) => i.sumber === "trip")!;
    expect(tr).toMatchObject({ id: `${trip.id}:${najib.id}`, arah: "utang", pihak: "Najib", keterangan: "Liburan X", sisa: 50_000, rujukan: { tipe: "trip", id: trip.id } });
    expect(d.ringkasan).toEqual({ totalUtang: 50_000, totalPiutang: andi.nominal + 25_000, jumlahJatuhTempo: 0, jumlahTerlambat: 0 });

    expect((await daftar("?sumber=qris")).items.map((i) => i.sumber)).toEqual(["qris"]);
    expect((await daftar("?arah=utang")).items.map((i) => i.sumber)).toEqual(["trip"]);
    // Item non-manual tidak punya detail /utang/{id}
    expect((await budi.get("/utang/" + andi.id)).status).toBe(404);

    await budi.put(`/split/${split.id}/peserta/${andi.id}/lunas`, { lunas: true });
    await budi.put(`/tagihan-qris/${qris.id}/lunas`, { lunas: true });
    await budi.post(`/trip/${trip.id}/bayar`, { dariId: saya.id, keId: najib.id, nominal: 50_000 });
    const akhir = await daftar();
    expect(akhir.items).toEqual([]);
    expect(akhir.ringkasan).toEqual({ totalUtang: 0, totalPiutang: 0, jumlahJatuhTempo: 0, jumlahTerlambat: 0 });
  });

  it("manual: filter arah/status, arsip tersembunyi, ringkasan jatuh tempo & terlambat", async () => {
    const { buat, budi, daftar, akun } = await siap().then(async (t) => ({ ...t, daftar: async (q = "") => (await t.budi.get(`/utang${q}`)).body as { ringkasan: Record<string, number>; items: Item[] } }));
    const a = await buat({ pokok: 500_000, jatuhTempo: "2026-11-02", catatSaldo: false, akunId: undefined });
    const b = await buat({ arah: "piutang", pihak: "Citra", pokok: 300_000, jatuhTempo: "2026-10-20", catatSaldo: false, akunId: undefined });
    const c = await buat({ pihak: "Dodi", pokok: 200_000, aktif: false, catatSaldo: false, akunId: undefined });

    const d = await daftar();
    expect(d.items.map((i) => i.id).sort()).toEqual([a.body.id, b.body.id].sort());
    expect(d.ringkasan).toEqual({ totalUtang: 500_000, totalPiutang: 300_000, jumlahJatuhTempo: 1, jumlahTerlambat: 1 });
    expect(d.items.find((i) => i.id === b.body.id)).toMatchObject({ sumber: "manual", status: "terlambat", jatuhTempo: "2026-10-20", rujukan: { tipe: "manual", id: b.body.id } });
    expect((await daftar("?status=terlambat")).items.map((i) => i.id)).toEqual([b.body.id]);
    expect((await daftar("?arah=piutang")).items.map((i) => i.id)).toEqual([b.body.id]);
    expect((await daftar("?status=semua")).items).toHaveLength(3);
    expect((await daftar("?status=semua")).items.some((i) => i.id === c.body.id)).toBe(true);

    await budi.post(`/utang/${b.body.id}/bayar`, { nominal: 300_000, akunId: akun.BCA });
    expect((await daftar()).items.map((i) => i.id)).toEqual([a.body.id]);
    expect((await daftar("?status=lunas")).items.map((i) => i.id)).toEqual([b.body.id]);
    expect((await daftar("?status=lunas")).items[0]).toMatchObject({ sisa: 0, terbayar: 300_000, jatuhTempo: null });
  });

  it("query tidak valid → 400", async () => {
    const { budi } = await siap();
    for (const q of ["?arah=x", "?status=x", "?sumber=x"]) expect((await budi.get(`/utang${q}`)).status, q).toBe(400);
  });

  it("U14: pengguna lain tidak melihat utang Budi", async () => {
    const { buat, admin } = await siap();
    await buat({ catatSaldo: false, akunId: undefined });
    expect((await admin.get("/utang")).body.items).toEqual([]);
    expect((await admin.get("/utang/pengingat")).body).toEqual([]);
  });
});

/** Majukan jam palsu lalu login ulang: token berlaku 30 hari, sedangkan tes melompat berbulan-bulan. */
async function majukan(t: Awaited<ReturnType<typeof siap>>, iso: string) {
  t.clock.set(iso);
  await t.budi.post("/auth/login", { username: BUDI.username, password: BUDI.password });
}

describe("pengingat utang", () => {
  it("U13: H-min, terlambat, dan jatuh tempo tgl 31 di Februari", async () => {
    const t = await siap();
    const { buat, budi } = t;
    const cic = await buat({ pokok: 300_000, tanggal: "2027-01-10", tenorBulan: 3, tglJatuhTempo: 31, catatSaldo: false, akunId: undefined });
    const manual = await buat({ pihak: "Eka", pokok: 100_000, jatuhTempo: "2027-02-27", ingatkanHMin: 1, catatSaldo: false, akunId: undefined });

    // Hari ini 30 Okt 2026: belum ada yang masuk jendela
    expect((await budi.get("/utang/pengingat")).body).toEqual([]);

    await majukan(t, "2027-02-24T03:00:00Z");
    expect((await budi.get("/utang/pengingat")).body).toEqual([]);

    await majukan(t, "2027-02-26T03:00:00Z");
    const a = (await budi.get("/utang/pengingat")).body;
    expect(a).toHaveLength(2);
    // Urut jatuh tempo: manual (27 Feb) lebih dulu dari cicilan (28 Feb)
    expect(a[0]).toMatchObject({ utangId: manual.body.id, cicilanId: null, jatuhTempo: "2027-02-27", status: "akan_datang", sisaHari: 1, nominal: 100_000 });
    expect(a[1]).toMatchObject({ utangId: cic.body.id, cicilanId: cic.body.cicilan[0].id, jatuhTempo: "2027-02-28", status: "akan_datang", sisaHari: 2, nominal: 100_000 });
    expect(a[1].utang).toMatchObject({ pihak: "Andi", sumber: "manual" });

    await majukan(t, "2027-03-01T03:00:00Z");
    const b = (await budi.get("/utang/pengingat")).body;
    expect(b.map((x: { status: string }) => x.status)).toEqual(["terlambat", "terlambat"]);
    expect((await budi.get("/utang?status=terlambat")).body.items).toHaveLength(2);

    // Arsip tidak mengingatkan; query tanggal menggeser acuan
    await budi.put("/utang/" + manual.body.id, { arah: "utang", pihak: "Eka", pokok: 100_000, jatuhTempo: "2027-02-27", ingatkanHMin: 1, catatSaldo: false, aktif: false });
    expect((await budi.get("/utang/pengingat")).body).toHaveLength(1);
    expect((await budi.get("/utang/pengingat?tanggal=2027-02-28")).body[0]).toMatchObject({ status: "hari_ini", sisaHari: 0 });
    expect((await budi.get("/utang/pengingat?tanggal=salah")).status).toBe(400);
  });

  it("cicilan sudah lunas tidak mengingatkan; yang berikutnya yang tampil", async () => {
    const t = await siap();
    const { buat, budi, akun } = t;
    const r = await buat({ pokok: 300_000, tenorBulan: 3, tglJatuhTempo: 5, catatSaldo: false, akunId: undefined });
    await majukan(t, "2026-11-04T03:00:00Z");
    expect((await budi.get("/utang/pengingat")).body[0]).toMatchObject({ cicilanId: r.body.cicilan[0].id, sisaHari: 1 });
    await budi.post(`/utang/cicilan/${r.body.cicilan[0].id}/bayar`, { akunId: akun.BCA });
    expect((await budi.get("/utang/pengingat")).body).toEqual([]);
    await majukan(t, "2026-12-03T03:00:00Z");
    expect((await budi.get("/utang/pengingat")).body[0]).toMatchObject({ cicilanId: r.body.cicilan[1].id });
  });
});

describe("dashboard", () => {
  it("U15: memuat blok utang dan tidak mengubah field lama", async () => {
    const { buat, budi } = await siap();
    await buat({ pokok: 500_000, jatuhTempo: "2026-11-02", catatSaldo: false, akunId: undefined });
    const d = (await budi.get("/dashboard")).body;
    expect(d.utang).toEqual({ totalUtang: 500_000, totalPiutang: 0, jumlahJatuhTempo: 1, jumlahTerlambat: 0 });
    for (const k of ["ringkasan", "anggaran", "totalTabungan", "pengingat", "transaksiTerakhir"]) expect(d, k).toHaveProperty(k);
  });
});
