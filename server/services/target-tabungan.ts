import { AppError, validationError } from "../common/errors.js";
import type { Row } from "../repositories/rows.js";

/** Rumus Target Tabungan (spec target-tabungan). Fungsi murni: tanpa akses database. */

export type StatusTarget = "berjalan" | "tercapai" | "lewat_tenggat";

/** Bagian baris `Tabungan` yang dipakai rumus. `target_id` kosong / tidak ada = belum dialokasikan. */
export interface BarisGerak {
  akun_id: string;
  jenis: string;
  nominal: number | null;
  target_id?: string | null;
}

export interface HasilTarget {
  persen: number;
  status: StatusTarget;
  /** Bulan kalender dari hari ini sampai tenggat (minimal 1). Null bila tanpa tenggat. */
  sisaBulan: number | null;
  sarankanPerBulan: number;
}

function bulanKe(tanggal: string): number {
  return Number(tanggal.slice(0, 4)) * 12 + Number(tanggal.slice(5, 7));
}

export function hitungTarget(i: { nominalTarget: number; terkumpul: number; tenggat: string | null; hari: string }): HasilTarget {
  const terkumpul = Math.max(0, i.terkumpul);
  const persen = Math.round((terkumpul * 100) / i.nominalTarget);
  const tercapai = terkumpul >= i.nominalTarget;
  const lewat = !tercapai && i.tenggat !== null && i.tenggat < i.hari;
  const status: StatusTarget = tercapai ? "tercapai" : lewat ? "lewat_tenggat" : "berjalan";
  const sisaBulan = i.tenggat === null ? null : Math.max(1, bulanKe(i.tenggat) - bulanKe(i.hari));
  const sarankanPerBulan = tercapai || sisaBulan === null ? 0 : Math.ceil((i.nominalTarget - terkumpul) / sisaBulan);
  return { persen, status, sisaBulan, sarankanPerBulan };
}

/** Setor + simpan − tarik per `target_id`. Baris tanpa target diabaikan. */
export function terkumpulPerTarget(rows: BarisGerak[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    if (!r.target_id) continue;
    const n = r.nominal ?? 0;
    const delta = r.jenis === "tarik" ? -n : r.jenis === "setor" || r.jenis === "simpan" ? n : 0;
    map.set(r.target_id, (map.get(r.target_id) ?? 0) + delta);
  }
  return map;
}

/** Saldo tabungan satu akun yang belum diarahkan ke target (hanya baris tanpa `target_id`). */
export function belumDialokasikan(rows: BarisGerak[], akunId: string): number {
  let total = 0;
  for (const r of rows) {
    if (r.akun_id !== akunId || r.target_id) continue;
    const n = r.nominal ?? 0;
    if (r.jenis === "tarik") total -= n;
    else if (r.jenis === "setor" || r.jenis === "simpan") total += n;
  }
  return total;
}

export interface TargetDto extends HasilTarget {
  id: string;
  nama: string;
  nominalTarget: number;
  tenggat: string | null;
  akunId: string;
  akunNama: string;
  aktif: boolean;
  terkumpul: number;
}

export function targetDto(t: Row<"TargetTabungan">["data"], akunNama: string, terkumpul: number, hari: string): TargetDto {
  const nominalTarget = t.nominal_target ?? 0;
  return {
    id: t.id,
    nama: t.nama,
    nominalTarget,
    tenggat: t.tenggat || null,
    akunId: t.akun_id,
    akunNama,
    aktif: t.aktif !== false,
    terkumpul,
    ...hitungTarget({ nominalTarget, terkumpul, tenggat: t.tenggat || null, hari }),
  };
}

type TargetRow = Row<"TargetTabungan">["data"];

/** Akun yang punya target aktif, atau target arsip yang masih bersaldo: uangnya harus dialokasikan lewat target. */
export function akunBerstatusTarget(targets: TargetRow[], rows: BarisGerak[], akunId: string): boolean {
  const terkumpul = terkumpulPerTarget(rows);
  return targets.some((t) => t.akun_id === akunId && (t.aktif !== false || (terkumpul.get(t.id) ?? 0) > 0));
}

/** Target tujuan setor/tarik/pindah. Null bila `targetId` kosong. `targets` sudah disaring milik pengguna. */
export function pilihTarget(targets: TargetRow[], akunId: string, targetId: string | null | undefined): TargetRow | null {
  if (!targetId) return null;
  const t = targets.find((x) => x.id === targetId);
  if (!t) throw validationError({ targetId: ["Target tidak ditemukan."] });
  if (t.akun_id !== akunId) throw validationError({ targetId: [`Target ${t.nama} bukan untuk akun ini.`] });
  if (t.aktif === false) throw new AppError(422, `Target ${t.nama} sudah diarsipkan.`);
  return t;
}

export interface RingkasanTarget {
  aktif: number;
  tercapai: number;
  totalTarget: number;
  totalTerkumpul: number;
}

/** Blok dashboard: hanya target aktif milik pengguna. `totalTerkumpul` = Σ `terkumpul` DTO (bisa negatif setelah hitung ulang setor). `tercapai` = jumlah di antaranya yang sudah mencapai nominal. */
export function ringkasanTarget(targets: TargetRow[], rows: BarisGerak[], userId: string): RingkasanTarget {
  const terkumpul = terkumpulPerTarget(rows);
  const r: RingkasanTarget = { aktif: 0, tercapai: 0, totalTarget: 0, totalTerkumpul: 0 };
  for (const t of targets) {
    if (t.user_id !== userId || t.aktif === false) continue;
    const k = terkumpul.get(t.id) ?? 0;
    r.aktif += 1;
    if (k >= (t.nominal_target ?? 0)) r.tercapai += 1;
    r.totalTarget += t.nominal_target ?? 0;
    r.totalTerkumpul += k;
  }
  return r;
}

/**
 * Tolak perubahan baris tabungan yang membuat `terkumpul` suatu target atau `belumDialokasikan` akun menjadi negatif
 * **dan lebih buruk dari sebelumnya**. Perbaikan parsial dari keadaan yang sudah negatif (mis. setelah hitung ulang setor) tetap boleh.
 */
export function pastikanTidakMemburuk(targets: TargetRow[], sebelum: BarisGerak[], sesudah: BarisGerak[], akunId: string, kata: "Pemindahan" | "Penghapusan"): void {
  const lama = terkumpulPerTarget(sebelum);
  for (const [id, nilai] of terkumpulPerTarget(sesudah)) {
    if (nilai < 0 && nilai < (lama.get(id) ?? 0)) {
      throw new AppError(422, `${kata} ini membuat target ${targets.find((t) => t.id === id)?.nama ?? ""} bernilai negatif.`.replace("target  ", "target "));
    }
  }
  const belumLama = belumDialokasikan(sebelum, akunId);
  const belumBaru = belumDialokasikan(sesudah, akunId);
  if (belumBaru < 0 && belumBaru < belumLama && akunBerstatusTarget(targets, sesudah, akunId)) {
    throw new AppError(422, `${kata} ini membuat tabungan yang belum dialokasikan bernilai negatif.`);
  }
}
