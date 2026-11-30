import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import { todayWib } from "../common/clock.js";
import { AppError, validationError } from "../common/errors.js";
import { jsonBody } from "../common/validation.js";
import type { DataTabel } from "../db/store.js";
import { findOwned, newId, newRow, rowsOf, updatedRow } from "../repositories/rows.js";
import { pesanBelumDipilih, pilihanAkun } from "../services/akun-pengguna.js";
import { targetDto, terkumpulPerTarget } from "../services/target-tabungan.js";

const TABEL = ["Akun", "AkunPengguna", "Tabungan", "TargetTabungan"] as const;

const tanggalSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Format tanggal harus yyyy-MM-dd." })
  .refine(
    (x) => {
      const d = new Date(`${x}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
    },
    { error: "Tanggal tidak valid." },
  );

const dasar = {
  nama: z.string({ error: "Nama wajib diisi." }).trim().min(1, { error: "Nama wajib diisi." }).max(100, { error: "Nama maksimal 100 karakter." }),
  nominalTarget: z
    .number({ error: "Nominal target harus berupa angka." })
    .int({ error: "Nominal target harus bilangan bulat." })
    .gt(0, { error: "Nominal target harus lebih dari 0." })
    .max(1_000_000_000_000, { error: "Nominal target terlalu besar." }),
  tenggat: tanggalSchema.nullish(),
};
const buatBody = z.object({
  ...dasar,
  akunId: z.string({ error: "Akun wajib dipilih." }).trim().min(1, { error: "Akun wajib dipilih." }),
});
const ubahBody = z.object({ ...dasar, aktif: z.boolean({ error: "Aktif harus true atau false." }).default(true) });

function baca(data: DataTabel<(typeof TABEL)[number]>, uid: string) {
  const akun = rowsOf(data, "Akun");
  const namaAkun = new Map(akun.map((a) => [a.data.id, a.data.nama]));
  const gerak = rowsOf(data, "Tabungan")
    .map((r) => r.data)
    .filter((t) => t.user_id === uid);
  return { akun, namaAkun, terkumpul: terkumpulPerTarget(gerak), targets: rowsOf(data, "TargetTabungan") };
}

export const targetTabungan = new Hono<AppEnv>();

targetTabungan.use(requireAuth);

targetTabungan.get("/", async (c) => {
  const { user, data } = await loadSession(c, [...TABEL]);
  const uid = user.data.id;
  const hari = todayWib(c.var.clock);
  const s = baca(data, uid);
  const semua = c.req.query("status") === "semua";
  return c.json(
    s.targets
      .filter((r) => r.data.user_id === uid && (semua || r.data.aktif !== false))
      .map((r) => targetDto(r.data, s.namaAkun.get(r.data.akun_id) ?? "(akun dihapus)", s.terkumpul.get(r.data.id) ?? 0, hari))
      .sort((a, b) => a.nama.localeCompare(b.nama)),
  );
});

targetTabungan.get("/:id", async (c) => {
  const { user, data } = await loadSession(c, [...TABEL]);
  const s = baca(data, user.data.id);
  const t = findOwned(s.targets, c.req.param("id"), user.data.id).data;
  return c.json(targetDto(t, s.namaAkun.get(t.akun_id) ?? "(akun dihapus)", s.terkumpul.get(t.id) ?? 0, todayWib(c.var.clock)));
});

targetTabungan.post("/", jsonBody(buatBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, [...TABEL]);
  const uid = user.data.id;
  const s = baca(data, uid);

  const a = s.akun.find((r) => r.data.id === body.akunId)?.data;
  if (!a) throw validationError({ akunId: ["Akun tidak ditemukan."] });
  if (!a.aktif) throw validationError({ akunId: [`Akun ${a.nama} nonaktif dan tidak bisa dipakai.`] });
  if (!pilihanAkun(rowsOf(data, "AkunPengguna"), uid).dipilih(a.id)) throw validationError({ akunId: [pesanBelumDipilih(a.nama)] });

  const baris = newRow(
    "TargetTabungan",
    { id: newId("TargetTabungan", s.targets), user_id: uid, nama: body.nama, nominal_target: body.nominalTarget, tenggat: body.tenggat ?? null, akun_id: a.id, aktif: true },
    uid,
    c.var.clock,
  );
  await c.var.store().batch([{ jenis: "insert", tabel: "TargetTabungan", baris: [baris] }]);
  return c.json(targetDto(baris, a.nama, 0, todayWib(c.var.clock)), 201);
});

/** Ganti seluruh isi target, kecuali `akunId` yang tidak bisa diubah. `aktif: false` = arsip. */
targetTabungan.put("/:id", jsonBody(ubahBody), async (c) => {
  const body = c.req.valid("json");
  const { user, data } = await loadSession(c, [...TABEL]);
  const uid = user.data.id;
  const s = baca(data, uid);
  const lama = findOwned(s.targets, c.req.param("id"), uid).data;
  const baru = updatedRow(
    "TargetTabungan",
    lama,
    { nama: body.nama, nominal_target: body.nominalTarget, tenggat: body.tenggat ?? null, aktif: body.aktif },
    uid,
    c.var.clock,
  );
  await c.var.store().batch([{ jenis: "update", tabel: "TargetTabungan", baris: baru }]);
  return c.json(targetDto(baru, s.namaAkun.get(baru.akun_id) ?? "(akun dihapus)", s.terkumpul.get(baru.id) ?? 0, todayWib(c.var.clock)));
});

targetTabungan.delete("/:id", async (c) => {
  const { user, data } = await loadSession(c, [...TABEL]);
  const uid = user.data.id;
  const t = findOwned(rowsOf(data, "TargetTabungan"), c.req.param("id"), uid).data;
  const dipakai = rowsOf(data, "Tabungan").some((r) => r.data.user_id === uid && r.data.target_id === t.id);
  if (dipakai) throw new AppError(409, "Target ini sudah punya setoran/penarikan. Arsipkan saja.");
  await c.var.store().deleteRows([{ tabel: "TargetTabungan", id: t.id }]);
  return c.body(null, 204);
});
