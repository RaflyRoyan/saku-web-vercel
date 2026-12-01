-- Pembersihan baris kedaluwarsa di hitungBatas menyaring sejak; tanpa indeks jadi sequential scan.
create index if not exists batas_akses_sejak_idx on batas_akses (sejak);
