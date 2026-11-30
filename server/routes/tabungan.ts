import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import { todayWib } from "../common/clock.js";
import { AppError, validationError } from "../common/errors.js";
import { formatRupiah } from "../common/format.js";
import { jsonBody } from "../common/validation.js";
import { findOwned, newId, newRow, rowsOf, updatedRow, type Row } from "../repositories/rows.js";
import { pesanBelumDipilih, pilihanAkun } from "../services/akun-pengguna.js";
import { addDays } from "../services/periode.js";
import { ensureKategoriSistem } from "../services/pengguna.js";
import { periodeAktif, saldoPerAkun } from "../services/saldo.js";
import { akunBerstatusTarget, belumDialokasikan, pilihTarget, terkumpulPerTarget } from "../services/target-tabungan.js";
import { transaksiMapper } from "../services/transaksi.js";

const tanggalSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Format tanggal harus yyyy-MM-dd." });

type Tabungan = Row<"Tabungan">["data"];

export interface TabunganDto {
  id: string;
  tanggal: string;
  jenis: string;
  periodeId: string;
  periodeNama: string;
  akunId: string;
  akunNama: string;
  nominal: number;
  keterangan: string;
  transaksiId: string | null;
  targetId: string | null;
  targetNama: string;
  /** `setor` = sisa saat tutup periode, `simpan` = setor langsung, `tarik`. */
  /** Hanya tarik / setor langsung di periode aktif yang boleh dihapus. */
  bisaHapus: boolean;
}

/** Saldo tabungan per akun: Σ setor + Σ simpan − Σ tarik (spec §7.6). */
function perAkun(rows: Tabungan[]) {
  const map = new Map<string, { setor: number; tarik: number }>();
  for (const t of rows) {
    const a = map.get(t.akun_id) ?? { setor: 0, tarik: 0 };
    if (t.jenis === "setor" || t.jenis === "simpan") a.setor += t.nominal ?? 0;
    else if (t.jenis === "tarik") a.tarik += t.nominal ?? 0;
    map.set(t.akun_id, a);
  }
  return map;
}

export const tabungan = new Hono<AppEnv>();

tabungan.use(requireAuth);

tabungan.get("/", async (c) => {
  const { user, data } = await loadSession(c, ["Akun", "Periode", "Tabungan", "TargetTabungan"]);
  const uid = user.data.id;
  const akun = rowsOf(data, "Akun");
  const periode = rowsOf(data, "Periode");
  const aktifId = periodeAktif(periode, uid)?.data.id;
  const milik = rowsOf(data, "Tabungan")
    .map((r) => r.data)
    .filter((t) => t.user_id === uid);
  const namaAkun = new Map(akun.map((a) => [a.data.id, a.data.nama]));
  const namaPeriode = new Map(periode.map((p) => [p.data.id, p.data.nama]));
  const urutan = new Map(akun.map((a) => [a.data.id, a.data.urutan ?? 0]));
  const namaTarget = new Map(rowsOf(data, "TargetTabungan").filter((r) => r.data.user_id === uid).map((t) => [t.data.id, t.data.nama]));

  const per = [...perAkun(milik)]
    .map(([akunId, s]) => ({ akunId, nama: namaAkun.get(akunId) ?? "(akun dihapus)", setor: s.setor, tarik: s.tarik, saldo: s.setor - s.tarik, belumDialokasikan: belumDialokasikan(milik, akunId) }))
    .sort((a, b) => (urutan.get(a.akunId) ?? 0) - (urutan.get(b.akunId) ?? 0));

  const riwayat: TabunganDto[] = milik
    // Sisa yang seluruhnya diteruskan ke periode berikutnya tidak menambah tabungan
    .filter((t) => !(t.jenis === "setor" && (t.nominal ?? 0) === 0))
    .sort((a, b) => (b.tanggal ?? "").localeCompare(a.tanggal ?? "") || (b.created_at ?? "").localeCompare(a.created_at ?? ""))
    .map((t) => ({
      id: t.id,
      tanggal: t.tanggal ?? "",
      jenis: t.jenis,
      periodeId: t.periode_id,
      periodeNama: namaPeriode.get(t.periode_id) ?? "",
      akunId: t.akun_id,
      akunNama: namaAkun.get(t.akun_id) ?? "(akun dihapus)",
      nominal: t.nominal ?? 0,
      keterangan: t.keterangan,
      transaksiId: t.transaksi_id || null,
      targetId: t.target_id || null,
      targetNama: (t.target_id && namaTarget.get(t.target_id)) || "",
      bisaHapus: (t.jenis === "tarik" || t.jenis === "simpan") && t.periode_id === aktifId,
    }));

  return c.json({ total: per.reduce((n, a) => n + a.saldo, 0), perAkun: per, riwayat });
});

const gerakSchema = z.object({
  tanggal: tanggalSchema.optional(),
  akunId: z.string({ error: "Akun wajib dipilih." }).trim().min(1, { error: "Akun wajib dipilih." }),
  nominal: z
    .number({ error: "Nominal harus berupa angka." })
    .int({ error: "Nominal harus bilangan bulat." })
    .gt(0, { error: "Nominal harus lebih dari 0." })
    .max(1_000_000_000_000, { error: "Nominal terlalu besar." }),
  keterangan: z.string().trim().max(200, { error: "Keterangan maksimal 200 karakter." }).optional(),
  targetId: z.string().trim().optional(),
});

/**
 * Tarik tabungan (spec §7.6): baris Tabungan `tarik` + Transaksi `masuk` kategori TARIK_TABUNGAN di periode aktif,
 * supaya uangnya menambah modal periode berjalan. Tabungan ditulis dulu: kalau transaksi gagal dibuat,
 * baris tarik masih bisa dihapus lewat `DELETE /tabungan/{id}`.
 */
tabungan.post(
  "/tarik",
  jsonBody(gerakSchema),
  async (c) => {
    const body = c.req.valid("json");
    const { user, data } = await loadSession(c, ["Akun", "AkunPengguna", "Kategori", "Periode", "Transaksi", "Tabungan", "TargetTabungan"]);
    const uid = user.data.id;
    const clock = c.var.clock;
    const today = todayWib(clock);
    const tanggal = body.tanggal ?? today;

    const aktif = periodeAktif(rowsOf(data, "Periode"), uid);
    if (!aktif) throw new AppError(422, "Belum ada periode aktif. Mulai periode baru dulu.");
    if (tanggal < (aktif.data.tanggal_mulai ?? "")) {
      throw validationError({ tanggal: [`Tanggal harus di periode aktif (mulai ${aktif.data.tanggal_mulai}).`] });
    }
    if (tanggal > addDays(today, 31)) throw validationError({ tanggal: ["Tanggal paling lambat 31 hari dari hari ini."] });

    const akun = rowsOf(data, "Akun");
    const a = akun.find((r) => r.data.id === body.akunId)?.data;
    if (!a) throw validationError({ akunId: ["Akun tidak ditemukan."] });
    if (!a.aktif) throw validationError({ akunId: [`Akun ${a.nama} nonaktif dan tidak bisa dipakai.`] });
    // Hasil tarik masuk ke saldo akun, jadi akunnya harus dipakai pengguna
    if (!pilihanAkun(rowsOf(data, "AkunPengguna"), uid).dipilih(a.id)) throw validationError({ akunId: [pesanBelumDipilih(a.nama)] });

    const kategori = rowsOf(data, "Kategori");
    const kat = kategori.find((k) => k.data.kode_sistem === "TARIK_TABUNGAN")?.data;
    if (!kat) throw new AppError(422, "Kategori sistem Tarik Tabungan belum ada. Hubungi admin.");

    const targetsMilik = rowsOf(data, "TargetTabungan").map((r) => r.data).filter((t) => t.user_id === uid);
    const target = pilihTarget(targetsMilik, a.id, body.targetId);

    const tabunganRows = rowsOf(data, "Tabungan");
    const gerak = tabunganRows.map((r) => r.data).filter((t) => t.user_id === uid);
    const s = perAkun(gerak).get(a.id);
    const saldo = s ? s.setor - s.tarik : 0;
    if (body.nominal > saldo) throw new AppError(422, `Tabungan di ${a.nama} hanya ${formatRupiah(saldo)}.`);
    if (target) {
      const terkumpul = terkumpulPerTarget(gerak).get(target.id) ?? 0;
      if (body.nominal > terkumpul) throw new AppError(422, `Target ${target.nama} hanya terkumpul ${formatRupiah(Math.max(0, terkumpul))}.`);
    } else if (akunBerstatusTarget(targetsMilik, gerak, a.id)) {
      const belum = belumDialokasikan(gerak, a.id);
      if (body.nominal > belum) throw new AppError(422, `Tabungan yang belum dialokasikan di ${a.nama} hanya ${formatRupiah(Math.max(0, belum))}.`);
    }

    const keterangan = body.keterangan || "Tarik tabungan";
    const transaksiId = newId("Transaksi", rowsOf(data, "Transaksi"));
    const tarik = {
      id: newId("Tabungan", tabunganRows),
      user_id: uid,
      tanggal,
      jenis: "tarik",
      periode_id: aktif.data.id,
      akun_id: a.id,
      nominal: body.nominal,
      keterangan,
      transaksi_id: transaksiId,
      diteruskan: null,
      target_id: target?.id ?? "",
    };
    const transaksi = {
      id: transaksiId,
      user_id: uid,
      periode_id: aktif.data.id,
      tanggal,
      tipe: "masuk",
      akun_id: a.id,
      akun_tujuan_id: "",
      kategori_id: kat.id,
      nominal: body.nominal,
      biaya_admin: 0,
      deskripsi: keterangan,
      berulang_id: "",
      label: "",
    };
    await c.var.store().batch([
      { jenis: "insert", tabel: "Tabungan", baris: [newRow("Tabungan", tarik, uid, clock)] },
      { jenis: "insert", tabel: "Transaksi", baris: [newRow("Transaksi", transaksi, uid, clock)] },
    ]);

    const dto = transaksiMapper(akun, kategori)({ ...transaksi, created_by: uid, created_at: null, updated_by: "", updated_at: null });
    return c.json({ id: tarik.id, saldoTabunganAkun: saldo - body.nominal, transaksi: dto }, 201);
  },
);

/**
 * Setor langsung ke tabungan tanpa menunggu tutup periode: baris Tabungan `simpan` + Transaksi `keluar`
 * kategori SETOR_TABUNGAN di periode aktif. Saldo akun berkurang sehingga sisa saat tutup periode juga berkurang
 * (tidak terhitung dua kali). Bukan pengeluaran: tidak masuk total pengeluaran, ringkasan per kategori, atau anggaran.
 */
tabungan.post("/setor", jsonBody(gerakSchema), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, ["Akun", "AkunPengguna", "Kategori", "Periode", "SaldoAwal", "Transaksi", "Tabungan", "TargetTabungan"]);
  const uid = user.data.id;
  const clock = c.var.clock;
  const today = todayWib(clock);
  const tanggal = body.tanggal ?? today;

  const aktif = periodeAktif(rowsOf(data, "Periode"), uid);
  if (!aktif) throw new AppError(422, "Belum ada periode aktif. Mulai periode baru dulu.");
  if (tanggal < (aktif.data.tanggal_mulai ?? "")) {
    throw validationError({ tanggal: [`Tanggal harus di periode aktif (mulai ${aktif.data.tanggal_mulai}).`] });
  }
  if (tanggal > addDays(today, 31)) throw validationError({ tanggal: ["Tanggal paling lambat 31 hari dari hari ini."] });

  const akun = rowsOf(data, "Akun");
  const a = akun.find((r) => r.data.id === body.akunId)?.data;
  if (!a) throw validationError({ akunId: ["Akun tidak ditemukan."] });
  if (!a.aktif) throw validationError({ akunId: [`Akun ${a.nama} nonaktif dan tidak bisa dipakai.`] });
  if (!pilihanAkun(rowsOf(data, "AkunPengguna"), uid).dipilih(a.id)) throw validationError({ akunId: [pesanBelumDipilih(a.nama)] });

  const target = pilihTarget(rowsOf(data, "TargetTabungan").map((r) => r.data).filter((t) => t.user_id === uid), a.id, body.targetId);

  const transaksiRows = rowsOf(data, "Transaksi");
  const saldoAkun = saldoPerAkun(aktif.data.id, rowsOf(data, "SaldoAwal"), transaksiRows).get(a.id) ?? 0;
  if (body.nominal > saldoAkun) throw new AppError(422, `Saldo ${a.nama} hanya ${formatRupiah(Math.max(0, saldoAkun))}.`);

  const store = c.var.store();
  let kategori = rowsOf(data, "Kategori");
  let kat = kategori.find((k) => k.data.kode_sistem === "SETOR_TABUNGAN")?.data;
  if (!kat) {
    // Data lama: kategori sistem baru belum ada
    await ensureKategoriSistem(store, data.Kategori, uid, clock);
    kategori = rowsOf(await store.read(["Kategori"]), "Kategori");
    kat = kategori.find((k) => k.data.kode_sistem === "SETOR_TABUNGAN")?.data;
    if (!kat) throw new AppError(500, "Kategori Setor Tabungan tidak tersedia.");
  }

  const tabunganRows = rowsOf(data, "Tabungan");
  const s = perAkun(tabunganRows.map((r) => r.data).filter((t) => t.user_id === uid)).get(a.id);
  const saldoTabungan = s ? s.setor - s.tarik : 0;

  const keterangan = body.keterangan || "Setor tabungan";
  const transaksiId = newId("Transaksi", transaksiRows);
  const simpan = {
    id: newId("Tabungan", tabunganRows),
    user_id: uid,
    tanggal,
    jenis: "simpan",
    periode_id: aktif.data.id,
    akun_id: a.id,
    nominal: body.nominal,
    keterangan,
    transaksi_id: transaksiId,
    diteruskan: null,
    target_id: target?.id ?? "",
  };
  const transaksi = {
    id: transaksiId,
    user_id: uid,
    periode_id: aktif.data.id,
    tanggal,
    tipe: "keluar",
    akun_id: a.id,
    akun_tujuan_id: "",
    kategori_id: kat.id,
    nominal: body.nominal,
    biaya_admin: 0,
    deskripsi: keterangan,
    berulang_id: "",
    label: "",
  };
  await store.batch([
    { jenis: "insert", tabel: "Tabungan", baris: [newRow("Tabungan", simpan, uid, clock)] },
    { jenis: "insert", tabel: "Transaksi", baris: [newRow("Transaksi", transaksi, uid, clock)] },
  ]);

  const dto = transaksiMapper(akun, kategori)({ ...transaksi, created_by: uid, created_at: null, updated_by: "", updated_at: null });
  return c.json({ id: simpan.id, saldoTabunganAkun: saldoTabungan + body.nominal, transaksi: dto }, 201);
});

/** Pindahkan satu baris tabungan ke target lain, atau lepas (`targetId: null`). */
tabungan.put("/:id/target", jsonBody(z.object({ targetId: z.string().trim().min(1).nullable() })), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, ["Akun", "Tabungan", "TargetTabungan"]);
  const uid = user.data.id;
  const baris = findOwned(rowsOf(data, "Tabungan"), c.req.param("id"), uid);
  const targetsMilik = rowsOf(data, "TargetTabungan").map((r) => r.data).filter((t) => t.user_id === uid);
  const target = pilihTarget(targetsMilik, baris.data.akun_id, body.targetId);

  const sesudah = rowsOf(data, "Tabungan")
    .map((r) => r.data)
    .filter((t) => t.user_id === uid)
    .map((t) => (t.id === baris.data.id ? { ...t, target_id: target?.id ?? "" } : t));
  const terkumpul = terkumpulPerTarget(sesudah);
  for (const id of new Set([baris.data.target_id, target?.id].filter(Boolean))) {
    if ((terkumpul.get(id!) ?? 0) < 0) {
      throw new AppError(422, `Pemindahan ini membuat target ${targetsMilik.find((t) => t.id === id)?.nama ?? ""} bernilai negatif.`);
    }
  }
  if (akunBerstatusTarget(targetsMilik, sesudah, baris.data.akun_id) && belumDialokasikan(sesudah, baris.data.akun_id) < 0) {
    throw new AppError(422, "Pemindahan ini membuat tabungan yang belum dialokasikan bernilai negatif.");
  }

  await c.var.store().batch([
    { jenis: "update", tabel: "Tabungan", baris: updatedRow("Tabungan", baris.data, { target_id: target?.id ?? "" }, uid, c.var.clock) },
  ]);
  return c.json({ id: baris.data.id, targetId: target?.id ?? null, targetNama: target?.nama ?? "" });
});

/** Hapus tarik / setor langsung di periode aktif beserta transaksinya (satu transaksi database). */
tabungan.delete("/:id", async (c) => {
  const { user, data } = await loadSession(c, ["Periode", "Transaksi", "Tabungan"]);
  const uid = user.data.id;
  const target = findOwned(rowsOf(data, "Tabungan"), c.req.param("id"), uid);
  const aktifId = periodeAktif(rowsOf(data, "Periode"), uid)?.data.id;
  if ((target.data.jenis !== "tarik" && target.data.jenis !== "simpan") || target.data.periode_id !== aktifId) {
    throw new AppError(409, "Hanya tarik atau setor langsung di periode aktif yang bisa dihapus.");
  }

  const trx = rowsOf(data, "Transaksi").find((r) => r.data.id === target.data.transaksi_id && r.data.user_id === uid);
  await c.var.store().deleteRows([...(trx ? [{ tabel: "Transaksi" as const, id: trx.data.id }] : []), { tabel: "Tabungan", id: target.data.id }]);
  return c.body(null, 204);
});
