// Pratinjau bagian split bill di browser. Duplikat server/services/split.ts `hitungBagian` (server tetap sumber kebenaran);
// keduanya diuji dengan kasus yang sama di tests/split-hitung.test.ts — ubah bersamaan.

type InputHitung = {
  items: readonly { harga: number; peserta: readonly number[]; porsi?: readonly number[] | null }[];
  pajak: number;
  servis: number;
  diskon: number;
};

export function hitungBagian(body: InputHitung, jumlahPeserta: number, indeksSaya: number): { subtotal: number; total: number; nominal: number[] } {
  const bagian = Array.from({ length: jumlahPeserta }, () => 0);
  let subtotal = 0;
  for (const it of body.items) {
    subtotal += it.harga;
    // porsi[k] = unit milik peserta[k]; tanpa porsi = bagi rata antar pemilik
    const pemilik = it.peserta
      .map((p, k) => ({ p, w: it.porsi ? (it.porsi[k] ?? 0) : 1 }))
      .filter(({ p }) => p >= 0 && p < jumlahPeserta);
    const totalW = pemilik.reduce((a, x) => a + x.w, 0);
    if (totalW > 0) for (const { p, w } of pemilik) bagian[p] += (it.harga * w) / totalW;
  }
  const total = subtotal + body.pajak + body.servis - body.diskon;
  const faktor = subtotal > 0 ? total / subtotal : 0;
  const nominal = bagian.map((x) => Math.round(x * faktor));
  const sisa = total - nominal.reduce((a, b) => a + b, 0);
  if (jumlahPeserta > 0) nominal[indeksSaya] += sisa;
  return { subtotal, total, nominal };
}
