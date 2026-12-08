import { describe, it, expect } from "vitest";
import { pecahTalangan } from "../scripts/pecah-talangan";
import { siapkan, sqlTest } from "./helpers";

type Tr = { id: string; tipe: string; nominal: number; kodeSistem: string | null; periodeId: string };

/**
 * Data lama sebelum talangan: split & trip dibuat lewat API lalu dikembalikan ke bentuk lama
 * (satu transaksi keluar sebesar total, tanpa transaksi talangan).
 */
async function siapDataLama() {
  const t = await siapkan();
  const p1 = (await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-01", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] })).body.periode.id as string;
  const split = (
    await t.budi.post("/split", {
      nama: "Nonton",
      tanggal: "2026-10-05",
      akunId: t.akun.BCA,
      kategoriId: t.makan,
      akunTerimaId: t.akun.GoPay,
      peserta: [
        { nama: "Saya", saya: true },
        { nama: "Andi", saya: false },
      ],
      items: [
        { nama: "Tiket saya", qty: 1, harga: 60_000, peserta: [0] },
        { nama: "Tiket Andi", qty: 1, harga: 240_000, peserta: [1] },
      ],
    })
  ).body;
  const trip = (
    await t.budi.post("/trip", { nama: "Bali", tanggal: "2026-10-06", akunId: t.akun.BCA, kategoriId: t.makan, peserta: ["Saya", "Bob", "Cici"].map((nama, i) => ({ nama, saya: i === 0 })) })
  ).body;
  const [S, B, C] = (trip.peserta as { id: string }[]).map((p) => p.id);
  const nota = (
    await t.budi.post(`/trip/${trip.id}/nota`, {
      nama: "Villa",
      tanggal: "2026-10-06",
      pembayarId: S,
      akunId: t.akun.BCA,
      kategoriId: t.makan,
      items: [{ nama: "Villa", qty: 1, harga: 300_000, peserta: [S, B, C] }],
    })
  ).body.nota[0];

  // Kembalikan ke bentuk lama
  await sqlTest`update transaksi set nominal = 300000 where id in ${sqlTest([split.transaksiId, nota.transaksiId])}`;
  await sqlTest`delete from transaksi where id in ${sqlTest([split.transaksiTalanganId, nota.transaksiTalanganId])}`;
  await sqlTest`update split_bill set transaksi_talangan_id = null`;
  await sqlTest`update trip_nota set transaksi_talangan_id = null`;
  // Tutup periode supaya setor periode lama ikut dihitung ulang
  const p2 = (await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [] })).body.periode.id as string;

  const trx = async () => (await t.budi.get("/transaksi?periodeId=semua&ukuran=100")).body.data as Tr[];
  const saldoAkhir = async () => ((await t.budi.get(`/periode/${p1}/ringkasan`)).body.perAkun as { akunId: string; saldoAkhir: number }[]).map((a) => [a.akunId, a.saldoAkhir]);
  const tabungan = async () => (await sqlTest`select akun_id, jenis, nominal from tabungan order by no`).map((r) => ({ ...r }));
  return { ...t, p1, p2, split, nota, trx, saldoAkhir, tabungan };
}

describe("scripts/pecah-talangan", () => {
  it("dry-run tidak menulis, tapi melaporkan rencana per pengguna", async () => {
    const { store, clock, trx } = await siapDataLama();
    const sebelum = await trx();
    const laporan = await pecahTalangan(store, clock, { tulis: false });
    expect(await trx()).toEqual(sebelum);
    const budi = laporan.find((x) => x.username === "budi")!;
    expect(budi.split).toEqual([{ nama: "Nonton", lama: 300_000, bagianSaya: 60_000, talangan: 240_000 }]);
    expect(budi.trip).toEqual([{ nama: "Bali", lama: 300_000, bagianSaya: 100_000, talangan: 200_000 }]);
    expect(budi.selisihSaldo).toEqual([]);
  });

  it("--tulis memecah split & trip; dijalankan dua kali hasilnya sama; saldo akhir & setor periode tetap", async () => {
    const { store, clock, trx, saldoAkhir, tabungan, split, nota } = await siapDataLama();
    const saldoSebelum = await saldoAkhir();
    const setorSebelum = await tabungan();

    await pecahTalangan(store, clock, { tulis: true });
    const hasil1 = await trx();
    const keluar = hasil1.filter((x) => x.tipe === "keluar");
    expect(keluar).toHaveLength(4);
    expect(keluar.find((x) => x.id === split.transaksiId)?.nominal).toBe(60_000);
    expect(keluar.find((x) => x.id === nota.transaksiId)?.nominal).toBe(100_000);
    expect(keluar.filter((x) => x.kodeSistem === "TALANGAN").map((x) => x.nominal).sort()).toEqual([200_000, 240_000]);
    // Talangan tetap di periode transaksi aslinya (periode yang sudah ditutup)
    const periodeAsli = keluar.find((x) => x.id === split.transaksiId)!.periodeId;
    expect(keluar.every((x) => x.periodeId === periodeAsli)).toBe(true);
    expect(await saldoAkhir()).toEqual(saldoSebelum);
    expect(await tabungan()).toEqual(setorSebelum);

    const laporan2 = await pecahTalangan(store, clock, { tulis: true });
    expect(laporan2.find((x) => x.username === "budi")).toMatchObject({ split: [], trip: [] });
    expect(await trx()).toEqual(hasil1);
  });
});
