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
import { ensureKategoriSistem } from "../services/pengguna.js";
import { rencanaSetorTerdampak, simpanSetor } from "../services/tabungan.js";
import { peringatanSaldo, resolveTransaksi } from "../services/transaksi.js";
import {
  bagianNota,
  bayarBody,
  cekNota,
  cekPeserta,
  hitungSaldo,
  notaBody,
  saranTransfer,
  tripBody,
  type NotaBody,
  type NotaHitung,
} from "../services/trip.js";
import type { ID_PREFIX, NamaTabel } from "../db/schema.js";
import type { DataTabel, Operasi } from "../db/store.js";

const TABEL = [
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

function parseAll(data: DataTabel<(typeof TABEL)[number]>) {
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

type Isi = ReturnType<typeof parseAll>;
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

function notaHitung(s: Isi, n: Nota): NotaHitung {
  return {
    pembayarId: n.pembayar_id,
    pajak: n.pajak ?? 0,
    servis: n.servis ?? 0,
    diskon: n.diskon ?? 0,
    items: itemsOf(s, n.id).map((it) => ({ harga: it.harga ?? 0, peserta: idsPeserta(it.peserta) })),
  };
}

function saldoTrip(s: Isi, t: Trip) {
  const ids = pesertaOf(s, t.id).map((p) => p.id);
  const bayar = bayarOf(s, t.id).map((b) => ({ dariId: b.dari_id, keId: b.ke_id, nominal: b.nominal ?? 0 }));
  return hitungSaldo(ids, notaOf(s, t.id).map((n) => notaHitung(s, n)), bayar);
}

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
        items: items.map((it) => ({ id: it.id, nama: it.nama, qty: it.qty ?? 1, harga: it.harga ?? 0, peserta: idsPeserta(it.peserta) })),
        bagian: Object.fromEntries([...bagian].filter(([, v]) => v !== 0)),
      };
    }),
    bayar: bayarOf(s, t.id).map((b) => ({ id: b.id, dariId: b.dari_id, keId: b.ke_id, nominal: b.nominal ?? 0, tanggal: b.tanggal ?? "", transaksiId: b.transaksi_id || null })),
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
function perubahan(s: Isi, uid: string, clock: Clock) {
  const ops: Operasi[] = [];
  const periode: string[] = [];
  const isi = { ...s };
  const a = audit(uid, clock);
  return {
    isi,
    periode,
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

function peringatanUntuk(isi: Isi, trId: string): string[] {
  const t = isi.transaksi.find((r) => r.data.id === trId)?.data;
  if (!t) return [];
  return [...peringatanSaldo(t, isi.saldoAwal, isi.transaksi, isi.akun), ...peringatanAnggaran(t, isi.anggaran, isi.kategori, isi.kelompok, isi.transaksi)];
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

  // Deskripsi transaksi memuat nama trip & peserta; pelunasan memakai akun & kategori trip
  const err: FieldErrors = {};
  for (const n of nota) {
    const tr = s.transaksi.find((r) => r.data.id === n.transaksi_id)?.data;
    if (!tr) continue;
    const kolom = coba(err, () => kolomNota(p.isi, uid, clock, tripBaru.nama, { nama: n.nama, tanggal: tr.tanggal ?? "", akunId: tr.akun_id, kategoriId: tr.kategori_id, total: tr.nominal ?? 0 }, tr));
    if (kolom) p.update("Transaksi", tr, kolom, "transaksi");
  }
  if (Object.keys(err).length) throw new AppError(422, Object.values(err)[0][0]);
  for (const b of bayar) {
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
  for (const id of [...nota.map((n) => n.transaksi_id), ...bayar.map((b) => b.transaksi_id)]) {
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
  const { kolom, kolomNotaBaru } = siapkanNota(s, uid, clock, t, body);

  const p = perubahan(s, uid, clock);
  const trId = tulisTransaksiNota(p, uid, undefined, kolom);
  const notaId = newId("TripNota", s.nota);
  const urutan = Math.max(0, ...notaOf(s, t.id).map((n) => n.urutan ?? 0)) + 1;
  p.insert("TripNota", [{ id: notaId, user_id: uid, trip_id: t.id, ...kolomNotaBaru, transaksi_id: trId, urutan }], "nota");
  tulisItem(p, uid, notaId, body);
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: peringatanUntuk(p.isi, trId) }, 201);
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
  const { kolom, kolomNotaBaru } = siapkanNota(s, uid, clock, t, body, { nota: n, tr });

  const p = perubahan(s, uid, clock);
  const trId = tulisTransaksiNota(p, uid, tr, kolom);
  p.update("TripNota", n, { ...kolomNotaBaru, transaksi_id: trId }, "nota");
  for (const it of itemsOf(s, n.id)) p.hapus("TripItem", it.id, "item");
  tulisItem(p, uid, n.id, body);
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: peringatanUntuk(p.isi, trId) });
});

trip.delete("/:id/nota/:nid", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const n = findOwned(s.nota, c.req.param("nid"), uid).data;
  if (n.trip_id !== t.id) throw notFound();
  const p = perubahan(s, uid, c.var.clock);
  tulisTransaksiNota(p, uid, s.transaksi.find((r) => r.data.id === n.transaksi_id)?.data, null);
  for (const it of itemsOf(s, n.id)) p.hapus("TripItem", it.id, "item");
  p.hapus("TripNota", n.id, "nota");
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
  const kolom = kolomBayar(s, uid, clock, t, b, sayaId, patunganId);

  const p = perubahan(s, uid, clock);
  const trId = tulisTransaksiNota(p, uid, undefined, kolom);
  p.insert("TripBayar", [{ id: newId("TripBayar", s.bayar), user_id: uid, trip_id: t.id, ...b, transaksi_id: trId }], "bayar");
  await p.simpan(c);
  return c.json({ ...toDto(p.isi, t), peringatan: kolom?.tipe === "keluar" ? peringatanUntuk(p.isi, trId) : [] }, 201);
});

/** Batalkan pelunasan; transaksinya ikut terhapus. */
trip.delete("/:id/bayar/:bid", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = parseAll(data);
  const t = findOwned(s.trip, c.req.param("id"), uid).data;
  const b: Bayar = findOwned(s.bayar, c.req.param("bid"), uid).data;
  if (b.trip_id !== t.id) throw notFound();
  const p = perubahan(s, uid, c.var.clock);
  tulisTransaksiNota(p, uid, s.transaksi.find((r) => r.data.id === b.transaksi_id)?.data, null);
  p.hapus("TripBayar", b.id, "bayar");
  await p.simpan(c);
  return c.json(toDto(p.isi, t));
});
