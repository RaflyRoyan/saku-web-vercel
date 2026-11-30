import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cicilanDari, detailUtang, susunBuku } from "../server/services/utang";
import type { Row } from "../server/repositories/rows";
import { dariDb } from "../server/db/store";
import type { NamaTabel } from "../server/db/schema";
import { sqlTest } from "./helpers";

const baca = (f: string) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8");
const LAMA = baca("20261129000000_utang.sql").replaceAll("public.", "");
const BARU = baca("20261201000000_utang_pembayaran.sql");

class Batal extends Error {}

describe("U20 migrasi data lama", () => {
  it("detail sesudah migrasi sama dengan sebelumnya; aman diulang", async () => {
    await expect(
      sqlTest.begin(async (sql) => {
        await sql.unsafe("create schema uji_migrasi");
        await sql.unsafe("set local search_path to uji_migrasi");
        await sql.unsafe("create table pengguna (id text primary key)");
        await sql.unsafe("insert into pengguna values ('U1')");
        await sql.unsafe(LAMA);
        // U-A bercicilan: cicilan 1 lunas normal, 2 dilunasi dipercepat (bunga 0), 3 menunggu. U-B bebas: dua pembayaran.
        await sql.unsafe(`insert into utang (id,user_id,arah,pihak,tanggal,pokok,tenor_bulan,metode_bunga) values
          ('A','U1','utang','Andi','2026-08-01',300000,3,'flat'), ('B','U1','piutang','Budi','2026-08-01',500000,0,'tanpa')`);
        await sql.unsafe(`insert into utang_cicilan (id,user_id,utang_id,no_urut,jatuh_tempo,pokok,bunga,bunga_jadwal,status,tanggal_bayar,akun_id,transaksi_pokok_id,transaksi_bunga_id) values
          ('C1','U1','A',1,'2026-09-05',100000,3000,3000,'lunas','2026-09-04','AK1','T1','T2'),
          ('C2','U1','A',2,'2026-10-05',100000,0,3000,'lunas','2026-09-04','AK1','T3',''),
          ('C3','U1','A',3,'2026-11-05',100000,3000,3000,'menunggu',null,'','',''),
          ('F1','U1','B',1,null,150000,0,0,'lunas','2026-09-10','AK2','T4',''),
          ('F2','U1','B',2,null,50000,0,0,'lunas','2026-09-11','AK2','T5','')`);

        await sql.unsafe(BARU);
        await sql.unsafe(BARU); // idempoten

        const tabel = async (n: string, t: NamaTabel) => [...(await sql.unsafe(`select * from ${n} order by no`))].map((r) => ({ data: dariDb(t, r as Record<string, unknown>) }));
        const utang = (await tabel("utang", "Utang")) as unknown as Row<"Utang">[];
        const cicilan = (await tabel("utang_cicilan", "UtangCicilan")) as unknown as Row<"UtangCicilan">[];
        const pembayaran = (await tabel("utang_pembayaran", "UtangPembayaran")) as unknown as Row<"UtangPembayaran">[];
        const alokasi = (await tabel("utang_pembayaran_alokasi", "UtangPembayaranAlokasi")) as unknown as Row<"UtangPembayaranAlokasi">[];

        expect(cicilan.map((c) => c.data.id)).toEqual(["C1", "C2", "C3"]);
        expect(Object.keys(cicilan[0]!.data)).not.toContain("status");
        expect(pembayaran.map((p) => [p.data.utang_id, p.data.jenis, p.data.nominal, p.data.pokok, p.data.bunga, p.data.akun_id, p.data.transaksi_pokok_id, p.data.transaksi_bunga_id])).toEqual([
          ["A", "cicilan", 103000, 100000, 3000, "AK1", "T1", "T2"],
          ["A", "cicilan", 100000, 100000, 0, "AK1", "T3", ""],
          ["B", "bebas", 150000, 150000, 0, "AK2", "T4", ""],
          ["B", "bebas", 50000, 50000, 0, "AK2", "T5", ""],
        ]);
        expect(alokasi).toHaveLength(2);

        const detail = (id: string) => detailUtang(utang.find((u) => u.data.id === id)!.data, susunBuku({ cicilan, pembayaran, alokasi }, id), "2026-10-30");
        const a = detail("A");
        expect(a).toMatchObject({ terbayar: 200000, sisa: 100000, status: "aktif", cicilanLunas: 2, cicilanTotal: 3, jatuhTempo: "2026-11-05" });
        expect(a.cicilan.map((c) => [c.status, c.bunga, c.sisaTagihan])).toEqual([["lunas", 3000, 0], ["lunas", 0, 0], ["menunggu", 3000, 103000]]);
        expect(a.pembayaran.map((p) => p.bisaDibatalkan)).toEqual([false, true]);
        expect(detail("B")).toMatchObject({ terbayar: 200000, sisa: 300000, status: "aktif", cicilan: [] });
        expect(cicilanDari(cicilan, "B")).toEqual([]);
        throw new Batal(); // jangan simpan skema uji
      }),
    ).rejects.toThrow(Batal);
  });
});
