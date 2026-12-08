# Tugas: split bill — porsi per orang & akun bayar per orang

Repo: D:\code\saku-web-vercel (Hono di Vercel, data di Postgres/Supabase).
Baca dulu `server/services/split.ts` (`splitBody`, `hitungBagian`, `cekSplit`), `server/routes/split.ts` (`toDto`, POST, PUT `/:id`, PUT `/:id/peserta/:pid/lunas`), `server/db/schema.ts` (`SplitItem`, `SplitPeserta`), `src/lib/splitHitung.ts`, `tests/split.test.ts`, `tests/split-hitung.test.ts`, serta spec `docs/superpowers/specs/2026-11-06-split-bill-design.md` sebelum mengubah apa pun.

Dua fitur, satu migrasi. Keduanya **wajib kompatibel ke belakang**: body lama (tanpa field baru) dan data lama harus menghasilkan angka dan perilaku yang persis sama seperti sekarang.

## Latar
1. **Porsi.** Satu item sekarang dibagi rata antar pemiliknya (`harga / pemilik.length`). Kasus nyata: 5 Es Teh @5.000 = 25.000, diminum Saya 1, Najib 2, Bimo 2. Sekarang hasilnya 8.333 per orang; yang benar 5.000 / 10.000 / 10.000. Mobile **tidak** boleh mengakalinya dengan memecah item jadi beberapa baris; server yang harus mendukung porsi.
2. **Akun bayar per orang.** "Terima di" (`akunTerimaId`) cuma satu per split (default GoPay). Saat peserta dicentang lunas, transaksi masuk selalu ke akun itu. Kenyataannya ada yang bayar tunai, ada yang transfer BCA, dsb. Selain itu `PUT /split/{id}` sekarang memindahkan transaksi masuk semua peserta lunas ke `akunTerimaId` baru (routes/split.ts sekitar baris 320) — pilihan per orang akan hilang kalau ini tidak diubah.

## Migrasi
File baru `supabase/migrations/20261208000000_split_porsi_akun.sql`:
- `alter table split_item add column porsi text not null default '';`
- `alter table split_peserta add column akun_id text not null default '';`

Tambahkan kolomnya di `server/db/schema.ts` (`["porsi", "teks"]` setelah `peserta` di `SplitItem`, `["akun_id", "teks"]` setelah `transaksi_id` di `SplitPeserta`, dengan komentar). Cek juga `tests/sheets-lama.test.ts` / adaptor data lama: baris tanpa kolom baru dibaca sebagai string kosong.

## Fitur 1: porsi per orang

### Kontrak
Body `POST /split` dan `PUT /split/{id}`, tiap `items[]`:
```
{ nama, qty, harga, peserta: number[], porsi?: number[] }
```
- `porsi` opsional, sejajar dengan `peserta` (indeks yang sama). `porsi[k]` = berapa unit dari item ini milik `peserta[k]`.
- Tidak dikirim / `null` = **bagi rata** (perilaku lama, tanpa cek qty). Contoh: 1 pizza dimakan bertiga → qty 1, tanpa porsi.
- Kalau dikirim:
  - zod: array int, tiap nilai 1–9999.
  - `cekSplit`: panjang harus sama dengan `peserta` → selain itu `items.{i}.porsi`: "Porsi tidak valid.".
  - Jumlah porsi harus sama dengan `qty` → `items.{i}.porsi`: "Jumlah porsi (4) harus sama dengan jumlah item (5).".
  - Error yang sudah ada untuk `items.{i}.peserta` tetap didahulukan; kalau peserta tidak valid, porsi tidak perlu dicek.

Respons (`toDto`), tiap `items[]` ditambah `porsi: number[] | null`:
- kolom kosong → `null` (bagi rata);
- selain itu array angka sejajar dengan `peserta` (ID).

### Penyimpanan
`split_item.porsi` = angka dipisah koma, urutan sama dengan kolom `peserta`. Item tanpa porsi disimpan `''`.

### Hitungan
`hitungBagian` (server) dan `src/lib/splitHitung.ts` (browser) menerima `items[].porsi?: readonly number[] | null`:
- tanpa porsi: `porsi[p] += harga / pemilik.length` (seperti sekarang);
- dengan porsi: `porsi[p] += harga * w_p / Σw` untuk pemilik yang valid.
- Sisanya tidak berubah: pajak/servis/diskon proporsional, `Math.round`, sisa pembulatan ke peserta "saya".
- Ubah keduanya bersamaan dan tambah kasus yang sama di `tests/split-hitung.test.ts`, minimal:
  - 5 Es Teh 25.000, porsi Saya 1 / Najib 2 / Bimo 2 → 5.000 / 10.000 / 10.000;
  - item berporsi + item rata + pajak 10% + diskon (cek Σ = total);
  - porsi semua 1 dengan qty = jumlah orang → sama dengan bagi rata;
  - body tanpa `porsi` → hasil identik dengan sebelum perubahan.
- Mobile (`lib/split/split_hitung.dart`) akan memakai kasus yang sama, jadi tulis angkanya eksplisit di tes.

### Web
- `src/hooks/useSplit.ts`: tipe item ditambah `porsi`.
- `src/components/split/LangkahItem.tsx` (+ `form.ts`): opsi "Atur jumlah per orang" — tiap orang yang dipilih punya stepper −/+; tampilkan "sisa N belum dibagi" sampai Σ porsi = qty; kirim `porsi` hanya di mode ini. Ganti juga label "Harga total" jadi "Harga satuan" × qty supaya sama dengan mobile (harga yang dikirim tetap total baris).
- `SplitDetailPage.tsx`, `src/lib/kartuSplit.ts` / `KartuSplit.tsx`: tampilkan porsi, mis. "Es Teh ×5 — Saya 1, Najib 2, Bimo 2".

## Fitur 2: akun bayar per orang

### Kontrak
`PUT /split/{id}/peserta/{pid}/lunas`, body:
```
{ lunas: boolean, tanggal?: "yyyy-MM-dd", akunId?: string }
```
- `lunas: true`:
  - akun = `akunId` kalau dikirim, selain itu `akun_terima_id` split.
  - Validasi akun memakai aturan yang sama dengan akun penerima (`cekAkunTerima`: aktif & dipilih pengguna; akun yang sudah tercatat di peserta ini boleh tetap). Gagal → 400 `errors.akunId`.
  - Simpan `split_peserta.akun_id` = `akunId` yang dikirim, atau `''` kalau tidak dikirim (artinya ikut akun penerima split).
  - **Sudah lunas + transaksi masuk ada:**
    - `akunId` tidak dikirim atau sama dengan akun efektif sekarang → no-op (idempoten, seperti sekarang);
    - `akunId` beda → **ganti akun**: update `akun_id` transaksi masuk (lewat `resolveTransaksi` dengan baris lama) + `split_peserta.akun_id`, hitung ulang setor periode terdampak (`rencanaSetorTerdampak`), satu `simpanSetor`. Tanggal transaksi tidak berubah kecuali `tanggal` dikirim.
- `lunas: false`: perilaku lama, dan `akun_id` dikosongkan.

`PUT /split/{id}`:
- Transaksi masuk peserta lunas memakai `peserta.akun_id || body.akunTerimaId` (bukan selalu `body.akunTerimaId`). Peserta yang tidak memilih akun tetap ikut akun penerima baru, seperti sekarang.
- Peserta yang berubah jadi "saya" → `akun_id` dikosongkan bersama transaksinya.
- Error akun milik peserta dipetakan ke `peserta.{i}.akun`, bukan `akunTerimaId`.

Respons, tiap `peserta[]` ditambah:
- `akunId: string | null`, `akunNama: string | null` = akun efektif uang masuk (`akun_id || akun_terima_id`) **hanya** kalau `lunas && !saya`; selain itu `null`.

### Web
`SplitDetailPage.tsx`: saat mencentang lunas, pilih akun (default akun penerima split); peserta lunas menampilkan "Lunas · Cash"; bisa ganti akun tanpa membatalkan lunas.

## Dokumentasi
- `src/lib/apiKatalog.ts`, `docs/SAKU_API_SPEC.md` (bagian split), dan spec split bill: field `porsi`, `akunId` di lunas, field baru respons, error baru.

## Tes (tests/split.test.ts)
- POST tanpa `porsi` → `porsi: null`, nominal sama seperti sebelumnya.
- POST dengan porsi → nominal benar, `porsi` kembali sejajar dengan ID peserta.
- Σ porsi ≠ qty, panjang beda, nilai 0 → 400 `items.{i}.porsi`.
- PUT mempertahankan / mengganti / menghapus porsi.
- Lunas tanpa `akunId` → masuk ke akun penerima, `akunId` respons = akun penerima.
- Lunas dengan `akunId` Cash → transaksi masuk di Cash, respons `akunNama` Cash.
- Lunas lagi dengan akun lain → transaksi yang sama pindah akun (ID tetap), tidak dobel.
- Lunas lagi dengan akun sama / tanpa akun → no-op.
- `akunId` tidak aktif / tidak dipilih → 400 `errors.akunId`.
- Batal lunas → `akun_id` kosong, transaksi terhapus.
- PUT split ganti `akunTerimaId`: peserta ber-akun sendiri tetap di akunnya, peserta tanpa akun pindah.
- Data lama (kolom kosong) → respons sama seperti sebelumnya.

## Aturan
- Jangan ubah perilaku Trip (`/trip`); di luar cakupan.
- Satu operasi tulis = satu `simpanSetor` (atomik), seperti kode sekarang.
- Jangan commit `.env` / kredensial. Jangan commit atau deploy tanpa konfirmasi pemilik repo.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
- Setelah selesai: laporkan file yang diubah, nama migrasi, dan contoh request/response untuk kedua fitur.
