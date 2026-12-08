-- Split bill: porsi per orang per item & akun bayar per peserta.
-- Nullable seperti kolom teks lain: aplikasi menulis teks kosong sebagai NULL (keDb) dan membacanya kembali sebagai "".
-- porsi: unit milik tiap peserta, dipisah koma, sejajar dengan kolom peserta. NULL = bagi rata (data lama).
alter table split_item add column porsi text;
-- akun_id: akun uang masuk saat peserta lunas. NULL = ikut split_bill.akun_terima_id.
alter table split_peserta add column akun_id text;
