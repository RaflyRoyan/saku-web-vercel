import { Hono } from "hono";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import { nowWibIso, todayWib, type Clock } from "../common/clock.js";
import { AppError, validationError } from "../common/errors.js";
import { jsonBody } from "../common/validation.js";
import type { DataTabel, Operasi } from "../db/store.js";
import { findOwned, newId, newRow, rowsOf, updatedRow, type Row } from "../repositories/rows.js";
import { rencanaSetorTerdampak, simpanSetor } from "../services/tabungan.js";
import { peringatanSaldo, resolveTransaksi } from "../services/transaksi.js";
import {
  barisCicilan,
  cekJadwal,
  cekUtang,
  cicilanDari,
  detailUtang,
  idKategoriDariKode,
  jadwalDari,
  kodeArus,
  KOLOM_TERKUNCI,
  kolomUtang,
  pastikanKategoriUtang,
  pratinjauBody,
  utangBody,
  type UtangBody,
} from "../services/utang.js";
import { hitungJadwal, totalJadwal } from "../services/utang-hitung.js";

const TABEL = ["Akun", "AkunPengguna", "Kategori", "Periode", "SaldoAwal", "Transaksi", "Tabungan", "Utang", "UtangCicilan"] as const;

function parseAll(data: DataTabel<(typeof TABEL)[number]>, kategori = rowsOf(data, "Kategori")) {
  return {
    akun: rowsOf(data, "Akun"),
    akunPengguna: rowsOf(data, "AkunPengguna"),
    kategori,
    periode: rowsOf(data, "Periode"),
    saldoAwal: rowsOf(data, "SaldoAwal"),
    transaksi: rowsOf(data, "Transaksi"),
    tabungan: rowsOf(data, "Tabungan"),
    utang: rowsOf(data, "Utang"),
    cicilan: rowsOf(data, "UtangCicilan"),
  };
}

type Isi = ReturnType<typeof parseAll>;
type T = Row<"Transaksi">["data"];
type Kolom = ReturnType<typeof kolomUtang>;

const tanpaAudit = (t: Omit<T, "created_by" | "created_at" | "updated_by" | "updated_at">, uid: string, clock: Clock): T => ({
  ...t,
  created_by: uid,
  created_at: nowWibIso(clock),
  updated_by: "",
  updated_at: null,
});

/** Kolom transaksi awal (terima / beri pinjaman) lewat aturan transaksi biasa. */
function kolomTransaksiAwal(s: Isi, uid: string, clock: Clock, k: Kolom, current?: T) {
  const awal = kodeArus(k.arah).awal;
  return resolveTransaksi(
    {
      tipe: awal.tipe,
      akunId: k.akun_id,
      kategoriId: idKategoriDariKode(s.kategori, awal.kode),
      nominal: k.pokok ?? 0,
      tanggal: k.tanggal ?? undefined,
      deskripsi: k.arah === "utang" ? `Pinjaman dari ${k.pihak}` : `Pinjaman ke ${k.pihak}`,
    },
    s,
    uid,
    clock,
    current,
    awal.kode,
  );
}

function periksa(body: Parameters<typeof cekJadwal>[0] & Partial<UtangBody>) {
  const errors = "arah" in body ? cekUtang(body as UtangBody) : cekJadwal(body);
  if (Object.keys(errors).length) throw validationError(errors);
}

export const utang = new Hono<AppEnv>();

utang.use(requireAuth);

/** Jadwal cicilan tanpa menyimpan, dengan fungsi hitung yang sama. */
utang.post("/pratinjau-jadwal", jsonBody(pratinjauBody), async (c) => {
  const body = c.req.valid("json");
  await loadSession(c);
  periksa(body);
  const jadwal = hitungJadwal({
    pokok: body.pokok,
    tanggal: body.tanggal ?? todayWib(c.var.clock),
    metodeBunga: body.metodeBunga,
    bungaBps: body.metodeBunga === "tanpa" ? 0 : body.bungaBps,
    tenorBulan: body.tenorBulan,
    tglJatuhTempo: body.tglJatuhTempo ?? 1,
  });
  return c.json({ cicilan: jadwal.map((j) => ({ ...j, total: j.pokok + j.bunga })), ...totalJadwal(jadwal) });
});

utang.get("/:id", async (c) => {
  const { user, data } = await loadSession(c, ["Utang", "UtangCicilan"]);
  const u = findOwned(rowsOf(data, "Utang"), c.req.param("id"), user.data.id);
  return c.json(detailUtang(u.data, cicilanDari(rowsOf(data, "UtangCicilan"), u.data.id), todayWib(c.var.clock)));
});

utang.post("/", jsonBody(utangBody), async (c) => {
  const body = c.req.valid("json");
  periksa(body);
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  const store = c.var.store();
  const s = parseAll(data, await pastikanKategoriUtang(store, rowsOf(data, "Kategori"), uid, clock));
  const hari = todayWib(clock);

  const kolom = kolomUtang(body, hari);
  const id = newId("Utang", s.utang);
  const cicilan = barisCicilan(id, uid, jadwalDari(kolom), s.cicilan, clock);

  const ops: Operasi[] = [];
  let transaksiId = "";
  let after = s.transaksi;
  let periodeId = "";
  let peringatan: string[] = [];
  if (kolom.catat_saldo) {
    const kolomTr = kolomTransaksiAwal(s, uid, clock, kolom);
    transaksiId = newId("Transaksi", s.transaksi);
    const baru = { id: transaksiId, user_id: uid, ...kolomTr, berulang_id: "", label: "" };
    ops.push({ jenis: "insert", tabel: "Transaksi", baris: [newRow("Transaksi", baru, uid, clock)] });
    after = [...s.transaksi, { data: tanpaAudit(baru, uid, clock) }];
    periodeId = kolomTr.periode_id;
    peringatan = peringatanSaldo(after[after.length - 1].data, s.saldoAwal, after, s.akun);
  }
  const baris = newRow("Utang", { id, user_id: uid, ...kolom, transaksi_id: transaksiId }, uid, clock);
  const setor = rencanaSetorTerdampak(periodeId ? [periodeId] : [], s.periode, s.saldoAwal, after, s.tabungan, uid, clock);
  await simpanSetor(store, setor, [
    { jenis: "insert", tabel: "Utang", baris: [baris] },
    ...(cicilan.length ? [{ jenis: "insert", tabel: "UtangCicilan", baris: cicilan } as Operasi] : []),
    ...ops,
  ]);
  const hasil = detailUtang(baris, cicilan, hari);
  return c.json({ ...hasil, peringatan }, 201);
});

/**
 * Ganti isi utang (semua field dikirim, kecuali `tanggal` dan `akunId` yang kalau tidak dikirim tetap).
 * pihak, keterangan, jatuhTempo, ingatkanHMin, aktif selalu boleh. Field lain hanya sebelum ada pembayaran:
 * jadwal dibuat ulang dan transaksi awal disesuaikan.
 */
utang.put("/:id", jsonBody(utangBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  const store = c.var.store();
  const target = findOwned(rowsOf(data, "Utang"), c.req.param("id"), uid);
  const u = target.data;
  const lama = cicilanDari(rowsOf(data, "UtangCicilan"), u.id);
  const s = parseAll(data, await pastikanKategoriUtang(store, rowsOf(data, "Kategori"), uid, clock));
  const hari = todayWib(clock);

  const penuh: UtangBody = { ...body, tanggal: body.tanggal ?? u.tanggal ?? undefined, akunId: body.akunId === undefined ? u.akun_id : body.akunId };
  periksa(penuh);
  const kolom = kolomUtang(penuh, hari);
  const terkunciBerubah = KOLOM_TERKUNCI.some((k) => kolom[k] !== u[k]);
  const sudahBayar = lama.some((x) => x.status === "lunas");
  if (terkunciBerubah && sudahBayar) {
    throw new AppError(409, "Utang yang sudah ada pembayaran hanya bisa diubah pihak, keterangan, jatuh tempo, pengingat, dan status aktif.");
  }

  const ops: Operasi[] = [];
  let transaksiId = u.transaksi_id;
  let after = s.transaksi;
  const periode: string[] = [];
  let transaksiAkhir: T | undefined;

  if (terkunciBerubah) {
    const trLama = s.transaksi.find((r) => r.data.id === u.transaksi_id);
    if (kolom.catat_saldo) {
      const kolomTr = kolomTransaksiAwal(s, uid, clock, kolom, trLama?.data);
      periode.push(kolomTr.periode_id);
      if (trLama) {
        const baru = updatedRow("Transaksi", trLama.data, kolomTr, uid, clock);
        ops.push({ jenis: "update", tabel: "Transaksi", baris: baru });
        after = s.transaksi.map((r) => (r === trLama ? { data: baru } : r));
        periode.push(trLama.data.periode_id);
        transaksiAkhir = baru;
      } else {
        transaksiId = newId("Transaksi", s.transaksi);
        const baru = { id: transaksiId, user_id: uid, ...kolomTr, berulang_id: "", label: "" };
        ops.push({ jenis: "insert", tabel: "Transaksi", baris: [newRow("Transaksi", baru, uid, clock)] });
        transaksiAkhir = tanpaAudit(baru, uid, clock);
        after = [...s.transaksi, { data: transaksiAkhir }];
      }
    } else if (trLama) {
      ops.push({ jenis: "delete", tabel: "Transaksi", id: trLama.data.id });
      after = s.transaksi.filter((r) => r !== trLama);
      periode.push(trLama.data.periode_id);
      transaksiId = "";
    }
    for (const x of lama) ops.push({ jenis: "delete", tabel: "UtangCicilan", id: x.id });
    const baru = barisCicilan(u.id, uid, jadwalDari(kolom), s.cicilan, clock);
    if (baru.length) ops.push({ jenis: "insert", tabel: "UtangCicilan", baris: baru });
  }

  const ubah = updatedRow("Utang", u, { ...kolom, transaksi_id: transaksiId }, uid, clock);
  const setor = rencanaSetorTerdampak(periode, s.periode, s.saldoAwal, after, s.tabungan, uid, clock);
  await simpanSetor(store, setor, [{ jenis: "update", tabel: "Utang", baris: ubah }, ...ops]);

  const cicilanBaru = terkunciBerubah ? cicilanDari(rowsOf(await store.read(["UtangCicilan"], { userId: uid }), "UtangCicilan"), u.id) : lama;
  const peringatan = transaksiAkhir ? peringatanSaldo(transaksiAkhir, s.saldoAwal, after, s.akun) : [];
  return c.json({ ...detailUtang(ubah, cicilanBaru, hari), peringatan });
});

utang.delete("/:id", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  const cicilan = cicilanDari(s.cicilan, u.id);
  if (cicilan.some((x) => x.status === "lunas")) throw new AppError(409, "Utang yang sudah ada pembayaran tidak bisa dihapus.");
  const tr = s.transaksi.find((r) => r.data.id === u.transaksi_id);
  const after = s.transaksi.filter((r) => r !== tr);
  const setor = rencanaSetorTerdampak(tr ? [tr.data.periode_id] : [], s.periode, s.saldoAwal, after, s.tabungan, uid, c.var.clock);
  await simpanSetor(c.var.store(), setor, [
    ...cicilan.map((x) => ({ jenis: "delete", tabel: "UtangCicilan", id: x.id }) as Operasi),
    ...(tr ? [{ jenis: "delete", tabel: "Transaksi", id: tr.data.id } as Operasi] : []),
    { jenis: "delete", tabel: "Utang", id: u.id },
  ]);
  return c.body(null, 204);
});
