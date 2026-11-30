import { Hono } from "hono";
import type { AppEnv } from "../app.js";
import { loadSession, requireAuth } from "../auth/session.js";
import { todayWib } from "../common/clock.js";
import { rowsOf } from "../repositories/rows.js";
import { pilihanAkun } from "../services/akun-pengguna.js";
import { hitungAnggaran } from "../services/anggaran.js";
import { hitungRingkasan } from "../services/ringkasan.js";
import { periodeAktif } from "../services/saldo.js";
import { totalTabungan } from "../services/tabungan.js";
import { transaksiMapper, urutTransaksi } from "../services/transaksi.js";
import { ringkasanTarget } from "../services/target-tabungan.js";
import { ringkasanUtang } from "../services/utang-gabungan.js";
import { pengingatDto } from "./berulang.js";
import { isiGabungan } from "./utang.js";

const TABEL = ["Akun", "AkunPengguna", "Kategori", "KelompokKategori", "Periode", "SaldoAwal", "Transaksi", "Tabungan", "Berulang", "BerulangLewati", "Anggaran", "Utang", "UtangCicilan", "UtangPembayaran", "UtangPembayaranAlokasi", "TargetTabungan", "SplitBill", "SplitPeserta", "TagihanQris", "Trip", "TripPeserta", "TripNota", "TripItem", "TripBayar"] as const;

export const dashboard = new Hono<AppEnv>();

dashboard.use(requireAuth);

/** Ringkasan periode aktif (atau null) + total tabungan + pengingat + 5 transaksi terakhir (spec §10.9). Satu kali baca. */
dashboard.get("/", async (c) => {
  const { user, data } = await loadSession(c, TABEL);
  const uid = user.data.id;
  const s = {
    akun: rowsOf(data, "Akun"),
    akunPengguna: rowsOf(data, "AkunPengguna"),
    kategori: rowsOf(data, "Kategori"),
    periode: rowsOf(data, "Periode"),
    saldoAwal: rowsOf(data, "SaldoAwal"),
    transaksi: rowsOf(data, "Transaksi"),
    tabungan: rowsOf(data, "Tabungan"),
    berulang: rowsOf(data, "Berulang"),
    lewati: rowsOf(data, "BerulangLewati"),
  };
  const aktif = periodeAktif(s.periode, uid);
  const toDto = transaksiMapper(s.akun, s.kategori);

  return c.json({
    ringkasan: aktif
      ? hitungRingkasan(aktif.data, s.akun, s.kategori, s.saldoAwal, s.transaksi, s.tabungan, pilihanAkun(s.akunPengguna, uid), rowsOf(data, "KelompokKategori"))
      : null,
    anggaran: aktif ? hitungAnggaran(aktif.data.id, uid, rowsOf(data, "Anggaran"), s.kategori, rowsOf(data, "KelompokKategori"), s.transaksi) : null,
    totalTabungan: totalTabungan(s.tabungan, uid),
    pengingat: pengingatDto(s, uid, todayWib(c.var.clock)),
    utang: ringkasanUtang(isiGabungan(data), uid, todayWib(c.var.clock)),
    targetTabungan: ringkasanTarget(
      rowsOf(data, "TargetTabungan").map((r) => r.data),
      s.tabungan.map((r) => r.data).filter((t) => t.user_id === uid),
      uid,
    ),
    transaksiTerakhir: aktif
      ? s.transaksi
          .map((r) => r.data)
          .filter((t) => t.user_id === uid && t.periode_id === aktif.data.id)
          .sort(urutTransaksi)
          .slice(0, 5)
          .map(toDto)
      : [],
  });
});
