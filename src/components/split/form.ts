import type { Split, SplitInput } from "../../hooks/useSplit";

/** State wizard split bill. Peserta indeks 0 = "Saya". */
export interface FormSplit extends SplitInput {
  /** Total tertulis di struk hasil OCR, untuk dibandingkan dengan hasil hitung. */
  totalStruk: number | null;
  /** ID peserta yang sudah lunas (mode edit): tidak boleh dihapus, server menolak dengan 422. */
  lunasIds: string[];
}

export const formBaru = (tanggal: string): FormSplit => ({
  nama: "",
  tanggal,
  akunId: "",
  kategoriId: "",
  akunTerimaId: "",
  pajak: 0,
  servis: 0,
  diskon: 0,
  peserta: [{ nama: "Saya", saya: true }],
  items: [],
  totalStruk: null,
  lunasIds: [],
});

export function dariSplit(s: Split): FormSplit {
  const indeks = new Map(s.peserta.map((p, i) => [p.id, i]));
  return {
    nama: s.nama,
    tanggal: s.tanggal,
    akunId: s.akunId,
    kategoriId: s.kategoriId,
    akunTerimaId: s.akunTerimaId,
    pajak: s.pajak,
    servis: s.servis,
    diskon: s.diskon,
    peserta: s.peserta.map((p) => ({ id: p.id, nama: p.nama, saya: p.saya })),
    items: s.items.map((it) => {
      // Porsi sejajar dengan pemilik; pemilik yang tidak dikenal dibuang bersama porsinya
      const pasangan = it.peserta.map((id, k) => ({ p: indeks.get(id) ?? -1, w: it.porsi?.[k] ?? 1 })).filter((x) => x.p >= 0);
      return { nama: it.nama, qty: it.qty, harga: it.harga, peserta: pasangan.map((x) => x.p), porsi: it.porsi ? pasangan.map((x) => x.w) : null };
    }),
    totalStruk: null,
    lunasIds: s.peserta.filter((p) => p.lunas && !p.saya).map((p) => p.id),
  };
}

export type SetForm = (fn: (f: FormSplit) => FormSplit) => void;

type ItemForm = FormSplit["items"][number];

/** Pilih/lepas pemilik item. Mode porsi: orang baru dapat 1 unit, porsi tetap sejajar dengan `peserta` (urut indeks). */
export function togglePemilik(it: ItemForm, p: number): ItemForm {
  const pasangan = it.peserta.map((x, k) => ({ p: x, w: it.porsi?.[k] ?? 1 }));
  const baru = it.peserta.includes(p) ? pasangan.filter((x) => x.p !== p) : [...pasangan, { p, w: 1 }].sort((a, b) => a.p - b.p);
  return { ...it, peserta: baru.map((x) => x.p), porsi: it.porsi ? baru.map((x) => x.w) : it.porsi };
}

/** Peserta ke-`k` dihapus dari split: lepas dari item (beserta porsinya), indeks sesudahnya bergeser. */
export function hapusPesertaItem(it: ItemForm, k: number): ItemForm {
  const pasangan = it.peserta.map((x, i) => ({ p: x, w: it.porsi?.[i] ?? 1 })).filter((x) => x.p !== k);
  const peserta = pasangan.map((x) => (x.p > k ? x.p - 1 : x.p));
  return { ...it, peserta, porsi: it.porsi ? pasangan.map((x) => x.w) : it.porsi };
}

/** Mode "atur jumlah per orang": aktif = mulai 1 unit per pemilik, nonaktif = bagi rata (porsi tidak dikirim). */
export function aturPorsi(it: ItemForm, aktif: boolean): ItemForm {
  return { ...it, porsi: aktif ? it.peserta.map(() => 1) : null };
}

/** Error server → langkah wizard yang memuat field-nya. */
export function langkahUntuk(field: string): 1 | 2 | 3 {
  // Pemilik & porsi item diatur di langkah Peserta
  if (/^items\.\d+\.(peserta|porsi)$/.test(field)) return 2;
  if (field.startsWith("items") || ["pajak", "servis", "diskon"].includes(field)) return 1;
  if (field.startsWith("peserta")) return 2;
  return 3;
}
