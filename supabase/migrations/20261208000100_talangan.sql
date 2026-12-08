-- Talangan: bagian orang lain di split bill / trip dicatat terpisah (kategori sistem TALANGAN), tidak masuk anggaran/ringkasan.
-- Nullable seperti kolom teks lain: aplikasi menulis teks kosong sebagai NULL (keDb) dan membacanya kembali sebagai "".
-- NULL = tidak ada transaksi talangan (data lama sebelum skrip scripts/pecah-talangan.ts, atau bagian orang lain 0).
alter table split_bill add column transaksi_talangan_id text;
alter table trip_nota add column transaksi_talangan_id text;
alter table trip_bayar add column transaksi_talangan_id text;
