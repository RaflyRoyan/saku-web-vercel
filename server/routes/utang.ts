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
  alokasiDto,
  barisCicilan,
  bayarBebasBody,
  bayarBody,
  bayarCicilanBody,
  cekJadwal,
  cekUtang,
  cicilanDari,
  cicilanDto,
  deskripsiBayar,
  detailUtang,
  idBaru,
  idKategoriDariKode,
  jadwalDari,
  kodeArus,
  KOLOM_TERKUNCI,
  kolomUtang,
  pastikanKategoriUtang,
  pratinjauBayarBody,
  pratinjauBody,
  sisaUtang,
  statusUtang,
  susunBuku,
  utangBody,
  type A,
  type Buku,
  type C,
  type P,
  type TabelBayar,
  type U,
  type UtangBody,
} from "../services/utang.js";
import { daftarGabungan, filterUtang, pengingatUtang, ringkasanUtang } from "../services/utang-gabungan.js";
import { alokasiBayar, hitungJadwal, totalJadwal, type Alokasi } from "../services/utang-hitung.js";

const TABEL = ["Akun", "AkunPengguna", "Kategori", "Periode", "SaldoAwal", "Transaksi", "Tabungan", "Utang", "UtangCicilan", "UtangPembayaran", "UtangPembayaranAlokasi"] as const;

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
    pembayaran: rowsOf(data, "UtangPembayaran"),
    alokasi: rowsOf(data, "UtangPembayaranAlokasi"),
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
    pembayaran: rowsOf(data, "UtangPembayaran"),
    alokasi: rowsOf(data, "UtangPembayaranAlokasi"),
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

const tabelBayar = (data: DataTabel<"UtangCicilan" | "UtangPembayaran" | "UtangPembayaranAlokasi">) => ({
  cicilan: rowsOf(data, "UtangCicilan"),
  pembayaran: rowsOf(data, "UtangPembayaran"),
  alokasi: rowsOf(data, "UtangPembayaranAlokasi"),
});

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

const TABEL_BUKU = ["Utang", "UtangCicilan", "UtangPembayaran", "UtangPembayaranAlokasi"] as const;
const TABEL_DAFTAR = ["Utang", "UtangCicilan", "UtangPembayaran", "UtangPembayaranAlokasi", "SplitBill", "SplitPeserta", "TagihanQris", "Trip", "TripPeserta", "TripNota", "TripItem", "TripBayar"] as const;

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
  const { user, data } = await loadSession(c, TABEL_BUKU);
  return c.json(pengingatUtang({ utang: rowsOf(data, "Utang"), ...tabelBayar(data) }, user.data.id, tanggal ?? todayWib(c.var.clock)));
});

utang.get("/:id", async (c) => {
  const { user, data } = await loadSession(c, TABEL_BUKU);
  const u = findOwned(rowsOf(data, "Utang"), c.req.param("id"), user.data.id);
  return c.json(detailUtang(u.data, susunBuku(tabelBayar(data), u.data.id), todayWib(c.var.clock)));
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
  const buku = susunBuku({ cicilan: cicilan.map((data) => ({ data })), pembayaran: [], alokasi: [] }, id);
  const hasil = detailUtang(baris, buku, hari);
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
  const sudahBayar = rowsOf(data, "UtangPembayaran").some((r) => r.data.utang_id === u.id);
  if (terkunciBerubah && sudahBayar) {
    throw new AppError(409, "Utang yang sudah ada pembayaran hanya bisa diubah pihak, keterangan, jatuh tempo, pengingat, dan status aktif.");
  }

  const ops: Operasi[] = [];
  let cicilanBaru = s.cicilan;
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
    cicilanBaru = baru.map((data) => ({ data }));
  }

  const ubah = updatedRow("Utang", u, { ...kolom, transaksi_id: transaksiId }, uid, clock);
  const setor = rencanaSetorTerdampak(periode, s.periode, s.saldoAwal, after, s.tabungan, uid, clock);
  await simpanSetor(store, setor, [{ jenis: "update", tabel: "Utang", baris: ubah }, ...ops]);

  const peringatan = transaksiAkhir ? peringatanSaldo(transaksiAkhir, s.saldoAwal, after, s.akun) : [];
  const buku = susunBuku({ cicilan: cicilanBaru, pembayaran: s.pembayaran, alokasi: s.alokasi }, u.id);
  return c.json({ ...detailUtang(ubah, buku, hari), peringatan });
});

utang.delete("/:id", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  const cicilan = cicilanDari(s.cicilan, u.id);
  if (s.pembayaran.some((r) => r.data.utang_id === u.id)) throw new AppError(409, "Utang yang sudah ada pembayaran tidak bisa dihapus.");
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
type TrBaru = Omit<T, "created_by" | "created_at" | "updated_by" | "updated_at">;

/** Pembuat transaksi pembayaran: tiap `buat` memvalidasi lewat aturan transaksi biasa dan menampung hasilnya. */
function pembuatTransaksi(s: Isi, uid: string, clock: Clock, akunId: string, tanggal: string) {
  const baru: TrBaru[] = [];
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
  return { baru, buat };
}

/** Insert transaksi `baru` + hapus `hapus` + setor ulang periode terdampak + `ops`, satu `store.batch`. Mengembalikan peringatan saldo. */
async function simpanPembayaran(c: { var: AppEnv["Variables"] }, s: Isi, uid: string, baru: TrBaru[], hapus: T[], ops: Operasi[]): Promise<string[]> {
  const clock = c.var.clock;
  const penuh = baru.map((b) => tanpaAudit(b, uid, clock));
  const after = [...s.transaksi.filter((r) => !hapus.includes(r.data)), ...penuh.map((data) => ({ data }))];
  const periode = [...baru.map((b) => b.periode_id), ...hapus.map((t) => t.periode_id)];
  const setor = rencanaSetorTerdampak(periode, s.periode, s.saldoAwal, after, s.tabungan, uid, clock);
  await simpanSetor(c.var.store(), setor, [
    ...ops,
    ...hapus.map((t) => ({ jenis: "delete", tabel: "Transaksi", id: t.id }) as Operasi),
    ...(baru.length ? [{ jenis: "insert", tabel: "Transaksi", baris: baru.map((b) => newRow("Transaksi", b, uid, clock)) } as Operasi] : []),
  ]);
  return [...new Set(penuh.flatMap((t) => peringatanSaldo(t, s.saldoAwal, after, s.akun)))];
}

async function mulaiBayar(c: Context<AppEnv>) {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data, await pastikanKategoriUtang(c.var.store(), rowsOf(data, "Kategori"), uid, c.var.clock));
  return { uid, s, hari: todayWib(c.var.clock) };
}

/** Tanggal bayar tidak boleh sebelum tanggal utang atau pembayaran terakhir, supaya urutan pembayaran = urutan tanggal. */
function cekTanggal(u: U, buku: Buku, tanggal: string) {
  if (tanggal < (u.tanggal ?? "")) throw validationError({ tanggal: ["Tanggal bayar tidak boleh sebelum tanggal utang."] });
  const terakhir = buku.pembayaran.at(-1)?.tanggal ?? "";
  if (tanggal < terakhir) throw validationError({ tanggal: [`Tanggal bayar tidak boleh sebelum pembayaran terakhir (${terakhir}).`] });
}

interface Rencana {
  jenis: "cicilan" | "bebas" | "lunasi";
  tanggal: string;
  akunId: string;
  /** Pokok pembayaran bebas (tanpa alokasi). */
  pokokBebas?: number;
  alokasi: Alokasi[];
  /** Cicilan yang bunga tagihannya diubah (lunasi dipercepat). */
  cicilanUbah?: C[];
}

/** Simpan satu pembayaran beserta alokasi dan transaksinya, lalu kembalikan detail utang terbaru. */
async function catatPembayaran(c: Context<AppEnv>, s: Isi, uid: string, hari: string, u: U, buku: Buku, r: Rencana) {
  const clock = c.var.clock;
  const pokok = r.pokokBebas ?? r.alokasi.reduce((n, a) => n + a.pokok, 0);
  const bunga = r.alokasi.reduce((n, a) => n + a.bunga, 0);
  const nomor = alokasiDto(buku, r.alokasi).map((a) => a.noUrut);
  const total = buku.cicilan.length;
  const urutan = !nomor.length ? "" : nomor.length === 1 ? `(${nomor[0]}/${total})` : `(cicilan ${nomor[0]}–${nomor.at(-1)}/${total})`;
  const kode = kodeArus(u.arah);
  const p = pembuatTransaksi(s, uid, clock, r.akunId, r.tanggal);

  const id = newId("UtangPembayaran", s.pembayaran);
  const baris = newRow(
    "UtangPembayaran",
    {
      id,
      user_id: uid,
      utang_id: u.id,
      jenis: r.jenis,
      tanggal: r.tanggal,
      akun_id: r.akunId,
      nominal: pokok + bunga,
      pokok,
      bunga,
      transaksi_pokok_id: p.buat(kode.pokok, pokok, deskripsiBayar(u, "pokok", urutan)),
      transaksi_bunga_id: p.buat(kode.bunga, bunga, deskripsiBayar(u, "bunga", urutan)),
    },
    uid,
    clock,
  );
  const ids = idBaru("UtangPembayaranAlokasi", s.alokasi, r.alokasi.length);
  const alokasi = r.alokasi.map((a, i) =>
    newRow("UtangPembayaranAlokasi", { id: ids[i]!, user_id: uid, pembayaran_id: id, cicilan_id: a.cicilanId, pokok: a.pokok, bunga: a.bunga }, uid, clock),
  );
  const ubah = r.cicilanUbah ?? [];

  const peringatan = await simpanPembayaran(c, s, uid, p.baru, [], [
    ...ubah.map((x) => ({ jenis: "update", tabel: "UtangCicilan", baris: x }) as Operasi),
    { jenis: "insert", tabel: "UtangPembayaran", baris: [baris] },
    ...(alokasi.length ? [{ jenis: "insert", tabel: "UtangPembayaranAlokasi", baris: alokasi } as Operasi] : []),
  ]);
  const sesudah = susunBuku(
    {
      cicilan: s.cicilan.map((row) => ({ data: ubah.find((x) => x.id === row.data.id) ?? row.data })),
      pembayaran: [...s.pembayaran, { data: baris }],
      alokasi: [...s.alokasi, ...alokasi.map((data) => ({ data }))],
    },
    u.id,
  );
  return { ...detailUtang(u, sesudah, hari), peringatan };
}

/** Cicilan yang boleh dibayar sekarang + alokasi `nominal` (kosong = sisa tagihannya). Dipakai bayar dan pratinjau. */
function rencanaBayarCicilan(s: TabelBayar & { utang: Row<"Utang">[] }, uid: string, cicilanId: string, nominal?: number | null) {
  const cc = findOwned(s.cicilan, cicilanId, uid).data;
  const u = findOwned(s.utang, cc.utang_id, uid).data;
  const buku = susunBuku(s, u.id);
  const belum = buku.cicilan.filter((x) => x.status !== "lunas");
  if (!belum.some((x) => x.id === cc.id)) throw new AppError(409, "Cicilan ini sudah lunas.");
  const berjalan = belum[0]!;
  if (berjalan.id !== cc.id) throw new AppError(409, `Bayar cicilan ke-${berjalan.noUrut} dulu.`);
  const hasil = alokasiBayar(belum, nominal ?? berjalan.sisaTagihan);
  if ("error" in hasil) throw new AppError(422, hasil.error, { nominal: [hasil.error] });
  return { u, buku, alokasi: hasil.alokasi };
}

/** Bayar cicilan berjalan dengan nominal bebas: sebagian, pas, atau lebih (memotong pokok cicilan berikutnya). */
utang.post("/cicilan/:id/bayar", jsonBody(bayarCicilanBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const { u, buku, alokasi } = rencanaBayarCicilan(s, uid, c.req.param("id"), body.nominal);
  const tanggal = body.tanggal ?? hari;
  cekTanggal(u, buku, tanggal);
  return c.json(await catatPembayaran(c, s, uid, hari, u, buku, { jenis: "cicilan", tanggal, akunId: body.akunId, alokasi }), 201);
});

/** Hasil seandainya dibayar, tanpa menyimpan. Error sama dengan bayar. */
utang.post("/cicilan/:id/pratinjau-bayar", jsonBody(pratinjauBayarBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, ["Utang", "UtangCicilan", "UtangPembayaran", "UtangPembayaranAlokasi"]);
  const s = { utang: rowsOf(data, "Utang"), ...tabelBayar(data) };
  const { u, buku, alokasi } = rencanaBayarCicilan(s, user.data.id, c.req.param("id"), body.nominal);
  const hari = todayWib(c.var.clock);
  const semu = { id: "", user_id: user.data.id, utang_id: u.id, tanggal: hari } as P;
  const sesudah = susunBuku(
    {
      cicilan: s.cicilan,
      pembayaran: [...s.pembayaran, { data: semu }],
      alokasi: [...s.alokasi, ...alokasi.map((a) => ({ data: { pembayaran_id: "", cicilan_id: a.cicilanId, pokok: a.pokok, bunga: a.bunga } as A }))],
    },
    u.id,
  );
  return c.json({ alokasi: alokasiDto(buku, alokasi), cicilan: sesudah.cicilan.map(cicilanDto) });
});

/**
 * Batalkan pembayaran terakhir: pembayaran, alokasi, dan transaksinya dihapus; bunga tagihan yang diturunkan
 * (lunasi dipercepat) kembali ke jadwal.
 */
async function batalkan(c: Context<AppEnv>, s: Isi, uid: string, hari: string, u: U, pembayaranId: string) {
  const buku = susunBuku(s, u.id);
  const p = buku.pembayaran.at(-1);
  if (!p || p.id !== pembayaranId) throw new AppError(409, "Batalkan pembayaran mulai dari yang terakhir.");
  const alokasi = buku.alokasi.filter((a) => a.pembayaran_id === p.id);
  const kena = new Set(alokasi.map((a) => a.cicilan_id));
  const kembali = cicilanDari(s.cicilan, u.id)
    .filter((x) => kena.has(x.id) && x.bunga !== x.bunga_jadwal)
    .map((x) => updatedRow("UtangCicilan", x, { bunga: x.bunga_jadwal }, uid, c.var.clock));
  const hapus = s.transaksi.map((r) => r.data).filter((t) => t.id === p.transaksi_pokok_id || t.id === p.transaksi_bunga_id);

  await simpanPembayaran(c, s, uid, [], hapus, [
    ...kembali.map((x) => ({ jenis: "update", tabel: "UtangCicilan", baris: x }) as Operasi),
    ...alokasi.map((a) => ({ jenis: "delete", tabel: "UtangPembayaranAlokasi", id: a.id }) as Operasi),
    { jenis: "delete", tabel: "UtangPembayaran", id: p.id },
  ]);
  const sesudah = susunBuku(
    {
      cicilan: s.cicilan.map((row) => ({ data: kembali.find((x) => x.id === row.data.id) ?? row.data })),
      pembayaran: s.pembayaran.filter((r) => r.data.id !== p.id),
      alokasi: s.alokasi.filter((r) => r.data.pembayaran_id !== p.id),
    },
    u.id,
  );
  return { ...detailUtang(u, sesudah, hari), peringatan: [] };
}

utang.delete("/pembayaran/:id", async (c) => {
  const { uid, s, hari } = await mulaiBayar(c);
  const p = findOwned(s.pembayaran, c.req.param("id"), uid).data;
  const u = findOwned(s.utang, p.utang_id, uid).data;
  return c.json(await batalkan(c, s, uid, hari, u, p.id));
});

/** Alias untuk klien lama: batalkan pembayaran terakhir yang menyentuh cicilan ini (harus pembayaran terakhir utang). */
utang.delete("/cicilan/:id/bayar", async (c) => {
  const { uid, s, hari } = await mulaiBayar(c);
  const cc = findOwned(s.cicilan, c.req.param("id"), uid).data;
  const u = findOwned(s.utang, cc.utang_id, uid).data;
  const buku = susunBuku(s, u.id);
  const kena = new Set(buku.alokasi.filter((a) => a.cicilan_id === cc.id).map((a) => a.pembayaran_id));
  const p = buku.pembayaran.filter((x) => kena.has(x.id)).at(-1);
  if (!p) throw new AppError(409, "Cicilan ini belum dibayar.");
  return c.json(await batalkan(c, s, uid, hari, u, p.id));
});

const bebasSaja = (u: U) => {
  if ((u.tenor_bulan ?? 0) > 0) throw new AppError(409, "Utang bercicilan dibayar lewat cicilan.");
};

/** Bayar bebas untuk utang tanpa cicilan: nominal > 0 dan ≤ sisa, tanpa bunga. */
utang.post("/:id/bayar", jsonBody(bayarBebasBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  bebasSaja(u);
  const buku = susunBuku(s, u.id);
  const { sisa } = sisaUtang(u, buku);
  if (body.nominal > sisa) {
    const pesan = `Nominal melebihi sisa utang ${formatRupiah(sisa)}.`;
    throw new AppError(422, pesan, { nominal: [pesan] });
  }
  const tanggal = body.tanggal ?? hari;
  cekTanggal(u, buku, tanggal);
  const rencana: Rencana = { jenis: "bebas", tanggal, akunId: body.akunId, pokokBebas: body.nominal, alokasi: [] };
  return c.json(await catatPembayaran(c, s, uid, hari, u, buku, rencana), 201);
});

/**
 * Lunasi dipercepat: satu pembayaran yang mengalokasikan seluruh sisa pokok. Sisa bunga hanya untuk cicilan yang
 * jatuh tempo ≤ tanggal pelunasan; bunga tagihan cicilan mendatang diturunkan ke yang sudah dibayar (biasanya 0),
 * `bunga_jadwal` tetap. Utang tanpa cicilan: bayar seluruh sisa.
 */
utang.post("/:id/lunasi", jsonBody(bayarBody), async (c) => {
  const body = c.req.valid("json");
  const { uid, s, hari } = await mulaiBayar(c);
  const u = findOwned(s.utang, c.req.param("id"), uid).data;
  const buku = susunBuku(s, u.id);
  if (statusUtang(u, buku, hari) === "lunas") throw new AppError(409, "Utang sudah lunas.");
  const tanggal = body.tanggal ?? hari;
  cekTanggal(u, buku, tanggal);

  const rencana: Rencana = { jenis: "lunasi", tanggal, akunId: body.akunId, alokasi: [], cicilanUbah: [] };
  if ((u.tenor_bulan ?? 0) === 0) rencana.pokokBebas = sisaUtang(u, buku).sisa;
  for (const k of buku.cicilan) {
    if (k.status === "lunas") continue;
    const jatuh = !!k.jatuhTempo && k.jatuhTempo <= tanggal;
    rencana.alokasi.push({ cicilanId: k.id, pokok: k.pokok - k.terbayarPokok, bunga: jatuh ? k.bunga - k.terbayarBunga : 0 });
    if (!jatuh && k.bunga !== k.terbayarBunga) {
      const baris = findOwned(s.cicilan, k.id, uid).data;
      rencana.cicilanUbah!.push(updatedRow("UtangCicilan", baris, { bunga: k.terbayarBunga }, uid, c.var.clock));
    }
  }
  return c.json(await catatPembayaran(c, s, uid, hari, u, buku, rencana));
});
