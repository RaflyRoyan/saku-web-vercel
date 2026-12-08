import { useQuery } from "@tanstack/react-query";
import { api, send } from "../lib/api";

export interface TripPeserta {
  id: string;
  nama: string;
  saya: boolean;
  /** Total nota yang dia bayar. */
  dibayar: number;
  /** Total bagiannya dari semua nota. */
  bagian: number;
  dikirim: number;
  diterima: number;
  /** + = masih harus menerima, − = masih harus transfer. */
  sisa: number;
}

export interface TripItem {
  id: string;
  nama: string;
  qty: number;
  harga: number;
  /** ID peserta pemakai item. */
  peserta: string[];
}

export interface TripNota {
  id: string;
  nama: string;
  tanggal: string;
  pembayarId: string;
  akunId: string | null;
  akunNama: string | null;
  kategoriId: string | null;
  kategoriNama: string | null;
  subtotal: number;
  pajak: number;
  servis: number;
  diskon: number;
  total: number;
  /** Bagian saya di kategori trip (pecahan, null kalau 0 / bukan saya yang bayar). */
  transaksiId: string | null;
  /** Sisanya, kategori Talangan. */
  transaksiTalanganId: string | null;
  items: TripItem[];
  /** Bagian per ID peserta (yang 0 tidak ada). */
  bagian: Record<string, number>;
}

export interface TripBayar {
  id: string;
  dariId: string;
  keId: string;
  nominal: number;
  tanggal: string;
  transaksiId: string | null;
  transaksiTalanganId: string | null;
}

export interface Transfer {
  dariId: string;
  keId: string;
  nominal: number;
}

export interface Trip {
  id: string;
  nama: string;
  tanggal: string;
  akunId: string;
  akunNama: string;
  kategoriId: string;
  kategoriNama: string;
  total: number;
  /** Bagian saya di semua nota = pengeluaran kategori trip. */
  bagianSaya: number;
  peserta: TripPeserta[];
  nota: TripNota[];
  bayar: TripBayar[];
  saran: Transfer[];
  belumLunas: { jumlah: number; nominal: number };
}

export interface TripRingkas {
  id: string;
  nama: string;
  tanggal: string;
  total: number;
  jumlahPeserta: number;
  jumlahNota: number;
  belumLunas: { jumlah: number; nominal: number };
}

export interface TripInput {
  nama: string;
  tanggal?: string;
  akunId: string;
  kategoriId: string;
  peserta: { id?: string; nama: string; saya: boolean }[];
}

/** Body POST/PUT nota. `items[].peserta` = ID peserta trip. */
export interface NotaInput {
  nama: string;
  tanggal?: string;
  pembayarId: string;
  akunId?: string;
  kategoriId?: string;
  pajak: number;
  servis: number;
  diskon: number;
  items: { nama: string; qty: number; harga: number; peserta: string[] }[];
}

export const tripKeys = {
  semua: ["trip"] as const,
  list: ["trip", "list"] as const,
  detail: (id: string) => ["trip", "detail", id] as const,
};

export function useTripList() {
  return useQuery({ queryKey: tripKeys.list, queryFn: () => api<TripRingkas[]>("/trip") });
}

export function useTrip(id: string | undefined) {
  return useQuery({ queryKey: tripKeys.detail(id ?? ""), queryFn: () => api<Trip>(`/trip/${id}`), enabled: Boolean(id) });
}

export const simpanTrip = (input: TripInput, id?: string) => send<Trip>(id ? "PUT" : "POST", id ? `/trip/${id}` : "/trip", input);

export const hapusTrip = (id: string) => send<void>("DELETE", `/trip/${id}`);

export const simpanNota = (tripId: string, input: NotaInput, notaId?: string) =>
  send<Trip & { peringatan: string[] }>(notaId ? "PUT" : "POST", notaId ? `/trip/${tripId}/nota/${notaId}` : `/trip/${tripId}/nota`, input);

export const hapusNota = (tripId: string, notaId: string) => send<Trip>("DELETE", `/trip/${tripId}/nota/${notaId}`);

export const catatBayar = (tripId: string, t: Transfer) => send<Trip & { peringatan: string[] }>("POST", `/trip/${tripId}/bayar`, t);

export const batalBayar = (tripId: string, bayarId: string) => send<Trip>("DELETE", `/trip/${tripId}/bayar/${bayarId}`);
