import { Hono, type Context } from "hono";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import { nowWibIso, todayWib, type Clock } from "../common/clock.js";
import { AppError, validationError } from "../common/errors.js";
import { formatRupiah } from "../common/format.js";
import { jsonBody } from "../common/validation.js";
import type { DataTabel, Operasi } from "../db/store.js";
import { findOwned, newId, newRow, rowsOf, updatedRow, type Row } from "../repositories/rows.js";
import { rencanaSetorTerdampak, simpanSetor } from "../services/tabungan.js";
import { peringatanSaldo, resolveTransaksi } from "../services/transaksi.js";
import {
  barisCicilan,
  bayarBebasBody,
  bayarBody,
  cekJadwal,
  cekUtang,
  cicilanDari,
  deskripsiBayar,
  detailUtang,
  idKategoriDariKode,
  jadwalDari,
  kodeArus,
  KOLOM_TERKUNCI,
  kolomUtang,
  pastikanKategoriUtang,
  pratinjauBody,
  sisaUtang,
  utangBody,
  type C,
  type U,
  type UtangBody,
} from "../services/utang.js";
import { daftarGabungan, filterUtang, pengingatUtang, ringkasanUtang } from "../services/utang-gabungan.js";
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

export function isiGabungan(data: DataTabel<(typeof TABEL_DAFTAR)[number]>) {
  return {
    utang: rowsOf(data, "Utang"),
    cicilan: rowsOf(data, "UtangCicilan"),
    splitBill: rowsOf(data, "SplitBill"),
    splitPeserta: rowsOf(data, "SplitPeserta"),
    tagihan: rowsOf(data, "TagihanQris"),
    trip: rowsOf(data, "Trip"),
    peserta: rowsOf(data, "TripPeserta"),
    nota: rowsOf(data, "TripNota"),
    item: rowsOf(data, "TripItem"),
    bayar: rowsOf(data, "TripBayar"),
  };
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

const TABEL_DAFTAR = ["Utang", "UtangCicilan", "SplitBill", "SplitPeserta", "TagihanQris", "Trip", "TripPeserta", "TripNota", "TripItem", "TripBayar"] as const;

const ARAH = ["utang", "piutang"];
const STATUS = ["aktif", "terlambat", "lunas", "semua"];
const SUMBER = ["manual", "split", "qris", "trip"];

/** Daftar gabungan: utang manual + split, QRIS, trip (read-only, tidak disalin). */
utang.get("/", async (c) => {
  const { arah, status, sumber } = c.req.query();
  const errors: Record<string, string[]> = {};
  if (arah && !ARAH.includes(arah)) errors.arah = ["Arah harus utang atau piutang."];
  if (status && !STATUS.includes(status)) errors.status = ["Status harus aktif, terlambat, lunas, atau semua."];
  if (sumber && !SUMBER.includes(sumber)) errors.sumber = ["Sumber harus manual, split, qris, atau trip."];
  if (Object.keys(errors).length) throw validationError(errors);

  const { user, data } = await loadSession(c, TABEL_DAFTAR);
  const uid = user.data.id;
  const hari = todayWib(c.var.clock);
  const isi = isiGabungan(data);
  return c.json({ ringkasan: ringkasanUtang(isi, uid, hari), items: filterUtang(daftarGabungan(isi, uid, hari), { arah, status, sumber }) });
});

/** Cicilan / jatuh tempo utang manual yang masuk jendela pengingat atau sudah terlambat. */
utang.get("/pengingat", async (c) => {
  const tanggal = c.req.query("tanggal");
  if (tanggal && !/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) throw validationError({ tanggal: ["Format tanggal harus yyyy-MM-dd."] });
  const { user, data } = await loadSession(c, ["Utang", "UtangCicilan"]);
  return c.json(pengingatUtang({ utang: rowsOf(data, "Utang"), cicilan: rowsOf(data, "UtangCicilan") }, user.data.id, tanggal ?? todayWib(c.var.clock)));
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

// ---------- Pembayaran ----------

type Arus = { readonly kode: string; readonly tipe: "masuk" | "keluar" };

/** Pembuat transaksi pembayaran: tiap `buat` memvalidasi lewat aturan transaksi biasa dan menampung hasilnya. */
function pembuatTransaksi(s: Isi, uid: string, clock: Clock, u: U, akunId: string, tanggal: string) {
  if (tanggal < (u.tanggal ?? "")) throw validationError({ tanggal: ["Tanggal bayar tidak boleh sebelum tanggal utang."] });
  const kode = kodeArus(u.arah);
  const baru: Omit<T, "created_by" | "created_at" | "updated_by" | "updated_at">[] = [];
  const dipakai: { data: { id: string } }[] = [...s.transaksi];
  /** Mengembalikan ID transaksi, atau "" kalau nominal 0 (tidak ada yang dicatat). */
  const buat = (arus: Arus, nominal: number, deskripsi: string): string => {
    if (nominal <= 0) return "";
    const kolom = resolveTransaksi(
      { tipe: arus.tipe, akunId, kategoriId: idKategoriDariKode(s.kategori, arus.kode), nominal, tanggal, deskripsi },
      s,
      uid,
      clock,
      undefined,
      arus.kode,
    );
    const id = newId("Transaksi", dipakai);
    dipakai.push({ data: { id } });
    baru.push({ id, user_id: uid, ...kolom, berulang_id: "", label: "" });
    return id;
  };
  return { baru, buat, kode };
}

/** Insert transaksi baru + hapus `hapus` + setor ulang periode terdampak + `ops`, satu `store.batch`. Mengembalikan peringatan saldo. */
async function simpanPembayaran(
  c: { var: AppEnv["Variables"] },
  s: Isi,
  uid: string,
  pembuat: ReturnType<typeof pembuatTransaksi>,
  hapus: T[],
  ops: Operasi[],
): Promise<string[]> {
  const clock = c.var.clock;
  const penuh = pembuat.baru.map((b) => tanpaAudit(b, uid, clock));
  const after = [...s.transaksi.filter((r) => !hapus.includes(r.data)), ...penuh.map((data) => ({ data }))];
  const periode = [...pembuat.baru.map((b) => b.periode_id), ...hapus.map((t) => t.periode_id)];
  const setor = rencanaSetorTerdampak(periode, s.periode, s.saldoAwal, after, s.tabungan, uid, clock);
  await simpanSetor(c.var.store(), setor, [
    ...ops,
    ...hapus.map((t) => ({ jenis: "delete", tabel: "Transaksi", id: t.id }) as Operasi),
    ...(pembuat.baru.length ? [{ jenis: "insert", tabel: "Transaksi", baris: pembuat.baru.map((b) => newRow("Transaksi", b, uid, clock)) } as Operasi] : []),
  ]);
  return [...new Set(penuh.flatMap((t) => peringatanSaldo(t, s.saldoAwal, after, s.akun)))];
}

async function mulaiBayar(c: Context<AppEnv>) {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data, await pastikanKategoriUtang(c.var.store(), rowsOf(data, "Kategori"), uid, c.var.clock));
  return { uid, s, hari: todayWib(c.var.clock) };
}

function responsDetail(u: U, cicilan: C[], hari: string, peringatan: string[]) {
  return { ...detailUtang(u, cicilan, hari), peringatan };
}

/** Bayar cicilan berikutnya: transaksi pokok + (kalau ada) transaksi bunga, atomik. Wajib berurutan. */
utang.post("/cicilan/:id/bayar", jsonBody(bayarBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const cc = findOwned(s.cicilan, c.req.param("id"), uid).data;
  const u = findOwned(s.utang, cc.utang_id, uid).data;
  if (cc.status === "lunas") throw new AppError(409, "Cicilan ini sudah lunas.");
  const semua = cicilanDari(s.cicilan, u.id);
  const berikut = semua.find((x) => x.status === "menunggu");
  if (berikut && berikut.id !== cc.id) throw new AppError(409, `Bayar cicilan ke-${berikut.no_urut} dulu.`);

  const tanggal = body.tanggal ?? hari;
  const p = pembuatTransaksi(s, uid, c.var.clock, u, body.akunId, tanggal);
  const urutan = `(${cc.no_urut}/${semua.length})`;
  const lunas = {
    status: "lunas",
    tanggal_bayar: tanggal,
    akun_id: body.akunId,
    transaksi_pokok_id: p.buat(p.kode.pokok, cc.pokok ?? 0, deskripsiBayar(u, "pokok", urutan)),
    transaksi_bunga_id: p.buat(p.kode.bunga, cc.bunga ?? 0, deskripsiBayar(u, "bunga", urutan)),
  };
  const baru = updatedRow("UtangCicilan", cc, lunas, uid, c.var.clock);
  const peringatan = await simpanPembayaran(c, s, uid, p, [], [{ jenis: "update", tabel: "UtangCicilan", baris: baru }]);
  return c.json(responsDetail(u, semua.map((x) => (x.id === cc.id ? baru : x)), hari, peringatan), 201);
});

/**
 * Batalkan pembayaran: hanya yang terakhir (urut mundur). Transaksi pokok & bunga dihapus.
 * Cicilan terjadwal kembali `menunggu` dengan bunga sesuai jadwal; pembayaran bebas dihapus barisnya.
 */
utang.delete("/cicilan/:id/bayar", async (c) => {
  const { uid, s, hari } = await mulaiBayar(c);
  const cc = findOwned(s.cicilan, c.req.param("id"), uid).data;
  const u = findOwned(s.utang, cc.utang_id, uid).data;
  if (cc.status !== "lunas") throw new AppError(409, "Cicilan ini belum dibayar.");
  const semua = cicilanDari(s.cicilan, u.id);
  const terakhir = semua.filter((x) => x.status === "lunas").at(-1);
  if (terakhir && terakhir.id !== cc.id) throw new AppError(409, `Batalkan pembayaran mulai dari yang terakhir (ke-${terakhir.no_urut}).`);

  const hapus = s.transaksi.map((r) => r.data).filter((t) => t.id === cc.transaksi_pokok_id || t.id === cc.transaksi_bunga_id);
  const bercicilan = (u.tenor_bulan ?? 0) > 0;
  const kembali = updatedRow(
    "UtangCicilan",
    cc,
    { status: "menunggu", bunga: cc.bunga_jadwal, tanggal_bayar: null, akun_id: "", transaksi_pokok_id: "", transaksi_bunga_id: "" },
    uid,
    c.var.clock,
  );
  const p = pembuatTransaksi(s, uid, c.var.clock, u, cc.akun_id, u.tanggal ?? "");
  await simpanPembayaran(c, s, uid, p, hapus, [
    bercicilan ? { jenis: "update", tabel: "UtangCicilan", baris: kembali } : { jenis: "delete", tabel: "UtangCicilan", id: cc.id },
  ]);
  const sisa = bercicilan ? semua.map((x) => (x.id === cc.id ? kembali : x)) : semua.filter((x) => x.id !== cc.id);
  return c.json(responsDetail(u, sisa, hari, []));
});

/** Baris pembayaran bebas (utang tanpa cicilan): langsung lunas, tanpa bunga & jatuh tempo. */
function barisBebas(s: Isi, u: U, uid: string, clock: Clock, nominal: number, tanggal: string, akunId: string, pokokId: string) {
  const noUrut = Math.max(0, ...cicilanDari(s.cicilan, u.id).map((x) => x.no_urut ?? 0)) + 1;
  return newRow(
    "UtangCicilan",
    {
      id: newId("UtangCicilan", s.cicilan),
      user_id: uid,
      utang_id: u.id,
      no_urut: noUrut,
      jatuh_tempo: null,
      pokok: nominal,
      bunga: 0,
      bunga_jadwal: 0,
      status: "lunas",
      tanggal_bayar: tanggal,
      akun_id: akunId,
      transaksi_pokok_id: pokokId,
      transaksi_bunga_id: "",
    },
    uid,
    clock,
  );
}

const bebasSaja = (u: U) => {
  if ((u.tenor_bulan ?? 0) > 0) throw new AppError(409, "Utang bercicilan dibayar lewat cicilan.");
};

/** Bayar bebas untuk utang tanpa cicilan: nominal > 0 dan ≤ sisa, tanpa bunga. */
utang.post("/:id/bayar", jsonBody(bayarBebasBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  bebasSaja(u);
  const lama = cicilanDari(s.cicilan, u.id);
  const { sisa } = sisaUtang(u, lama);
  if (body.nominal > sisa) {
    const pesan = `Nominal melebihi sisa utang ${formatRupiah(sisa)}.`;
    throw new AppError(422, pesan, { nominal: [pesan] });
  }
  const tanggal = body.tanggal ?? hari;
  const p = pembuatTransaksi(s, uid, c.var.clock, u, body.akunId, tanggal);
  const baris = barisBebas(s, u, uid, c.var.clock, body.nominal, tanggal, body.akunId, p.buat(p.kode.pokok, body.nominal, deskripsiBayar(u, "pokok")));
  const peringatan = await simpanPembayaran(c, s, uid, p, [], [{ jenis: "insert", tabel: "UtangCicilan", baris: [baris] }]);
  return c.json(responsDetail(u, [...lama, baris], hari, peringatan), 201);
});

/**
 * Lunasi dipercepat: semua cicilan menunggu jadi lunas dengan pokok penuh. Bunga hanya dibayar untuk cicilan yang
 * jatuh tempo ≤ tanggal pelunasan; cicilan mendatang `bunga = 0` (bunga_jadwal tetap). Utang tanpa cicilan: bayar seluruh sisa.
 */
utang.post("/:id/lunasi", jsonBody(bayarBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  const lama = cicilanDari(s.cicilan, u.id);
  const { sisa } = sisaUtang(u, lama);
  if (sisa <= 0) throw new AppError(409, "Utang sudah lunas.");
  const tanggal = body.tanggal ?? hari;
  const p = pembuatTransaksi(s, uid, c.var.clock, u, body.akunId, tanggal);

  if ((u.tenor_bulan ?? 0) === 0) {
    const baris = barisBebas(s, u, uid, c.var.clock, sisa, tanggal, body.akunId, p.buat(p.kode.pokok, sisa, deskripsiBayar(u, "pokok")));
    const peringatan = await simpanPembayaran(c, s, uid, p, [], [{ jenis: "insert", tabel: "UtangCicilan", baris: [baris] }]);
    return c.json(responsDetail(u, [...lama, baris], hari, peringatan));
  }

  const ops: Operasi[] = [];
  const hasil = lama.map((cc) => {
    if (cc.status === "lunas") return cc;
    const urutan = `(${cc.no_urut}/${lama.length})`;
    const bunga = cc.jatuh_tempo && cc.jatuh_tempo <= tanggal ? (cc.bunga ?? 0) : 0;
    const baru = updatedRow(
      "UtangCicilan",
      cc,
      {
        status: "lunas",
        bunga,
        tanggal_bayar: tanggal,
        akun_id: body.akunId,
        transaksi_pokok_id: p.buat(p.kode.pokok, cc.pokok ?? 0, deskripsiBayar(u, "pokok", urutan)),
        transaksi_bunga_id: p.buat(p.kode.bunga, bunga, deskripsiBayar(u, "bunga", urutan)),
      },
      uid,
      c.var.clock,
    );
    ops.push({ jenis: "update", tabel: "UtangCicilan", baris: baru });
    return baru;
  });
  const peringatan = await simpanPembayaran(c, s, uid, p, [], ops);
  return c.json(responsDetail(u, hasil, hari, peringatan));
});
