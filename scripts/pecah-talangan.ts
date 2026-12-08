// Pecah transaksi keluar split bill & trip lama jadi bagian saya + Talangan (sekali jalan, aman diulang).
//
// Jalankan (butuh tsx karena import berakhiran .js; DATABASE_URL dari .env):
//   npm run migrasi:talangan              → dry-run (default): hanya mencetak rencana, tidak menulis
//   npm run migrasi:talangan -- --tulis   → simpan
// Jangan jalankan --tulis ke database produksi tanpa konfirmasi pemilik.
//
// Per pengguna, semua perubahan + hitung ulang setor periode terdampak (termasuk periode tertutup) = satu transaksi
// database. Total keluar per akun per periode tidak berubah, jadi saldo akhir tetap; selisih (kalau ada) dilaporkan.
import { pathToFileURL } from "node:url";
import { systemClock, type Clock } from "../server/common/clock.js";
import { createSql } from "../server/db/client.js";
import { PostgresStore, type Operasi, type Store } from "../server/db/store.js";
import { newId, newRow, rowsOf, updatedRow, type Row } from "../server/repositories/rows.js";
import { perubahan, parseAll, susunTransaksiTrip, TABEL, type Isi } from "../server/routes/trip.js";
import { idKategoriSistem } from "../server/services/pengguna.js";
import { saldoPerAkun } from "../server/services/saldo.js";
import { pecahTalangan as pecahKolom } from "../server/services/split.js";
import { rencanaSetorTerdampak, simpanSetor } from "../server/services/tabungan.js";

type T = Row<"Transaksi">["data"];

export interface RencanaPecah {
  nama: string;
  /** Σ transaksi keluar sebelum dipecah. */
  lama: number;
  bagianSaya: number;
  talangan: number;
}

export interface LaporanPengguna {
  username: string;
  split: RencanaPecah[];
  trip: RencanaPecah[];
  /** Split/trip yang dilewati karena datanya tidak sesuai bentuk lama atau gagal divalidasi. */
  dilewati: string[];
  /** Saldo akhir akun per periode yang berubah (seharusnya kosong). */
  selisihSaldo: { periodeId: string; akunId: string; sebelum: number; sesudah: number }[];
}

const SPLIT = ["SplitBill", "SplitPeserta"] as const;

/** Saldo akhir semua akun di semua periode pengguna. */
function petaSaldo(isi: Isi, uid: string): Map<string, number> {
  const peta = new Map<string, number>();
  for (const { data: p } of isi.periode) {
    if (p.user_id !== uid) continue;
    for (const [akunId, saldo] of saldoPerAkun(p.id, isi.saldoAwal, isi.transaksi)) peta.set(`${p.id}|${akunId}`, saldo);
  }
  return peta;
}

/** Pecah split lama: satu transaksi keluar sebesar total → bagian saya (nominal peserta "saya") + talangan. */
function pecahSplit(isi: Isi, uid: string, clock: Clock, data: { bill: Row<"SplitBill">[]; peserta: Row<"SplitPeserta">[] }, talanganId: string, laporan: LaporanPengguna) {
  const ops: Operasi[] = [];
  let transaksi = isi.transaksi;
  const periode: string[] = [];
  for (const { data: b } of data.bill) {
    if (b.user_id !== uid) continue;
    const utama = transaksi.find((r) => r.data.id === b.transaksi_id)?.data;
    // Sudah dipecah, atau tidak ada transaksi keluar
    if (b.transaksi_talangan_id || !utama) continue;
    const total = b.total ?? 0;
    const bagianSaya = data.peserta.find((p) => p.data.split_id === b.id && p.data.saya)?.data.nominal ?? 0;
    if ((utama.nominal ?? 0) !== total) {
      if ((utama.nominal ?? 0) !== bagianSaya) laporan.dilewati.push(`Split ${b.nama}: nominal transaksi ${utama.nominal} ≠ total ${total}`);
      continue;
    }
    if (bagianSaya >= total) continue;

    // Kolom transaksi saja (tanpa id & audit), sama dengan hasil resolveTransaksi
    const kolom = {
      periode_id: utama.periode_id,
      tanggal: utama.tanggal,
      tipe: utama.tipe,
      akun_id: utama.akun_id,
      akun_tujuan_id: utama.akun_tujuan_id,
      kategori_id: utama.kategori_id,
      nominal: utama.nominal,
      biaya_admin: utama.biaya_admin,
      deskripsi: utama.deskripsi,
    };
    const { utama: kolomUtama, talangan: kolomTalangan } = pecahKolom(kolom, bagianSaya, talanganId, b.nama);
    periode.push(utama.periode_id);
    if (kolomUtama) {
      ops.push({ jenis: "update", tabel: "Transaksi", baris: updatedRow("Transaksi", utama, kolomUtama, uid, clock) });
      transaksi = transaksi.map((r) => (r.data.id === utama.id ? { data: { ...r.data, ...kolomUtama } } : r));
    } else {
      ops.push({ jenis: "delete", tabel: "Transaksi", id: utama.id });
      transaksi = transaksi.filter((r) => r.data.id !== utama.id);
    }
    let talId = "";
    if (kolomTalangan) {
      talId = newId("Transaksi", transaksi);
      const baru = { id: talId, user_id: uid, ...kolomTalangan, berulang_id: "", label: "" };
      ops.push({ jenis: "insert", tabel: "Transaksi", baris: [newRow("Transaksi", baru, uid, clock)] });
      transaksi = [...transaksi, { data: { ...baru, created_by: uid, created_at: utama.created_at, updated_by: "", updated_at: null } as T }];
    }
    ops.push({ jenis: "update", tabel: "SplitBill", baris: updatedRow("SplitBill", b, { transaksi_id: kolomUtama ? utama.id : "", transaksi_talangan_id: talId }, uid, clock) });
    laporan.split.push({ nama: b.nama, lama: total, bagianSaya, talangan: total - bagianSaya });
  }
  return { ops, periode, isi: { ...isi, transaksi } };
}

/** Susun ulang transaksi keluar tiap trip (sama dengan mutasi trip); trip yang hasilnya tidak berubah dilewati. */
function pecahTrip(isi: Isi, uid: string, clock: Clock, talanganId: string, laporan: LaporanPengguna) {
  const ops: Operasi[] = [];
  const periode: string[] = [];
  let cur = isi;
  for (const { data: t } of isi.trip) {
    if (t.user_id !== uid) continue;
    const idTr = (s: Isi) => [...s.nota, ...s.bayar].filter((r) => r.data.trip_id === t.id).flatMap((r) => [r.data.transaksi_id, r.data.transaksi_talangan_id]).filter(Boolean);
    const jejak = (s: Isi) =>
      JSON.stringify(
        idTr(s)
          .map((id) => s.transaksi.find((r) => r.data.id === id)?.data)
          .filter((x) => x?.tipe === "keluar")
          .map((x) => [x!.id, x!.kategori_id, x!.nominal]),
      );
    const p = perubahan(cur, uid, clock);
    try {
      susunTransaksiTrip(p, uid, clock, t.id, talanganId);
    } catch (e) {
      laporan.dilewati.push(`Trip ${t.nama}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (jejak(cur) === jejak(p.isi)) continue;
    const keluar = (s: Isi) => idTr(s).map((id) => s.transaksi.find((r) => r.data.id === id)?.data).filter((x): x is T => x?.tipe === "keluar");
    const sesudah = keluar(p.isi);
    const talangan = sesudah.filter((x) => x.kategori_id === talanganId).reduce((a, x) => a + (x.nominal ?? 0), 0);
    const total = sesudah.reduce((a, x) => a + (x.nominal ?? 0), 0);
    laporan.trip.push({ nama: t.nama, lama: keluar(cur).reduce((a, x) => a + (x.nominal ?? 0), 0), bagianSaya: total - talangan, talangan });
    ops.push(...p.ops);
    periode.push(...p.periode);
    cur = p.isi;
  }
  return { ops, periode, isi: cur };
}

/** Jalankan untuk semua pengguna. `tulis: false` = dry-run, tidak ada yang ditulis (kategori TALANGAN pun tidak dibuat). */
export async function pecahTalangan(store: Store, clock: Clock, opsi: { tulis: boolean }): Promise<LaporanPengguna[]> {
  const master = await store.read(["Kategori", "Pengguna"]);
  let kategori = rowsOf(master, "Kategori");
  let talanganId = kategori.find((k) => k.data.kode_sistem === "TALANGAN")?.data.id ?? "";
  if (!talanganId && opsi.tulis) ({ id: talanganId, kategori } = await idKategoriSistem(store, kategori, "SYSTEM", clock, "TALANGAN"));
  // Dry-run tanpa kategori TALANGAN: id sementara, cukup untuk membedakan pecahan
  talanganId ||= "(TALANGAN baru)";

  const hasil: LaporanPengguna[] = [];
  for (const { data: u } of rowsOf(master, "Pengguna")) {
    const laporan: LaporanPengguna = { username: u.username, split: [], trip: [], dilewati: [], selisihSaldo: [] };
    hasil.push(laporan);
    // Hanya baris milik pengguna ini
    const data = await store.read([...TABEL, ...SPLIT], { userId: u.id });
    const awal: Isi = { ...parseAll(data), kategori };
    const s1 = pecahSplit(awal, u.id, clock, { bill: rowsOf(data, "SplitBill"), peserta: rowsOf(data, "SplitPeserta") }, talanganId, laporan);
    const s2 = pecahTrip(s1.isi, u.id, clock, talanganId, laporan);
    const ops = [...s1.ops, ...s2.ops];
    if (!ops.length) continue;

    const sebelum = petaSaldo(awal, u.id);
    const sesudah = petaSaldo(s2.isi, u.id);
    for (const kunci of new Set([...sebelum.keys(), ...sesudah.keys()])) {
      const a = sebelum.get(kunci) ?? 0;
      const b = sesudah.get(kunci) ?? 0;
      if (a !== b) {
        const [periodeId, akunId] = kunci.split("|");
        laporan.selisihSaldo.push({ periodeId, akunId, sebelum: a, sesudah: b });
      }
    }
    if (!opsi.tulis) continue;
    const setor = rencanaSetorTerdampak([...s1.periode, ...s2.periode], s2.isi.periode, s2.isi.saldoAwal, s2.isi.transaksi, s2.isi.tabungan, u.id, clock);
    await simpanSetor(store, setor, ops);
  }
  return hasil;
}

const rupiah = (n: number) => n.toLocaleString("id-ID");

async function main() {
  const tulis = process.argv.includes("--tulis");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL wajib diisi (.env).");
  const sql = createSql(url);
  try {
    console.log(tulis ? "Mode TULIS: perubahan disimpan." : "Mode DRY-RUN: tidak ada yang ditulis. Tambahkan --tulis untuk menyimpan.");
    const laporan = await pecahTalangan(new PostgresStore(sql), systemClock, { tulis });
    for (const l of laporan) {
      if (!l.split.length && !l.trip.length && !l.dilewati.length) continue;
      console.log(`\n== ${l.username}`);
      for (const [jenis, list] of [["Split", l.split], ["Trip", l.trip]] as const) {
        for (const x of list) console.log(`  ${jenis} ${x.nama}: ${rupiah(x.lama)} → bagian saya ${rupiah(x.bagianSaya)} + talangan ${rupiah(x.talangan)}`);
      }
      for (const d of l.dilewati) console.log(`  DILEWATI ${d}`);
      for (const d of l.selisihSaldo) console.log(`  SELISIH SALDO periode ${d.periodeId} akun ${d.akunId}: ${rupiah(d.sebelum)} → ${rupiah(d.sesudah)}`);
    }
    const n = laporan.reduce((a, l) => a + l.split.length + l.trip.length, 0);
    console.log(`\n${n} split/trip ${tulis ? "dipecah" : "akan dipecah"}.`);
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
