/**
 * Kunci pembatas dari header `x-forwarded-for` (di Vercel diisi platform): alamat pertama.
 * IPv6 dipotong ke /64 (4 hextet pertama) karena satu klien biasanya memegang seluruh /64,
 * sehingga alamat per-permintaan tidak boleh memberi hitungan baru. Kosong = `tidak-dikenal`.
 */
export function kunciIp(header: string | undefined): string {
  const ip = header?.split(",")[0]?.trim().toLowerCase();
  if (!ip) return "tidak-dikenal";
  if (!ip.includes(":")) return ip;
  const dipetakan = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (dipetakan) return dipetakan[1];
  const [kiri, kanan] = ip.split("::");
  const a = kiri ? kiri.split(":") : [];
  const b = kanan ? kanan.split(":") : [];
  const penuh = ip.includes("::") ? [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  return penuh
    .slice(0, 4)
    .map((h) => h.replace(/^0+(?=.)/, "") || "0")
    .join(":");
}
