// Daftar gabungan utang & piutang. Item non-manual (split, QRIS, trip) tidak disalin: disusun saat dibaca
// dari tabel sumbernya, read-only, dengan id sumber dan `rujukan` ke sumber itu.
import type { Row } from "../repositories/rows.js";
import { selisihHari, type StatusPengingat } from "./berulang.js";
import { saldoTrip, saranTransfer, type TripIsi } from "./trip.js";
import { cicilanDari, itemManual, sisaUtang, type ItemUtang } from "./utang.js";

export interface IsiGabungan extends TripIsi {
  utang: Row<"Utang">[];
  cicilan: Row<"UtangCicilan">[];
  splitBill: Row<"SplitBill">[];
  splitPeserta: Row<"SplitPeserta">[];
  tagihan: Row<"TagihanQris">[];
  trip: Row<"Trip">[];
}

const lepas = (n: number) => ({ pokok: n, terbayar: 0, sisa: n, jatuhTempo: null, status: "aktif" as const, tenorBulan: 0, cicilanLunas: 0, cicilanTotal: 0, aktif: true });

/** Semua item milik `uid`, termasuk manual yang lunas / diarsipkan (difilter oleh `filterUtang`). */
export function daftarGabungan(isi: IsiGabungan, uid: string, hari: string): ItemUtang[] {
  const hasil: ItemUtang[] = [];

  for (const { data: u } of isi.utang) {
    if (u.user_id === uid) hasil.push(itemManual(u, cicilanDari(isi.cicilan, u.id), hari));
  }

  // Split: peserta lain yang belum lunas berutang ke saya
  for (const { data: p } of isi.splitPeserta) {
    if (p.user_id !== uid || p.saya || p.lunas || (p.nominal ?? 0) <= 0) continue;
    const split = isi.splitBill.find((b) => b.data.id === p.split_id)?.data;
    if (!split) continue;
    const n = p.nominal ?? 0;
    hasil.push({ id: p.id, sumber: "split", arah: "piutang", pihak: p.nama, keterangan: split.nama, ...lepas(n), rujukan: { tipe: "split", id: split.id } });
  }

  // Tagihan QRIS belum lunas
  for (const { data: t } of isi.tagihan) {
    if (t.user_id !== uid || t.lunas) continue;
    const n = t.nominal ?? 0;
    hasil.push({ id: t.id, sumber: "qris", arah: "piutang", pihak: "Tagihan QRIS", keterangan: t.keterangan, ...lepas(n), rujukan: { tipe: "qris", id: t.id } });
  }

  // Trip: saran transfer yang melibatkan saya (hitungan yang sama dengan halaman Trip)
  for (const { data: trip } of isi.trip) {
    if (trip.user_id !== uid) continue;
    const peserta = isi.peserta.filter((r) => r.data.trip_id === trip.id).map((r) => r.data);
    const saya = peserta.find((p) => p.saya);
    if (!saya) continue;
    const nama = (id: string) => peserta.find((p) => p.id === id)?.nama ?? "";
    for (const t of saranTransfer(saldoTrip(isi, trip))) {
      if (t.dariId !== saya.id && t.keId !== saya.id) continue;
      const utang = t.dariId === saya.id;
      const lawan = utang ? t.keId : t.dariId;
      hasil.push({
        id: `${trip.id}:${lawan}`,
        sumber: "trip",
        arah: utang ? "utang" : "piutang",
        pihak: nama(lawan),
        keterangan: trip.nama,
        ...lepas(t.nominal),
        rujukan: { tipe: "trip", id: trip.id },
      });
    }
  }
  return hasil;
}

export interface FilterUtang {
  arah?: string;
  status?: string;
  sumber?: string;
}

/**
 * `status`: aktif (default, belum lunas termasuk terlambat) | terlambat | lunas | semua. Selain `semua`, item manual
 * yang diarsipkan (`aktif = false`) tidak ikut.
 */
export function filterUtang(items: ItemUtang[], f: FilterUtang): ItemUtang[] {
  const status = f.status ?? "aktif";
  return items.filter((i) => {
    if (f.arah && i.arah !== f.arah) return false;
    if (f.sumber && i.sumber !== f.sumber) return false;
    if (status === "semua") return true;
    if (!i.aktif) return false;
    if (status === "aktif") return i.status !== "lunas";
    return i.status === status;
  });
}

export interface RingkasanUtang {
  totalUtang: number;
  totalPiutang: number;
  jumlahJatuhTempo: number;
  jumlahTerlambat: number;
}

/** Ringkasan item belum lunas yang tidak diarsipkan. Jatuh tempo = dalam jendela `ingatkan_h_min` (manual saja). */
export function ringkasanUtang(isi: IsiGabungan, uid: string, hari: string): RingkasanUtang {
  const ingatkan = new Map(isi.utang.map((r) => [r.data.id, r.data.ingatkan_h_min ?? 3]));
  const r: RingkasanUtang = { totalUtang: 0, totalPiutang: 0, jumlahJatuhTempo: 0, jumlahTerlambat: 0 };
  for (const i of daftarGabungan(isi, uid, hari)) {
    if (!i.aktif || i.status === "lunas") continue;
    if (i.arah === "utang") r.totalUtang += i.sisa;
    else r.totalPiutang += i.sisa;
    if (i.status === "terlambat") r.jumlahTerlambat++;
    else if (i.sumber === "manual" && i.jatuhTempo) {
      const sisaHari = selisihHari(hari, i.jatuhTempo);
      if (sisaHari >= 0 && sisaHari <= (ingatkan.get(i.id) ?? 3)) r.jumlahJatuhTempo++;
    }
  }
  return r;
}

export interface PengingatUtang {
  utangId: string;
  cicilanId: string | null;
  jatuhTempo: string;
  status: StatusPengingat;
  sisaHari: number;
  nominal: number;
  utang: ItemUtang;
}

/**
 * Pengingat utang manual yang tidak diarsipkan: cicilan menunggu terdekat (atau jatuh tempo utang tanpa cicilan)
 * yang masuk jendela `ingatkan_h_min` atau sudah terlewat. Urut jatuh tempo.
 */
export function pengingatUtang(isi: Pick<IsiGabungan, "utang" | "cicilan">, uid: string, hari: string): PengingatUtang[] {
  const hasil: PengingatUtang[] = [];
  for (const { data: u } of isi.utang) {
    if (u.user_id !== uid || !u.aktif) continue;
    const cicilan = cicilanDari(isi.cicilan, u.id);
    const { sisa } = sisaUtang(u, cicilan);
    if (sisa <= 0) continue;
    const berikut = (u.tenor_bulan ?? 0) > 0 ? cicilan.find((c) => c.status === "menunggu") : undefined;
    const jatuhTempo = berikut ? berikut.jatuh_tempo : u.jatuh_tempo;
    if (!jatuhTempo) continue;
    const sisaHari = selisihHari(hari, jatuhTempo);
    if (sisaHari > (u.ingatkan_h_min ?? 3)) continue;
    hasil.push({
      utangId: u.id,
      cicilanId: berikut?.id ?? null,
      jatuhTempo,
      status: sisaHari > 0 ? "akan_datang" : sisaHari === 0 ? "hari_ini" : "terlambat",
      sisaHari,
      nominal: berikut ? (berikut.pokok ?? 0) + (berikut.bunga ?? 0) : sisa,
      utang: itemManual(u, cicilan, hari),
    });
  }
  return hasil.sort((a, b) => a.jatuhTempo.localeCompare(b.jatuhTempo));
}
