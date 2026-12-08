import { Hono } from "hono";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import type { Clock } from "../common/clock.js";
import { nowWibIso, todayWib } from "../common/clock.js";
import { AppError, validationError, type FieldErrors } from "../common/errors.js";
import { jsonBody } from "../common/validation.js";
import { findOwned, newId, newRow, notFound, rowsOf, updatedRow, type Row } from "../repositories/rows.js";
import { pesanBelumDipilih, pilihanAkun } from "../services/akun-pengguna.js";
import { peringatanAnggaran } from "../services/anggaran.js";
import { ensureKategoriSistem, idKategoriSistem } from "../services/pengguna.js";
import { rencanaSetorTerdampak, simpanSetor } from "../services/tabungan.js";
import { peringatanSaldo, resolveTransaksi } from "../services/transaksi.js";
import {
  bagianNota,
  bagiKategoriTrip,
  bayarBody,
  cekNota,
  cekPeserta,
  notaBody,
  notaHitung,
  saldoTrip,
  saranTransfer,
  tripBody,
  type NotaBody,
} from "../services/trip.js";
import type { ID_PREFIX, NamaTabel } from "../db/schema.js";
import type { DataTabel, Operasi } from "../db/store.js";

/** Diekspor juga untuk scripts/pecah-talangan.ts. */
export const TABEL = [
  "Akun",
  "AkunPengguna",
  "Kategori",
  "KelompokKategori",
  "Periode",
  "SaldoAwal",
  "Transaksi",
  "Tabungan",
  "Anggaran",
  "Trip",
  "TripPeserta",
  "TripNota",
  "TripItem",
  "TripBayar",
] as const;

export function parseAll(data: DataTabel<(typeof TABEL)[number]>) {
  return {
    akun: rowsOf(data, "Akun"),
    akunPengguna: rowsOf(data, "AkunPengguna"),
    kategori: rowsOf(data, "Kategori"),
    kelompok: rowsOf(data, "KelompokKategori"),
    periode: rowsOf(data, "Periode"),
    saldoAwal: rowsOf(data, "SaldoAwal"),
    transaksi: rowsOf(data, "Transaksi"),
    tabungan: rowsOf(data, "Tabungan"),
    anggaran: rowsOf(data, "Anggaran"),
    trip: rowsOf(data, "Trip"),
    peserta: rowsOf(data, "TripPeserta"),
    nota: rowsOf(data, "TripNota"),
    item: rowsOf(data, "TripItem"),
    bayar: rowsOf(data, "TripBayar"),
  };
}

export type Isi = ReturnType<typeof parseAll>;
type Trip = Row<"Trip">["data"];
type Nota = Row<"TripNota">["data"];
type Bayar = Row<"TripBayar">["data"];
type T = Row<"Transaksi">["data"];
type Kolom = ReturnType<typeof resolveTransaksi>;

const urut = (a: { data: { urutan: number | null } }, b: { data: { urutan: number | null } }) => (a.data.urutan ?? 0) - (b.data.urutan ?? 0);
const pesertaOf = (s: Isi, id: string) => s.peserta.filter((r) => r.data.trip_id === id).sort(urut).map((r) => r.data);
const notaOf = (s: Isi, id: string) => s.nota.filter((r) => r.data.trip_id === id).sort(urut).map((r) => r.data);
const itemsOf = (s: Isi, notaId: string) => s.item.filter((r) => r.data.nota_id === notaId).sort(urut).map((r) => r.data);
const bayarOf = (s: Isi, id: string) => s.bayar.filter((r) => r.data.trip_id === id).map((r) => r.data);
const idsPeserta = (csv: string) => csv.split(",").filter(Boolean);

const deskripsiNota = (trip: string, nota: string) => `Trip ${trip} — ${nota}`;
const deskripsiBayar = (trip: string, masuk: boolean, nama: string) => `Trip ${trip} — ${masuk ? "dari" : "ke"} ${nama}`;

function ringkasBelum(s: Isi, t: Trip) {
  const saran = saranTransfer(saldoTrip(s, t));
  return { jumlah: saran.length, nominal: saran.reduce((a, x) => a + x.nominal, 0) };
}

function toDto(s: Isi, t: Trip) {
  const namaAkun = (id: string) => (id ? (s.akun.find((a) => a.data.id === id)?.data.nama ?? "(akun dihapus)") : "");
  const namaKategori = (id: string) => (id ? (s.kategori.find((k) => k.data.id === id)?.data.nama ?? "(kategori dihapus)") : "");
  const peserta = pesertaOf(s, t.id);
  const ids = peserta.map((p) => p.id);
  const nota = notaOf(s, t.id);
  const saldo = saldoTrip(s, t);
  const saran = saranTransfer(saldo);
  return {
    id: t.id,
    nama: t.nama,
    tanggal: t.tanggal ?? "",
    akunId: t.akun_id,
    akunNama: namaAkun(t.akun_id),
    kategoriId: t.kategori_id,
    kategoriNama: namaKategori(t.kategori_id),
    total: nota.reduce((a, n) => a + (n.total ?? 0), 0),
    // Bagian saya di semua nota = pengeluaran kategori trip; transaksi keluar saya selebihnya = talangan
    bagianSaya: saldo.find((v) => peserta.some((p) => p.saya && p.id === v.id))?.bagian ?? 0,
    peserta: peserta.map((p) => {
      const x = saldo.find((v) => v.id === p.id)!;
      return { id: p.id, nama: p.nama, saya: p.saya, dibayar: x.dibayar, bagian: x.bagian, dikirim: x.dikirim, diterima: x.diterima, sisa: x.sisa };
    }),
    nota: nota.map((n) => {
      const items = itemsOf(s, n.id);
      const { bagian } = bagianNota(notaHitung(s, n), ids);
      return {
        id: n.id,
        nama: n.nama,
        tanggal: n.tanggal ?? "",
        pembayarId: n.pembayar_id,
        akunId: n.akun_id || null,
        akunNama: namaAkun(n.akun_id) || null,
        kategoriId: n.kategori_id || null,
        kategoriNama: namaKategori(n.kategori_id) || null,
        subtotal: items.reduce((a, it) => a + (it.harga ?? 0), 0),
        pajak: n.pajak ?? 0,
        servis: n.servis ?? 0,
        diskon: n.diskon ?? 0,
        total: n.total ?? 0,
        transaksiId: n.transaksi_id || null,
        transaksiTalanganId: n.transaksi_talangan_id || null,
        items: items.map((it) => ({ id: it.id, nama: it.nama, qty: it.qty ?? 1, harga: it.harga ?? 0, peserta: idsPeserta(it.peserta) })),
        bagian: Object.fromEntries([...bagian].filter(([, v]) => v !== 0)),
      };
    }),
    bayar: bayarOf(s, t.id).map((b) => ({ id: b.id, dariId: b.dari_id, keId: b.ke_id, nominal: b.nominal ?? 0, tanggal: b.tanggal ?? "", transaksiId: b.transaksi_id || null, transaksiTalanganId: b.transaksi_talangan_id || null })),
    saran,
    belumLunas: { jumlah: saran.length, nominal: saran.reduce((a, x) => a + x.nominal, 0) },
  };
}

/** ID baru sebanyak `n`, unik terhadap baris yang ada dan satu sama lain. */
function idBaru(tabel: keyof typeof ID_PREFIX, existing: { data: { id: string } }[], n: number): string[] {
  const used = [...existing];
  return Array.from({ length: n }, () => {
    const id = newId(tabel, used);
    used.push({ data: { id } });
    return id;
  });
}

const audit = (uid: string, clock: Clock) => ({ created_by: uid, created_at: nowWibIso(clock), updated_by: "", updated_at: null });

/** Akun & kategori trip: aturan sama dengan transaksi (aktif & dipilih); yang lama boleh tetap. */
function cekAkunKategori(s: Isi, uid: string, akunId: string, kategoriId: string, lama?: Trip): FieldErrors {
  const errors: FieldErrors = {};
  const a = s.akun.find((r) => r.data.id === akunId)?.data;
  if (!a) errors.akunId = ["Akun tidak ditemukan."];
  else if (akunId !== lama?.akun_id && !a.aktif) errors.akunId = [`Akun ${a.nama} nonaktif dan tidak bisa dipakai.`];
  else if (akunId !== lama?.akun_id && !pilihanAkun(s.akunPengguna, uid).dipilih(akunId)) errors.akunId = [pesanBelumDipilih(a.nama)];
  const k = s.kategori.find((r) => r.data.id === kategoriId)?.data;
  if (!k) errors.kategoriId = ["Kategori tidak ditemukan."];
  else if (k.tipe !== "keluar" || k.kode_sistem) errors.kategoriId = [`Kategori ${k.nama} bukan kategori pengeluaran.`];
  else if (kategoriId !== lama?.kategori_id && !k.aktif) errors.kategoriId = [`Kategori ${k.nama} nonaktif dan tidak bisa dipakai.`];
  return errors;
}

/** Error field dari `resolveTransaksi` → digabung ke `errors` (field transaksi sama dengan field nota). */
function coba<R>(errors: FieldErrors, fn: () => R): R | undefined {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof AppError) || !e.errors) throw e;
    for (const [k, v] of Object.entries(e.errors)) (errors[k] ??= []).push(...v);
    return undefined;
  }
}

/** Kolom transaksi keluar nota yang dibayar pengguna sendiri. */
function kolomNota(s: Isi, uid: string, clock: Clock, trip: string, n: { nama: string; tanggal: string; akunId: string; kategoriId: string; total: number }, current?: T): Kolom {
  return resolveTransaksi(
    { tipe: "keluar", akunId: n.akunId, kategoriId: n.kategoriId, nominal: n.total, tanggal: n.tanggal, deskripsi: deskripsiNota(trip, n.nama) },
    s,
    uid,
    clock,
    current,
  );
}

/**
 * Kolom transaksi pelunasan yang melibatkan pengguna: diterima = masuk Patungan ke akun trip,
 * dikirim = keluar kategori trip dari akun trip. Pelunasan antar peserta lain → null.
 */
function kolomBayar(s: Isi, uid: string, clock: Clock, trip: Trip, b: { dari_id: string; ke_id: string; nominal: number; tanggal: string }, sayaId: string, patunganId: string, current?: T): Kolom | null {
  const masuk = b.ke_id === sayaId;
  if (!masuk && b.dari_id !== sayaId) return null;
  const lawan = s.peserta.find((p) => p.data.id === (masuk ? b.dari_id : b.ke_id))?.data.nama ?? "";
  try {
    return resolveTransaksi(
      {
        tipe: masuk ? "masuk" : "keluar",
        akunId: trip.akun_id,
        kategoriId: masuk ? current?.kategori_id || patunganId : trip.kategori_id,
        nominal: b.nominal,
        tanggal: b.tanggal,
        deskripsi: deskripsiBayar(trip.nama, masuk, lawan),
      },
      s,
      uid,
      clock,
      current,
    );
  } catch (e) {
    // Akun/kategori trip bermasalah → arahkan ke pengaturan trip, bukan field transaksi
    if (e instanceof AppError && e.errors) {
      const pesan = e.errors.akunId?.[0] ? `Akun trip: ${e.errors.akunId[0]}` : e.errors.kategoriId?.[0] ? `Kategori trip: ${e.errors.kategoriId[0]}` : Object.values(e.errors)[0][0];
      throw new AppError(422, pesan);
    }
    throw e;
  }
}

/** ID kategori sistem Patungan; dibuat dulu kalau data lama belum punya. */
async function kategoriPatungan(c: { var: AppEnv["Variables"] }, s: Isi, uid: string): Promise<{ id: string; s: Isi }> {
  let k = s.kategori.find((r) => r.data.kode_sistem === "PATUNGAN");
  if (k) return { id: k.data.id, s };
  const store = c.var.store();
  await ensureKategoriSistem(store, s.kategori, uid, c.var.clock);
  const kategori = rowsOf(await store.read(["Kategori"]), "Kategori");
  k = kategori.find((r) => r.data.kode_sistem === "PATUNGAN");
  if (!k) throw new AppError(500, "Kategori Patungan tidak tersedia.");
  return { id: k.data.id, s: { ...s, kategori } };
}

/** Pembantu batch: operasi tulis + salinan data sesudah perubahan (untuk hitung setor & respons). */
export function perubahan(s: Isi, uid: string, clock: Clock) {
  const ops: Operasi[] = [];
  const periode: string[] = [];
  const isi = { ...s };
  const a = audit(uid, clock);
  return {
    isi,
    periode,
    /** Operasi tulis yang terkumpul (dipakai skrip migrasi yang menyimpan sendiri). */
    ops,
    insert(tabel: NamaTabel, baris: Record<string, unknown>[], kunci: keyof Isi) {
      if (!baris.length) return;
      ops.push({ jenis: "insert", tabel, baris: baris.map((b) => newRow(tabel, b as never, uid, clock)) } as Operasi);
      (isi[kunci] as { data: unknown }[]) = [...(isi[kunci] as { data: unknown }[]), ...baris.map((b) => ({ data: { ...b, ...a } }))];
    },
    update(tabel: NamaTabel, lama: { id: string }, changes: Record<string, unknown>, kunci: keyof Isi) {
      ops.push({ jenis: "update", tabel, baris: updatedRow(tabel, lama as never, changes as never, uid, clock) } as Operasi);
      (isi[kunci] as { data: { id: string } }[]) = (isi[kunci] as { data: { id: string } }[]).map((r) => (r.data.id === lama.id ? { data: { ...r.data, ...changes } } : r));
    },
    hapus(tabel: NamaTabel, id: string, kunci: keyof Isi) {
      ops.push({ jenis: "delete", tabel, id });
      (isi[kunci] as { data: { id: string } }[]) = (isi[kunci] as { data: { id: string } }[]).filter((r) => r.data.id !== id);
    },
    async simpan(c: { var: AppEnv["Variables"] }) {
      const setor = rencanaSetorTerdampak(periode, isi.periode, isi.saldoAwal, isi.transaksi, isi.tabungan, uid, clock);
      await simpanSetor(c.var.store(), setor, ops);
    },
  };
}

/** Transaksi keluar nota: buat, ubah, atau hapus sesuai pembayar & isi nota. */
function tulisTransaksiNota(p: ReturnType<typeof perubahan>, uid: string, lama: T | undefined, kolom: Kolom | null): string {
  if (lama) p.periode.push(lama.periode_id);
  if (!kolom) {
    if (lama) p.hapus("Transaksi", lama.id, "transaksi");
    return "";
  }
  p.periode.push(kolom.periode_id);
  if (lama) {
    p.update("Transaksi", lama, kolom, "transaksi");
    return lama.id;
  }
  const [id] = idBaru("Transaksi", p.isi.transaksi, 1);
  p.insert("Transaksi", [{ id, user_id: uid, ...kolom, berulang_id: "", label: "" }], "transaksi");
  return id;
}

/** Peringatan saldo dari transaksi keluar nota/pelunasan (bagian trip atau talangan); anggaran hanya dari bagian trip. */
function peringatanUntuk(isi: Isi, row: { transaksi_id: string; transaksi_talangan_id: string } | undefined): string[] {
  const utama = isi.transaksi.find((r) => r.data.id === row?.transaksi_id)?.data;
  const salah = utama ?? isi.transaksi.find((r) => r.data.id === row?.transaksi_talangan_id)?.data;
  return [
    ...(salah ? peringatanSaldo(salah, isi.saldoAwal, isi.transaksi, isi.akun) : []),
    ...(utama ? peringatanAnggaran(utama, isi.anggaran, isi.kategori, isi.kelompok, isi.transaksi) : []),
  ];
}

/** Hapus transaksi bagian trip & talangan milik nota/pelunasan yang dihapus. */
function hapusTransaksiDari(p: ReturnType<typeof perubahan>, uid: string, row: { transaksi_id: string; transaksi_talangan_id: string }) {
  for (const id of [row.transaksi_id, row.transaksi_talangan_id]) tulisTransaksiNota(p, uid, p.isi.transaksi.find((r) => r.data.id === id)?.data, null);
}

/** ID kategori TALANGAN (dibuat dulu kalau data lama belum punya) + isi dengan master kategori terbaru. */
async function siapTalangan(c: { var: AppEnv["Variables"] }, s: Isi, uid: string): Promise<{ talanganId: string; s: Isi }> {
  const { id, kategori } = await idKategoriSistem(c.var.store(), s.kategori, uid, c.var.clock, "TALANGAN");
  return { talanganId: id, s: { ...s, kategori } };
}

/**
 * Susun ulang semua transaksi keluar saya di trip: nota yang saya bayar (urut nota) lalu pelunasan yang saya kirim.
 * Tiap transaksi dipecah jadi bagian kategori trip + talangan; Σ bagian kategori trip = min(bagian saya, Σ keluar)
 * (`bagiKategoriTrip`). Nominal 0 → transaksinya dihapus / tidak dibuat. Dipanggil setiap mutasi trip, sebelum simpan.
 */
export function susunTransaksiTrip(p: ReturnType<typeof perubahan>, uid: string, clock: Clock, tripId: string, talanganId: string) {
  const isi = p.isi;
  const t = isi.trip.find((r) => r.data.id === tripId)!.data;
  const sayaId = pesertaOf(isi, t.id).find((x) => x.saya)?.id ?? "";
  const trDari = (id: string) => (id ? isi.transaksi.find((r) => r.data.id === id)?.data : undefined);
  const err: FieldErrors = {};
  const sumber: { tabel: "TripNota" | "TripBayar"; kunci: "nota" | "bayar"; row: Nota | Bayar; kolom: Kolom }[] = [];

  for (const n of notaOf(isi, t.id)) {
    const utama = trDari(n.transaksi_id);
    const tal = trDari(n.transaksi_talangan_id);
    if (n.pembayar_id !== sayaId || !n.akun_id) {
      if (utama || tal || n.transaksi_id || n.transaksi_talangan_id) {
        hapusTransaksiDari(p, uid, n);
        p.update("TripNota", n, { transaksi_id: "", transaksi_talangan_id: "" }, "nota");
      }
      continue;
    }
    // Akun/kategori lama boleh tetap walau sudah nonaktif: transaksi yang ada jadi acuan
    const current = utama ?? (tal ? { ...tal, kategori_id: n.kategori_id } : undefined);
    const kolom = coba(err, () => kolomNota(isi, uid, clock, t.nama, { nama: n.nama, tanggal: n.tanggal ?? "", akunId: n.akun_id, kategoriId: n.kategori_id, total: n.total ?? 0 }, current));
    if (kolom) sumber.push({ tabel: "TripNota", kunci: "nota", row: n, kolom });
  }
  if (Object.keys(err).length) throw new AppError(422, Object.values(err)[0][0]);
  for (const b of bayarOf(isi, t.id)) {
    if (b.dari_id !== sayaId) continue;
    const utama = trDari(b.transaksi_id);
    const tal = trDari(b.transaksi_talangan_id);
    const current = utama ?? (tal ? { ...tal, kategori_id: t.kategori_id } : undefined);
    const kolom = kolomBayar(isi, uid, clock, t, { dari_id: b.dari_id, ke_id: b.ke_id, nominal: b.nominal ?? 0, tanggal: b.tanggal ?? "" }, sayaId, "", current);
    if (kolom) sumber.push({ tabel: "TripBayar", kunci: "bayar", row: b, kolom });
  }

  const bagianSaya = saldoTrip(isi, t).find((x) => x.id === sayaId)?.bagian ?? 0;
  const kategoriTrip = bagiKategoriTrip(sumber.map((x) => x.kolom.nominal ?? 0), bagianSaya);
  sumber.forEach(({ tabel, kunci, row, kolom }, i) => {
    const talangan = (kolom.nominal ?? 0) - kategoriTrip[i];
    const utamaId = tulisTransaksiNota(p, uid, trDari(row.transaksi_id), kategoriTrip[i] > 0 ? { ...kolom, nominal: kategoriTrip[i] } : null);
    const talanganTrId = tulisTransaksiNota(
      p,
      uid,
      trDari(row.transaksi_talangan_id),
      talangan > 0 ? { ...kolom, kategori_id: talanganId, nominal: talangan, deskripsi: `Talangan ${kolom.deskripsi}` } : null,
    );
    if (utamaId !== row.transaksi_id || talanganTrId !== row.transaksi_talangan_id) {
      const terbaru = (p.isi[kunci] as { data: Nota | Bayar }[]).find((r) => r.data.id === row.id)!.data;
      p.update(tabel, terbaru, { transaksi_id: utamaId, transaksi_talangan_id: talanganTrId }, kunci);
    }
  });
}

export const trip = new Hono<AppEnv>();

trip.use(requireAuth);

trip.get("/", async (c) => {
  const { user, data } = await loadSession(c, ["Trip", "TripPeserta", "TripNota", "TripItem", "TripBayar"]);
  const s = parseAll({ Akun: [], AkunPengguna: [], Kategori: [], KelompokKategori: [], Periode: [], SaldoAwal: [], Transaksi: [], Tabungan: [], Anggaran: [], ...data });
  const list = s.trip
    .map((r) => r.data)
    .filter((t) => t.user_id === user.data.id)
    .sort((a, b) => (b.tanggal ?? "").localeCompare(a.tanggal ?? "") || (b.created_at ?? "").localeCompare(a.created_at ?? ""))
    .map((t) => ({
      id: t.id,
      nama: t.nama,
      tanggal: t.tanggal ?? "",
      total: notaOf(s, t.id).reduce((a, n) => a + (n.total ?? 0), 0),
      jumlahPeserta: pesertaOf(s, t.id).length,
      jumlahNota: notaOf(s, t.id).length,
      belumLunas: ringkasBelum(s, t),
    }));
  return c.json(list);
});

trip.get("/:id", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const s = parseAll(data);
  return c.json(toDto(s, findOwned(s.trip, c.req.param("id"), user.data.id).data));
});

trip.post("/", jsonBody(tripBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  const s = parseAll(data);
  cekPeserta(body.peserta);
  const errors = cekAkunKategori(s, uid, body.akunId, body.kategoriId);
  if (Object.keys(errors).length) throw validationError(errors);

  const p = perubahan(s, uid, clock);
  const tripId = newId("Trip", s.trip);
  p.insert("Trip", [{ id: tripId, user_id: uid, nama: body.nama, tanggal: body.tanggal ?? todayWib(clock), akun_id: body.akunId, kategori_id: body.kategoriId }], "trip");
  const ids = idBaru("TripPeserta", s.peserta, body.peserta.length);
  p.insert("TripPeserta", body.peserta.map((x, i) => ({ id: ids[i], user_id: uid, trip_id: tripId, nama: x.nama, saya: x.saya, urutan: i + 1 })), "peserta");
  await p.simpan(c);
  return c.json(toDto(p.isi, p.isi.trip.find((r) => r.data.id === tripId)!.data), 201);
});

/**
 * Ubah nama, tanggal, akun, kategori & peserta. Peserta lama dicocokkan lewat `id`; peserta yang sudah dipakai
 * di nota/pelunasan tidak boleh dihapus, dan "Saya" tidak bisa pindah orang setelah ada nota/pelunasan.
 * Transaksi pelunasan ikut diperbarui (akun, kategori, deskripsi).
 */
trip.put("/:id", jsonBody(tripBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  let s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  cekPeserta(body.peserta);
  const errors = cekAkunKategori(s, uid, body.akunId, body.kategoriId, t);
  if (Object.keys(errors).length) throw validationError(errors);

  const lama = pesertaOf(s, t.id);
  const nota = notaOf(s, t.id);
  const bayar = bayarOf(s, t.id);
  const lamaIds = new Set(lama.map((x) => x.id));
  const baruIds = idBaru("TripPeserta", s.peserta, body.peserta.length);
  const pesertaId = body.peserta.map((x, i) => (x.id && lamaIds.has(x.id) ? x.id : baruIds[i]));

  const dipakai = new Set([
    ...nota.map((n) => n.pembayar_id),
    ...nota.flatMap((n) => itemsOf(s, n.id).flatMap((it) => idsPeserta(it.peserta))),
    ...bayar.flatMap((b) => [b.dari_id, b.ke_id]),
  ]);
  const tetap = new Set(pesertaId);
  const hilang = lama.find((x) => !tetap.has(x.id) && dipakai.has(x.id));
  if (hilang) throw new AppError(422, "Peserta yang sudah dipakai tidak bisa dihapus.", { peserta: [`${hilang.nama} sudah ada di nota atau pelunasan, tidak bisa dihapus.`] });
  const sayaLama = lama.find((x) => x.saya)?.id;
  const sayaBaru = pesertaId[body.peserta.findIndex((x) => x.saya)];
  if (sayaLama !== sayaBaru && (nota.length || bayar.length)) {
    throw new AppError(422, 'Peserta "Saya" tidak bisa diganti setelah ada nota.', { peserta: ['Peserta "Saya" tidak bisa diganti setelah ada nota.'] });
  }

  const ada = bayar.some((b) => b.ke_id === sayaBaru);
  let patunganId = "";
  if (ada) ({ id: patunganId, s } = await kategoriPatungan(c, s, uid));
  let talanganId: string;
  ({ talanganId, s } = await siapTalangan(c, s, uid));

  const p = perubahan(s, uid, clock);
  const tripBaru = { ...t, nama: body.nama, tanggal: body.tanggal ?? t.tanggal, akun_id: body.akunId, kategori_id: body.kategoriId };
  p.update("Trip", t, { nama: tripBaru.nama, tanggal: tripBaru.tanggal, akun_id: tripBaru.akun_id, kategori_id: tripBaru.kategori_id }, "trip");
  body.peserta.forEach((x, i) => {
    const ubah = { nama: x.nama, saya: x.saya, urutan: i + 1 };
    const l = lama.find((v) => v.id === pesertaId[i]);
    if (l) p.update("TripPeserta", l, ubah, "peserta");
    else p.insert("TripPeserta", [{ id: pesertaId[i], user_id: uid, trip_id: t.id, ...ubah }], "peserta");
  });
  for (const x of lama) if (!tetap.has(x.id)) p.hapus("TripPeserta", x.id, "peserta");

  // Deskripsi transaksi memuat nama trip & peserta; pelunasan memakai akun & kategori trip.
  // Transaksi keluar saya (nota + pelunasan dikirim) disusun ulang; pelunasan diterima diperbarui di sini.
  susunTransaksiTrip(p, uid, clock, t.id, talanganId);
  for (const b of bayar) {
    if (b.ke_id !== sayaBaru) continue;
    const tr = s.transaksi.find((r) => r.data.id === b.transaksi_id)?.data;
    if (!tr) continue;
    const kolom = kolomBayar(p.isi, uid, clock, tripBaru, { dari_id: b.dari_id, ke_id: b.ke_id, nominal: b.nominal ?? 0, tanggal: tr.tanggal ?? "" }, sayaBaru, patunganId, tr);
    if (kolom) {
      p.periode.push(tr.periode_id, kolom.periode_id);
      p.update("Transaksi", tr, kolom, "transaksi");
    }
  }
  await p.simpan(c);
  return c.json(toDto(p.isi, p.isi.trip.find((r) => r.data.id === t.id)!.data));
});

trip.delete("/:id", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const p = perubahan(s, uid, c.var.clock);
  const nota = notaOf(s, t.id);
  const bayar = bayarOf(s, t.id);
  for (const id of [...nota, ...bayar].flatMap((r) => [r.transaksi_id, r.transaksi_talangan_id]).filter(Boolean)) {
    const tr = s.transaksi.find((r) => r.data.id === id)?.data;
    if (!tr) continue;
    p.periode.push(tr.periode_id);
    p.hapus("Transaksi", tr.id, "transaksi");
  }
  for (const n of nota) {
    for (const it of itemsOf(s, n.id)) p.hapus("TripItem", it.id, "item");
    p.hapus("TripNota", n.id, "nota");
  }
  for (const b of bayar) p.hapus("TripBayar", b.id, "bayar");
  for (const x of pesertaOf(s, t.id)) p.hapus("TripPeserta", x.id, "peserta");
  p.hapus("Trip", t.id, "trip");
  await p.simpan(c);
  return c.body(null, 204);
});

/** Validasi nota + kolom transaksi keluar kalau pembayarnya pengguna sendiri. Semua error field digabung dalam satu 400. */
function siapkanNota(s: Isi, uid: string, clock: Clock, t: Trip, body: NotaBody, lama?: { nota: Nota; tr?: T }) {
  const peserta = pesertaOf(s, t.id);
  const ids = peserta.map((x) => x.id);
  const errors = cekNota(body, ids);
  const sayaId = peserta.find((x) => x.saya)?.id;
  const { total } = bagianNota(body, ids);
  const tanggal = body.tanggal ?? lama?.nota.tanggal ?? todayWib(clock);
  let kolom: Kolom | null = null;
  if (body.pembayarId === sayaId) {
    if (!body.akunId) (errors.akunId ??= []).push("Akun wajib dipilih.");
    if (!body.kategoriId) (errors.kategoriId ??= []).push("Kategori wajib dipilih.");
    if (body.akunId && body.kategoriId && !errors.items && !errors.diskon) {
      kolom = coba(errors, () => kolomNota(s, uid, clock, t.nama, { nama: body.nama, tanggal, akunId: body.akunId!, kategoriId: body.kategoriId!, total }, lama?.tr)) ?? null;
    }
  }
  if (Object.keys(errors).length) throw validationError(errors);
  const kolomNotaBaru = {
    tanggal,
    nama: body.nama,
    pembayar_id: body.pembayarId,
    akun_id: kolom ? body.akunId! : "",
    kategori_id: kolom ? body.kategoriId! : "",
    pajak: body.pajak,
    servis: body.servis,
    diskon: body.diskon,
    total,
  };
  return { kolom, kolomNotaBaru };
}

function tulisItem(p: ReturnType<typeof perubahan>, uid: string, notaId: string, body: NotaBody) {
  const ids = idBaru("TripItem", p.isi.item, body.items.length);
  p.insert(
    "TripItem",
    body.items.map((it, i) => ({ id: ids[i], user_id: uid, nota_id: notaId, nama: it.nama, qty: it.qty, harga: it.harga, peserta: it.peserta.join(","), urutan: i + 1 })),
    "item",
  );
}

trip.post("/:id/nota", jsonBody(notaBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const { kolomNotaBaru } = siapkanNota(s, uid, clock, t, body);
  const { talanganId, s: isi } = await siapTalangan(c, s, uid);

  // Transaksi keluar nota (bagian trip + talangan) disusun ulang bersama transaksi keluar trip lainnya
  const p = perubahan(isi, uid, clock);
  const notaId = newId("TripNota", s.nota);
  const urutan = Math.max(0, ...notaOf(s, t.id).map((n) => n.urutan ?? 0)) + 1;
  p.insert("TripNota", [{ id: notaId, user_id: uid, trip_id: t.id, ...kolomNotaBaru, transaksi_id: "", transaksi_talangan_id: "", urutan }], "nota");
  tulisItem(p, uid, notaId, body);
  susunTransaksiTrip(p, uid, clock, t.id, talanganId);
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: peringatanUntuk(p.isi, p.isi.nota.find((r) => r.data.id === notaId)?.data) }, 201);
});

/** Ganti isi nota. Item diganti semua; transaksi keluar dibuat/diubah/dihapus mengikuti pembayar. */
trip.put("/:id/nota/:nid", jsonBody(notaBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const n = findOwned(s.nota, c.req.param("nid"), uid).data;
  if (n.trip_id !== t.id) throw notFound();
  const tr = s.transaksi.find((r) => r.data.id === n.transaksi_id)?.data;

  const { kolomNotaBaru } = siapkanNota(s, uid, clock, t, body, { nota: n, tr });
  const { talanganId, s: isi } = await siapTalangan(c, s, uid);

  const p = perubahan(isi, uid, clock);
  p.update("TripNota", n, kolomNotaBaru, "nota");
  for (const it of itemsOf(s, n.id)) p.hapus("TripItem", it.id, "item");
  tulisItem(p, uid, n.id, body);
  susunTransaksiTrip(p, uid, clock, t.id, talanganId);
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: peringatanUntuk(p.isi, p.isi.nota.find((r) => r.data.id === n.id)?.data) });
});

trip.delete("/:id/nota/:nid", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const n = findOwned(s.nota, c.req.param("nid"), uid).data;
  if (n.trip_id !== t.id) throw notFound();
  const { talanganId, s: isi } = await siapTalangan(c, s, uid);
  const p = perubahan(isi, uid, c.var.clock);
  hapusTransaksiDari(p, uid, n);
  for (const it of itemsOf(s, n.id)) p.hapus("TripItem", it.id, "item");
  p.hapus("TripNota", n.id, "nota");
  // Bagian saya berubah → pecahan transaksi keluar lain ikut disusun ulang
  susunTransaksiTrip(p, uid, c.var.clock, t.id, talanganId);
  await p.simpan(c);
  return c.json(toDto(p.isi, t));
});

/**
 * Catat pelunasan dari → ke. Nominal tidak boleh melebihi sisa utang pengirim maupun sisa piutang penerima
 * (sekaligus menolak ketukan ganda). Melibatkan pengguna → transaksi masuk/keluar.
 */
trip.post("/:id/bayar", jsonBody(bayarBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const clock = c.var.clock;
  let s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const peserta = pesertaOf(s, t.id);
  const nama = (id: string) => peserta.find((x) => x.id === id)?.nama;
  const errors: FieldErrors = {};
  if (!nama(body.dariId)) errors.dariId = ["Pengirim tidak ditemukan."];
  if (!nama(body.keId)) errors.keId = ["Penerima tidak ditemukan."];
  else if (body.keId === body.dariId) errors.keId = ["Penerima harus berbeda dengan pengirim."];
  if (Object.keys(errors).length) throw validationError(errors);

  const saldo = saldoTrip(s, t);
  const utang = -(saldo.find((x) => x.id === body.dariId)?.sisa ?? 0);
  const piutang = saldo.find((x) => x.id === body.keId)?.sisa ?? 0;
  if (body.nominal > utang || body.nominal > piutang) {
    throw new AppError(422, "Nominal melebihi sisa yang perlu dilunasi.", { nominal: [`${nama(body.dariId)} → ${nama(body.keId)} paling banyak ${Math.max(0, Math.min(utang, piutang))}.`] });
  }

  const sayaId = peserta.find((x) => x.saya)?.id ?? "";
  let patunganId = "";
  if (body.keId === sayaId) ({ id: patunganId, s } = await kategoriPatungan(c, s, uid));
  const b = { dari_id: body.dariId, ke_id: body.keId, nominal: body.nominal, tanggal: body.tanggal ?? todayWib(clock) };
  // Diterima saya → masuk Patungan di sini; dikirim saya → transaksi keluar disusun bersama nota (bagian trip + talangan)
  const kolom = body.keId === sayaId ? kolomBayar(s, uid, clock, t, b, sayaId, patunganId) : null;
  let talanganId: string;
  ({ talanganId, s } = await siapTalangan(c, s, uid));

  const p = perubahan(s, uid, clock);
  const trId = tulisTransaksiNota(p, uid, undefined, kolom);
  const bayarId = newId("TripBayar", s.bayar);
  p.insert("TripBayar", [{ id: bayarId, user_id: uid, trip_id: t.id, ...b, transaksi_id: trId, transaksi_talangan_id: "" }], "bayar");
  susunTransaksiTrip(p, uid, clock, t.id, talanganId);
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: body.dariId === sayaId ? peringatanUntuk(p.isi, p.isi.bayar.find((r) => r.data.id === bayarId)?.data) : [] }, 201);
});

/** Batalkan pelunasan; transaksinya ikut terhapus. */
trip.delete("/:id/bayar/:bid", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const b: Bayar = findOwned(s.bayar, c.req.param("bid"), uid).data;
  if (b.trip_id !== t.id) throw notFound();
  const { talanganId, s: isi } = await siapTalangan(c, s, uid);
  const p = perubahan(isi, uid, c.var.clock);
  hapusTransaksiDari(p, uid, b);
  p.hapus("TripBayar", b.id, "bayar");
  susunTransaksiTrip(p, uid, c.var.clock, t.id, talanganId);
  await p.simpan(c);
  return c.json(toDto(p.isi, t));
});
