# Utang & Piutang — desain

Sumber: instruksi tugas "fitur Utang & Piutang (API + database)" (29 Nov 2026). Bagian ini mencatat isi instruksi itu
secara ringkas plus keputusan yang diambil bersama user saat konflik/ambigu ditemukan. Detail rumus & endpoint ada di
plan `docs/superpowers/plans/2026-11-29-utang.md` dan (setelah selesai) di `docs/SAKU_API_SPEC.md` bagian Utang & Piutang.

## Ringkasan instruksi
- Hanya web API + database. Tanpa UI web, tanpa kode mobile. Perubahan endpoint lama hanya aditif.
- Tabel baru `utang` + `utang_cicilan`. Jadwal cicilan dihitung sekali saat dibuat & disimpan. Sisa & status diturunkan.
- Pokok utang = arus kas (kategori sistem `UTANG_TERIMA`, `UTANG_BAYAR`, `PIUTANG_BERI`, `PIUTANG_TERIMA`):
  tidak masuk ringkasan masuk/keluar, anggaran, statistik, label; tetap mengubah saldo akun.
- Bunga (`BUNGA_UTANG`, `BUNGA_PIUTANG`) = pengeluaran/pemasukan biasa (masuk anggaran & statistik).
- Keenam kode: ditolak di `POST/PUT /transaksi` (422), transaksinya terkunci (409) kecuali `PUT /transaksi/label`.
- Rumus (tanpa bunga, flat, anuitas) sebagai fungsi murni di `server/services/utang-hitung.ts`, `Math.round`/`Math.floor`.
- Bayar cicilan berurutan, batal urut mundur, bayar bebas (tenor 0), lunasi dipercepat, edit/hapus hanya sebelum ada pembayaran.
- `GET /utang` = daftar gabungan manual + split + QRIS + trip (dibaca, tidak disalin). `GET /dashboard` dapat blok `utang`.
- Skenario uji U1–U15.

## Keputusan tambahan (dari user, 29 Nov 2026)
1. **TARIK_TABUNGAN tidak diubah.** Saat ini TARIK_TABUNGAN tetap dihitung pemasukan (hanya SETOR_TABUNGAN yang
   dikecualikan). Kode pokok utang masuk (`UTANG_TERIMA`, `PIUTANG_TERIMA`) tetap dikecualikan sesuai U1. Dicatat di laporan.
2. **Ringkasan per akun** mendapat dua field aditif: `utangMasuk` (Σ UTANG_TERIMA + PIUTANG_TERIMA) dan `utangKeluar`
   (Σ UTANG_BAYAR + PIUTANG_BERI). `saldoAkhir = saldoAwal + masuk − keluar − ditabung − biayaAdmin + transferMasuk − transferKeluar + utangMasuk − utangKeluar`.
3. **ID item trip** di daftar gabungan = `<tripId>:<idPesertaLawan>`; `rujukan = { tipe: "trip", id: tripId }`.
4. **`aktif = false` = arsip**: tidak tampil di daftar default, ringkasan, dashboard, pengingat. Tampil dengan
   `status=semua` dan `GET /utang/{id}`. Pembayaran tetap boleh.
