# Target Tabungan — desain

Cakupan: API + database saja (tanpa UI web, tanpa kode mobile). Perubahan endpoint lama hanya aditif.
Laporan ekspor ditunda (keputusan user 30 Nov 2026), bukan bagian dari desain ini.

## Maksud
Pengguna ingin menabung untuk tujuan tertentu (liburan, dana darurat, dll). Satu akun tabungan bisa menampung
banyak tujuan sekaligus. Saat ini saldo tabungan hanya dihitung per akun (Σ setor + simpan − tarik), sehingga
tidak ada cara tahu uang itu untuk apa.

## Tujuan
- Pengguna membuat target (nama, nominal, tenggat opsional) pada satu akun tabungan.
- Setiap setor/tarik bisa diarahkan ke satu target.
- Progres, status, dan saran setor per bulan dihitung server, supaya web dan mobile tidak punya rumus sendiri.

## Bukan tujuan
- Tanpa laporan atau ekspor file.
- Tanpa setor otomatis ke target saat tutup periode (setor tutup periode tetap tanpa target; lihat keputusan 1).
- Tanpa alokasi terpisah (tabel pemindahan dana antar target). Ditolak user: dua kali kerja.
- Tanpa perubahan perilaku `/tabungan/setor` dan `/tabungan/tarik` untuk akun yang tidak punya target aktif.

## Anti-tujuan (gagal walau teknis jalan)
- Angka progres berbeda dari saldo tabungan akun, atau dari dashboard.
- `target_id` hilang atau salah saat setor tutup periode dihitung ulang (`rencanaSetorTerdampak`).
- Klien lama (mobile yang sudah rilis) rusak karena endpoint lama berubah bentuk.

## Pendekatan (dipilih user: B)
- **A. Alokasi terpisah** — tabel/catatan pemindahan saldo akun ke target. Ditolak: pengguna harus mengalokasikan
  sendiri setelah setor, dua kali kerja, dan perlu aturan sendiri untuk tarik.
- **B. Pilih target saat setor/tarik (dipilih)** — kolom `target_id` opsional di `Tabungan`; endpoint setor/tarik
  menerima `targetId` opsional. Progres diturunkan dari baris `Tabungan`. Data lama dan setor tutup periode
  tanpa target = "belum dialokasikan". Alasan: alur paling natural, aditif, tanpa tabel alokasi.

## Data
Tabel baru `target_tabungan` (migrasi baru di `supabase/migrations`, tanpa mengubah migrasi lama):
`id` (prefix baru), `user_id`, `nama`, `nominal_target`, `tenggat` (date, boleh kosong), `akun_id`, `aktif`, kolom audit,
`no` (identity). RLS aktif tanpa policy, seperti tabel lain. Kolom baru di `Tabungan`: `target_id` (teks, kosong = tanpa target).
Didaftarkan di `server/db/schema.ts` (SCHEMA + ID_PREFIX).

Turunan (tidak disimpan):
- `terkumpul` = Σ (setor + simpan) − Σ tarik pada baris `Tabungan` ber-`target_id` itu.
- `persen` = terkumpul / nominal_target (dibulatkan, boleh > 100).
- `status`: `tercapai` (terkumpul ≥ nominal_target), `lewat_tenggat` (belum tercapai, tenggat < hari ini WIB), selain itu `berjalan`.
- `sisaBulan` = jumlah bulan kalender dari hari ini sampai tenggat (minimal 1); `sarankanPerBulan` = ceil((nominal_target − terkumpul) / sisaBulan), 0 kalau tercapai atau tanpa tenggat.
- `belumDialokasikan` per akun = saldo tabungan akun − Σ terkumpul semua target di akun itu.
- Fungsi murni di `server/services/target-tabungan.ts` (gaya `utang-hitung.ts`), tanpa akses DB.

## Endpoint
Baru (`/api/target-tabungan`): `GET /` (daftar, `status=aktif|semua`), `GET /:id`, `POST /`, `PUT /:id` (ganti seluruh
badan; `akunId` tidak bisa diubah), `DELETE /:id`, `PUT /:id/arsip` atau `aktif` lewat PUT (diputuskan di rencana).
Tambahan aditif: `POST /tabungan/setor` dan `/tarik` menerima `targetId` opsional; `PUT /tabungan/{id}/target`
memindahkan satu baris `Tabungan` ke target lain atau melepasnya; `GET /tabungan` mendapat `belumDialokasikan` per akun
dan `targetId`/`targetNama` di riwayat; dashboard dapat blok ringkas target aktif.

## Aturan bisnis (keputusan user, 30 Nov 2026)
1. **Setor tutup periode** tetap tanpa target. Pengguna memindahkannya lewat `PUT /tabungan/{id}/target`.
   Hitung ulang setor (`rencanaSetorTerdampak`) harus menjaga `target_id` baris yang di-update.
2. **Tarik dengan `targetId`** ditolak kalau melebihi `terkumpul` target itu.
3. **Tarik tanpa `targetId`** ditolak kalau melebihi `belumDialokasikan`, hanya untuk akun yang punya target aktif.
   Akun tanpa target aktif: perilaku lama persis.
4. **Hapus target** ditolak kalau sudah ada baris `Tabungan` terkait; pengguna diminta mengarsipkan (`aktif=false`).
5. `targetId` harus milik pengguna, aktif, dan satu akun dengan setor/tarik (selain itu 400/404 mengikuti pola utang).
6. Target arsip: tidak muncul di daftar default dan blok dashboard; setor/tarik ke target arsip ditolak.

## Kode error
Mengikuti pola yang ada: validasi field = 400 (`validationError`), aturan bisnis = 422 (seperti pesan
"Tabungan di X hanya ..." yang sudah ada), id milik pengguna lain = 404 (`findOwned`), konflik keadaan = 409.
Catatan: pada percakapan saya menyebut 409 untuk tarik melebihi; kode di repo memakai 422 untuk kasus serupa,
jadi desain ini memakai 422 supaya konsisten (keputusan saya, ubah kalau tidak setuju).

## Yang diserahkan ke pembangun
Nama prefix ID, urutan field respons, redaksi pesan error, dan apakah arsip lewat `PUT` atau endpoint khusus.
Jalankan TDD per tahap, commit per tahap, dokumentasikan di `docs/SAKU_API_SPEC.md`, `src/lib/apiKatalog.ts`, dan `CLAUDE.md`.
Setelah selesai, buat prompt mobile seperti `docs/prompt-mobile-utang.md`.

## Risiko yang harus diuji
- Hitung ulang setor menurunkan nominal baris bertarget: progres target ikut turun (diturunkan, bukan bug); uji agar `target_id` tetap.
- Tarik tanpa target pada akun yang punya target aktif dan `belumDialokasikan` = 0.
- Dua request bersamaan (setor/tarik ganda): sama seperti I2 pada utang, belum dijaga server; klien harus menonaktifkan tombol.
- Target tenggat hari ini atau sudah lewat saat dibuat; `nominal_target` sangat besar (batas sama seperti nominal tabungan, 1_000_000_000_000).
- Akun nonaktif atau dilepas dari pilihan pengguna setelah target dibuat.
