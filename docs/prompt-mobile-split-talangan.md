# Prompt mobile: Talangan (anggaran hanya menghitung bagian saya)

Repo mobile: D:\flutterApps\SakuMobile. Kontrak API: `D:\code\saku-web-vercel\docs\tugas-split-talangan.md` (sumber kebenaran). Kerjakan setelah `prompt-mobile-split-porsi-akun.md`. Baca `CLAUDE.md` mobile, `lib/api/models.dart` (`KodeSistem`, `Transaksi`, `SplitBill`, `Trip`), `lib/screens/budget_screen.dart`, `lib/screens/statistics_screen.dart`, `lib/screens/add_transaction_screen.dart`, `lib/screens/transactions_screen.dart`, `lib/widgets/saku_rows.dart`, `lib/screens/split_detail_screen.dart`, `lib/screens/trip_detail_screen.dart`.

## Yang dikerjakan
- `KodeSistem`: tambah `talangan = 'TALANGAN'`, `patungan = 'PATUNGAN'`, dan `arusKas(kode)` = pokok utang + talangan + patungan.
- Editor anggaran: kategori arus kas tidak ditawarkan (sekarang hanya `pokokUtang` yang disembunyikan).
- Form transaksi: kategori Talangan tidak muncul di pilihan.
- Statistik: grafik per hari (`_perHari`) tidak menghitung transaksi kategori arus kas (dan setor tabungan), supaya sama dengan ringkasan server.
- Riwayat: transaksi Talangan diberi badge "Talangan", tidak bisa di-swipe hapus; tap membuka sumbernya kalau bisa (split/trip), selain itu read-only. Ikuti pola `milikTabungan` / `milikUtang`.
- Model: `SplitBill.bagianSaya`, `SplitBill.transaksiTalanganId`; `Trip.bagianSaya` (kalau dikirim).
- Rincian split & trip: tampilkan "Bagianmu Rp60.000 · Talangan Rp240.000" dan keterangan singkat bahwa anggaran hanya menghitung bagianmu.
- Pratinjau form split: tampilkan bagianmu yang akan masuk ke kategori terpilih.
- Server lama tanpa field baru: tetap jalan (field null/0, tanpa baris "Talangan").

## Tes
- `test/fake_server.dart`: split membuat dua transaksi (bagian saya + talangan), ringkasan/anggaran fixture mengecualikan arus kas.
- Editor anggaran tidak menampilkan Talangan/Patungan; form transaksi tidak menawarkan Talangan.
- Statistik per hari tidak menghitung talangan/patungan.
- Riwayat: badge Talangan, tidak bisa swipe hapus.
- Rincian split menampilkan bagianmu + talangan.
- "Every screen builds" tetap lulus di dua tema. `flutter analyze` bersih, `flutter test` lulus.

## Aturan
- Jangan hitung pecahan talangan di mobile; semua angka dari server.
- Jangan ubah backend; laporkan kalau API beda dari dokumen tugas.
- Jangan jalankan `dart format`. Jangan tambah dependency tanpa tanya.
- Update `CLAUDE.md` mobile.
- Jangan commit atau push tanpa konfirmasi.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
