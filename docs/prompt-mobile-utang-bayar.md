# Tugas: Bayar cicilan utang dengan nominal bebas di app mobile Saku (Flutter)

## Konteks
Sekarang cicilan bisa dibayar **berapa pun**:
- **Lebih** dari tagihan: kelebihan memotong **pokok** cicilan berikutnya (lalu berikutnya lagi). Bunga cicilan itu
  tetap ditagih di jatuh temponya.
- **Kurang** dari tagihan: dicatat sebagai **bayar sebagian**. Cicilan berstatus `sebagian`, sisanya tetap ditagih, dan
  tetap `terlambat` bila lewat jatuh tempo.

Pembayaran sekarang punya daftar sendiri (`pembayaran[]`), terpisah dari jadwal cicilan.

Backend sudah selesai. **Jangan ubah backend.** Kalau perilaku API janggal, catat di laporan akhir.
Kalau fitur Utang belum ada di app, kerjakan dulu `docs/prompt-mobile-utang.md`; bila isinya bertentangan dengan
dokumen ini, **dokumen ini yang berlaku**.

> Pastikan backend baru sudah ter-deploy di production (dan migrasi `20261201000000_utang_pembayaran.sql` sudah
> dijalankan) sebelum uji manual atau rilis app.

## Acuan di repo web `RaflyRoyan/saku-web-vercel`
- `docs/tugas-utang-bayar-fleksibel.md`: aturan lengkap.
- `docs/SAKU_API_SPEC.md` §15.
- `server/routes/utang.ts`, `server/services/utang.ts`, `server/services/utang-hitung.ts` (`alokasiBayar`).
- `tests/utang-fleksibel.test.ts`: contoh perilaku.

## Perubahan API

| Method | Path | Body | Respons |
|---|---|---|---|
| POST | `/utang/cicilan/{id}/bayar` | `{ akunId, tanggal?, nominal? }` | 201 `DetailUtang` + `peringatan[]` |
| POST | `/utang/cicilan/{id}/pratinjau-bayar` (baru) | `{ nominal }` | `{ alokasi: Alokasi[], cicilan: Cicilan[] }` |
| DELETE | `/utang/pembayaran/{id}` (baru) | – | `DetailUtang` |
| POST | `/utang/{id}/bayar` | tetap (tenor 0) | 201 `DetailUtang` + `peringatan[]` |
| POST | `/utang/{id}/lunasi` | tetap | `DetailUtang` + `peringatan[]` |

`DELETE /utang/cicilan/{id}/bayar` masih ada hanya untuk app versi lama. Pakai `DELETE /utang/pembayaran/{id}`.

### Bentuk data yang berubah
```text
Cicilan = {
  id, noUrut, jatuhTempo, pokok, bunga, bungaJadwal, total,
  terbayarPokok, terbayarBunga, sisaTagihan,          // BARU
  status: "menunggu" | "sebagian" | "lunas",          // "sebagian" BARU
  tanggalBayar: string | null
}                                                     // akunId DIHAPUS

DetailUtang = { ...field lama, cicilan: Cicilan[], pembayaran: Pembayaran[] }   // pembayaran BARU

Pembayaran = {
  id, jenis: "cicilan" | "bebas" | "lunasi", tanggal, akunId | null,
  nominal, pokok, bunga, bisaDibatalkan: boolean,
  alokasi: Alokasi[]                                  // kosong untuk "bebas"
}                                                     // urut terlama → terbaru

Alokasi = { cicilanId, noUrut, pokok, bunga }
```
- Utang tanpa cicilan (`tenorBulan = 0`): `cicilan` **selalu kosong**; riwayat pembayarannya ada di `pembayaran`.
- Data pembayaran lama sudah dipindahkan ke `pembayaran`. Pelunasan dipercepat yang lama tampil sebagai beberapa
  pembayaran `cicilan`.
- Parsing `status` dan `jenis` harus tahan nilai tak dikenal (jangan crash).

## Aturan yang memengaruhi UI
- **Cicilan berjalan** = cicilan pertama (urut `noUrut`) yang statusnya bukan `lunas`. Hanya itu yang punya tombol
  "Bayar" (409 kalau yang lain: "Bayar cicilan ke-n dulu.").
- **Nominal**: bilangan bulat > 0, default `sisaTagihan` cicilan berjalan. Tidak dikirim = bayar pas tagihan.
- **Batas** (422, `errors.nominal`): tidak boleh melebihi tagihan berjalan + sisa pokok cicilan sesudahnya. Bila
  nominal lebih besar dari tagihan dan menghabiskan seluruh pokok padahal masih ada cicilan sesudahnya, server menolak:
  "Untuk melunasi semuanya, pakai Lunasi." Tampilkan pesannya dan tawarkan tombol Lunasi.
- **Pratinjau**: saat nominal diubah, panggil `pratinjau-bayar` dengan debounce, tampilkan alokasi ("Cicilan 2: lunas,
  cicilan 3: pokok berkurang Rp 100.000"). Jangan port rumus alokasi ke Dart. Abaikan respons pratinjau yang sudah
  usang. `tanggalBayar` pada pratinjau memakai tanggal hari ini.
- **Tanggal bayar**: tidak boleh sebelum tanggal utang dan **tidak boleh sebelum tanggal pembayaran terakhir** (400,
  `errors.tanggal`). Batasi date picker dari tanggal pembayaran terakhir.
- **Batalkan**: tombol hanya pada pembayaran dengan `bisaDibatalkan = true`, dengan dialog konfirmasi.
- **Edit/hapus**: terkunci begitu `pembayaran` tidak kosong (bayar sebagian pun mengunci).
- **Lunasi**: sekarang satu pembayaran, satu transaksi pokok + satu transaksi bunga. Bunga yang sudah dibayar sebagian
  pada cicilan mendatang tidak dikembalikan; `bunga` cicilan itu menjadi sama dengan yang sudah dibayar.
- **Pengingat**: `nominal` = sisa tagihan cicilan berjalan.
- Transaksi pembayaran bisa hanya bunga (tanpa transaksi pokok) pada bayar sebagian kecil.
- **Cegah kirim ganda**: nonaktifkan tombol bayar/lunasi/batalkan selama request berjalan. Server belum menjaga dua
  request bersamaan; kalau terkirim dua kali, akun bisa terpotong dua kali.
- Setelah mutasi, refresh daftar utang, detail, dashboard, transaksi, saldo akun, dan ringkasan periode.

## Layar yang diubah
1. **Sheet bayar cicilan**: input nominal (default sisa tagihan), pilih akun dan tanggal, pratinjau alokasi, tombol
   Bayar.
2. **Detail utang, tabel jadwal**: status `sebagian` (badge sendiri), tampilkan sisa tagihan untuk cicilan yang belum
   lunas; cicilan terlambat tetap ditandai merah walau `sebagian`.
3. **Detail utang, daftar pembayaran** (baru): tanggal, jenis, akun, nominal, rincian alokasi; tombol "Batalkan" pada
   baris yang `bisaDibatalkan`.

## Pengujian
- Unit test parsing: `Cicilan` status `sebagian`, `Pembayaran` ketiga jenis, utang tenor 0 dengan `cicilan` kosong.
- Widget test: sheet bayar (default nominal, pesan 422, pratinjau), tombol bayar hanya di cicilan berjalan, tombol
  batal hanya di pembayaran terakhir.
- Uji manual (akun uji): utang flat 6 bulan → bayar lebih → cek cicilan berikutnya `sebagian` → bayar sebagian →
  batalkan → lunasi → batalkan lunasi.
- `flutter analyze` dan `flutter test` bersih.

## Cara kerja
Baca pola modul Utang yang ada. Satu commit kecil per tahap. Kalau ada yang bertentangan atau ambigu, **berhenti dan
laporkan**. Jangan commit kredensial atau `.env`.

## Laporan akhir
Ringkas: yang selesai, deviasi dan alasannya, hasil `flutter analyze` / `flutter test`, perilaku API yang janggal.
