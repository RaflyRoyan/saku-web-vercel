# Tugas: split bill & trip — anggaran hanya menghitung bagian saya (Talangan)

Repo: D:\code\saku-web-vercel. Kerjakan **setelah** `docs/tugas-split-porsi-akun.md` (file yang sama disentuh: `server/routes/split.ts`, `server/services/split.ts`, schema). Baca dulu:
- `server/routes/split.ts` (`siapkanKeluar`, POST, PUT `/:id`, DELETE, lunas), `server/services/split.ts` (`assertBukanSplit`);
- `server/routes/trip.ts` (`kolomNota`, `kolomBayar`, `tulisTransaksiNota`, semua mutasi nota/bayar);
- `server/services/anggaran.ts` (`terpakaiPerKategori`, `peringatanAnggaran`), `server/services/ringkasan.ts`, `server/services/label.ts`, `server/services/utang-kode.ts`;
- `server/services/pengguna.ts` (`KATEGORI_SISTEM`, `ensureKategoriSistem`), `server/services/transaksi.ts` (aturan kategori sistem).

## Masalah
Split "Nonton" total Rp300.000, bagian saya Rp60.000, kategori Hiburan. Sekarang server membuat **satu** transaksi keluar Rp300.000 kategori Hiburan. Akibatnya:
- anggaran Hiburan terpakai Rp300.000 dan muncul "Anggaran Hiburan terlewati", padahal yang saya pakai cuma Rp60.000;
- ringkasan/statistik pengeluaran ikut Rp300.000;
- saat teman lunas, uangnya masuk sebagai pemasukan kategori Patungan, jadi pemasukan juga terlihat lebih besar.

Trip punya masalah yang sama: nota yang saya bayar dicatat penuh di kategori trip.

## Keputusan (sudah disetujui pemilik)
- Pengeluaran dipecah: **bagian saya** di kategori pilihan (dihitung anggaran & statistik), **sisanya** di kategori sistem baru **Talangan** yang tidak dihitung anggaran/ringkasan/statistik — perlakuannya sama dengan pokok utang. Saldo akun tetap berkurang penuh.
- Uang **Patungan** yang masuk (split lunas, pelunasan trip yang diterima) juga **tidak** dihitung pemasukan; itu talangan yang kembali.
- Data lama ikut diperbaiki dengan skrip sekali jalan.
- Trip ikut diperbaiki.

## Kategori sistem
- Tambah ke `KATEGORI_SISTEM`: `{ kode: "TALANGAN", nama: "Talangan", tipe: "keluar" }`, dengan komentar.
- `utang-kode.ts` (atau modul baru yang dipakai bersama): himpunan **kode arus kas** = `KODE_UTANG_POKOK` + `TALANGAN` + `PATUNGAN`. Pakai himpunan ini di `terpakaiPerKategori`, `ringkasan.ts`, `label.ts` (ringkasan label), dan di mana pun pokok utang sekarang dikecualikan. Periksa juga dashboard / ringkasan periode / tutup buku: saldo dan sisa tetap dari transaksi apa adanya (tidak berubah), hanya angka "pengeluaran/pemasukan" yang mengecualikan kode arus kas.
- `TALANGAN` tidak boleh dipilih di transaksi manual (`transaksi.ts`, sama seperti `SETOR_TABUNGAN`) dan tidak boleh dianggarkan (validasi anggaran menolak kategori sistem arus kas).

## Split bill
- `SplitBill` ditambah kolom `transaksi_talangan_id` (teks, default `''`).
- Saat POST/PUT, dari `hitungBagian`:
  - `bagianSaya = nominal[indeksSaya]`, `talangan = total − bagianSaya`.
  - Transaksi keluar utama (`transaksi_id`): nominal `bagianSaya`, kategori pilihan, deskripsi `nama` split.
  - Transaksi talangan (`transaksi_talangan_id`): nominal `talangan`, kategori TALANGAN, akun & tanggal sama, deskripsi `Talangan ${nama}`.
  - Nominal 0 → transaksi itu tidak dibuat (atau dihapus kalau sebelumnya ada; kolom id dikosongkan). Validasi `resolveTransaksi` minimal 1 rupiah tetap berlaku untuk yang dibuat.
  - PUT: perbarui / buat / hapus keduanya sesuai nominal baru; periode terdampak + `rencanaSetorTerdampak` seperti sekarang; satu `simpanSetor`.
- DELETE split: hapus juga transaksi talangan.
- `assertBukanSplit`: transaksi talangan juga 409 "…Ubah lewat halaman Split Bill.".
- Respons split ditambah `transaksiTalanganId: string | null`, `bagianSaya: number`.
- `peringatanAnggaran` dihitung dari transaksi bagian saya (talangan tidak memicu peringatan). Peringatan saldo dari total keluar (dua transaksi).

## Trip
Bagian saya di trip = `S` = jumlah bagian saya di semua nota (hitungan yang sudah ada). Transaksi keluar saya di trip = nota yang saya bayar + pelunasan yang saya kirim, totalnya `K`. Kalau trip sudah beres, `K − (pelunasan diterima) = S`, jadi `K ≥ S`.
- Setiap transaksi keluar trip milik saya (nota dibayar saya, pelunasan dikirim saya) dipecah jadi bagian **kategori trip** dan bagian **Talangan**, dengan Σ bagian kategori trip = `min(S, K)`. Bagi proporsional terhadap nominal tiap transaksi, urut tetap (mis. urutan nota lalu bayar), sisa pembulatan ke transaksi terakhir; tidak ada bagian minus.
- Pelunasan yang saya terima tetap masuk kategori PATUNGAN (sudah begitu), sekarang tidak dihitung pemasukan.
- Kolom: `TripNota.transaksi_talangan_id`, `TripBayar.transaksi_talangan_id` (teks, default `''`).
- Karena `S` dan `K` berubah setiap nota/bayar/peserta berubah, **setiap mutasi trip menghitung ulang pecahan semua transaksi keluar trip itu** (satu fungsi, mis. `susunTransaksiTrip`), dalam satu `simpanSetor`. Transaksi nominal 0 dihapus/tidak dibuat.
- Transaksi talangan trip juga 409 di `/transaksi` (pemeriksaan yang sama dengan transaksi trip sekarang).
- Respons trip ditambah ringkas `bagianSaya` (S) kalau belum ada.

## Migrasi
- SQL `supabase/migrations/20261208000100_talangan.sql`: tambah tiga kolom `transaksi_talangan_id text not null default ''` (split_bill, trip_nota, trip_bayar). Update `server/db/schema.ts`.
- Skrip data lama `scripts/pecah-talangan.ts` (+ entri `package.json`, mis. `npm run migrasi:talangan`):
  - mode `--dry-run` (default) mencetak per pengguna: split/trip yang akan diubah, nominal lama → bagian saya + talangan; `--tulis` baru menyimpan;
  - pastikan kategori TALANGAN ada (`ensureKategoriSistem`);
  - split: pecah transaksi keluar lama sesuai `nominal` peserta "saya" yang tersimpan; trip: jalankan `susunTransaksiTrip`;
  - **idempoten**: dijalankan dua kali tidak membuat transaksi dobel;
  - hitung ulang setor periode terdampak (`rencanaSetorTerdampak`), termasuk periode yang sudah ditutup — saldo tidak berubah karena total keluar sama, jadi pastikan dan laporkan kalau ada selisih;
  - jangan sentuh data pengguna lain di luar baris split/trip miliknya.
- Tulis cara menjalankannya di laporan; **jangan jalankan `--tulis` ke database produksi tanpa konfirmasi pemilik**.

## Web
- Riwayat: transaksi Talangan tampil dengan badge/teks yang jelas (mis. "Talangan · Nonton"), terkunci seperti transaksi split/trip.
- Halaman anggaran tidak menawarkan kategori Talangan/Patungan.
- Rincian split/trip: tampilkan "Bagianmu Rp60.000 · Talangan Rp240.000".
- `apiKatalog.ts`, `docs/SAKU_API_SPEC.md`, spec split bill & trip: kategori baru, kode arus kas, field respons baru.

## Tes
- Split baru: dua transaksi (bagian saya + talangan), Σ = total, saldo berkurang total; anggaran Hiburan terpakai = bagian saya; tidak ada peringatan anggaran karena talangan.
- Split di mana bagian saya = total (teman 0) → tanpa transaksi talangan; PUT yang membuat talangan muncul/hilang.
- PUT ubah item/porsi → kedua transaksi diperbarui, ID tetap.
- DELETE → keduanya terhapus. PUT/DELETE `/transaksi/{talangan}` → 409.
- Lunas → masuk PATUNGAN tidak menambah pemasukan ringkasan; ringkasan label & statistik ikut.
- Trip: saya bayar nota 300 (bagian 100) → kategori trip 100 + talangan 200; Bob bayar nota 300 (bagian saya 100), saling hapus lewat saran → kategori trip total 200 (dari transaksi nota saya), talangan 100; saya tidak bayar nota apa pun → pelunasan keluar = S semuanya kategori trip; menambah/menghapus nota menghitung ulang.
- Transaksi manual dengan kategori Talangan → ditolak; anggaran untuk Talangan → ditolak.
- Skrip: dry-run tidak menulis; `--tulis` dua kali hasilnya sama; saldo akhir tiap periode sebelum = sesudah.

## Aturan
- Jangan ubah saldo atau tutup buku; yang berubah hanya pembagian kategori.
- Satu operasi = satu `simpanSetor` (atomik).
- Jangan commit `.env` / kredensial. Jangan commit, deploy, atau menjalankan skrip ke produksi tanpa konfirmasi pemilik repo.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
- Laporan akhir: file yang diubah, nama migrasi, contoh respons split & trip, dan hasil dry-run skrip di data lokal.
