-- Penghitung percobaan per kunci (mis. 'daftar:<ip>') untuk membatasi endpoint publik.
-- Vercel tidak punya memori bersama, jadi hitungan disimpan di Postgres. Aman dijalankan berulang.
create table if not exists batas_akses (
  kunci text primary key,
  jumlah int not null default 0,
  sejak timestamptz not null default now()
);
alter table batas_akses enable row level security;
