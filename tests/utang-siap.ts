import { appendRaw, siapkan, sqlTest } from "./helpers";

export type Kat = { id: string; kodeSistem: string | null };
export type Cicilan = { id: string; noUrut: number; jatuhTempo: string; pokok: number; bunga: number; total: number; status: string; tanggalBayar: string | null };

export async function siap() {
  const t = await siapkan();
  await t.budi.post("/periode/mulai", { tanggalMulai: "2026-10-25", saldoAwal: [{ akunId: t.akun.BCA, saldo: 1_000_000 }] });
  const kategori = (await t.admin.get("/kategori")).body as Kat[];
  const kat = (kode: string) => kategori.find((k) => k.kodeSistem === kode)!.id;
  const uid = (await t.budi.get("/auth/me")).body.id as string;
  const periodeId = (await t.budi.get("/periode/aktif")).body.id as string;
  /** Transaksi mentah dengan kategori sistem, tanpa lewat route utang. */
  const mentah = async (id: string, kode: string, tipe: "masuk" | "keluar", nominal: number) => {
    await appendRaw(t.store, "Transaksi", [[id, uid, periodeId, "2026-10-30", tipe, t.akun.BCA, "", kat(kode), nominal, 0, "mentah", "", "budi"]]);
  };
  const ringkasan = async () => (await t.budi.get(`/periode/${periodeId}/ringkasan`)).body;
  const bca = async () => (await ringkasan()).perAkun.find((a: { akunId: string }) => a.akunId === t.akun.BCA);
  const buat = (o: Record<string, unknown> = {}) => t.budi.post("/utang", { arah: "utang", pihak: "Andi", pokok: 500_000, akunId: t.akun.BCA, ...o });
  const trx = async () =>
    (await t.budi.get("/transaksi?periodeId=semua")).body.data as { id: string; tipe: string; kodeSistem: string | null; nominal: number; akunId: string; deskripsi: string }[];
  const jumlah = async (tabel: "utang" | "utang_cicilan") => (await sqlTest.unsafe(`select count(*)::int as n from ${tabel}`))[0].n as number;
  return { ...t, kat, uid, periodeId, mentah, ringkasan, bca, buat, trx, jumlah };
}
