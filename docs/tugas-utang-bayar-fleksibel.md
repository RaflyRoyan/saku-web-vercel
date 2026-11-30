# Tugas: Bayar cicilan utang dengan nominal bebas (lebih bayar & bayar sebagian)

Status: **backend selesai** (30 Nov 2026). Halaman web Utang belum ada, dirancang terpisah. Rencana awal: backend + web dulu; mobile menyusul lewat `docs/prompt-mobile-utang-bayar.md`
(ditulis setelah backend selesai).

## Konteks

Sekarang `POST /utang/cicilan/{id}/bayar` hanya menerima `{akunId, tanggal?}` dan selalu mencatat `pokok + bunga` cicilan
sesuai jadwal. Satu baris `UtangCicilan` = satu pembayaran (`transaksi_pokok_id`, `transaksi_bunga_id`), jadi tidak bisa
menampung bayar sebagian. Pengguna ingin membayar berapa pun:

- **Lebih dari tagihan cicilan**: kelebihan memotong **pokok** cicilan berikutnya (lalu berikutnya lagi bila masih
  bersisa). **Bunga tetap sesuai jadwal**: cicilan yang pokoknya habis terpotong tetap menagih bunganya di jatuh temponya.
- **Kurang dari tagihan cicilan**: dicatat sebagai **bayar sebagian**. Cicilan tetap belum lunas (status `sebagian`), sisa
  tagihannya tetap ditagih, dan tetap `terlambat` bila lewat jatuh tempo.

Keputusan pemilik produk (2026-11-30): bunga tetap sesuai jadwal; lebih bayar memotong cicilan berikutnya (bukan
memendekkan tenor dari belakang); bayar kurang diterima sebagai bayar sebagian; model data = **tabel pembayaran terpisah**.

## Model data (Postgres, migrasi baru di `supabase/migrations/` + `server/db/schema.ts`)

**`UtangPembayaran`** (tabel `utang_pembayaran`, baru): `id, user_id, utang_id, jenis` (`cicilan|bebas|lunasi`)`,
tanggal, akun_id, nominal, pokok, bunga` (jumlah alokasi)`, transaksi_pokok_id, transaksi_bunga_id` + audit.
Satu pembayaran = paling banyak **satu** transaksi pokok + **satu** transaksi bunga (jumlah dari semua alokasinya).

**`UtangPembayaranAlokasi`** (tabel `utang_pembayaran_alokasi`, baru): `id, user_id, pembayaran_id, cicilan_id, pokok,
bunga` + audit. Mencatat persis bagian pembayaran yang masuk ke tiap cicilan, supaya status tidak bergantung pada
"memutar ulang" urutan pembayaran.

**`UtangCicilan`** menjadi jadwal saja: `id, user_id, utang_id, no_urut, jatuh_tempo, pokok` (pokok jadwal, tidak berubah)`,
bunga` (bunga yang ditagih; `lunasi` menurunkannya ke 0 untuk cicilan mendatang, batal mengembalikan)`, bunga_jadwal`.
Kolom `status, tanggal_bayar, akun_id, transaksi_pokok_id, transaksi_bunga_id` dihapus setelah migrasi data.
Pembayaran bebas (tenor 0) tidak lagi berupa baris `UtangCicilan`: cukup `UtangPembayaran` `jenis = bebas` tanpa alokasi.

### Migrasi data

1. Tiap `UtangCicilan` berstatus `lunas` dengan `jatuh_tempo` terisi → satu `UtangPembayaran` (`jenis = cicilan`,
   `nominal = pokok + bunga`, tanggal/akun/transaksi dipindah) + satu alokasi (`pokok`, `bunga` = nilai baris itu).
   Cicilan yang dulu dilunasi dipercepat ikut cara ini; `bunga`-nya (0) sudah tersimpan di baris cicilan.
2. Baris pembayaran bebas (`jatuh_tempo` kosong) → `UtangPembayaran` `jenis = bebas`, lalu barisnya dihapus.
3. Urutan pembayaran lama = urutan `no_urut`; `created_at` pembayaran = `created_at` baris asal.
4. Migrasi idempoten dan diuji pada salinan data production sebelum dijalankan.

## Turunan (tidak disimpan)

Per cicilan: `terbayarPokok = Σ alokasi.pokok`, `terbayarBunga = Σ alokasi.bunga`,
`sisaTagihan = (pokok − terbayarPokok) + (bunga − terbayarBunga)`.

- `status`: `lunas` bila `sisaTagihan = 0`; `sebagian` bila ada yang terbayar; selain itu `menunggu`.
- `tanggalBayar`: tanggal pembayaran yang membuatnya lunas (null bila belum).
- **Cicilan berjalan** = cicilan pertama (urut `no_urut`) yang belum lunas.

Per utang: `sisa = pokok utang − Σ terbayarPokok` (bercicilan) atau `− Σ pembayaran bebas` (tenor 0).
`lunas` bila semua cicilan lunas (tenor 0: `sisa = 0`); `terlambat` bila ada cicilan belum lunas dengan
`jatuh_tempo < hari ini (WIB)`; selain itu `aktif`. `cicilanLunas` = jumlah cicilan berstatus `lunas`.

## Alokasi satu pembayaran bercicilan (fungsi murni, mis. `alokasiBayar` di `utang-hitung.ts`)

Masukan: cicilan beserta terbayarnya, `nominal`. Urutan:

1. Cicilan berjalan: bayar **sisa bunga dulu**, lalu sisa pokok.
2. Bila masih bersisa: potong **pokok saja** cicilan sesudahnya, urut `no_urut`. Bunga cicilan itu tidak disentuh.
3. Hasil: daftar alokasi `{cicilanId, pokok, bunga}` dengan `Σ = nominal`.

Contoh (flat, pokok 200.000 + bunga 12.000 per cicilan):
- Bayar 312.000 di cicilan 2 → cicilan 2 lunas (bunga 12.000, pokok 200.000); cicilan 3 pokok terbayar 100.000,
  sisa tagihan 112.000 (pokok 100.000 + bunga 12.000), status `sebagian`.
- Bayar 50.000 di cicilan 2 → bunga 12.000 + pokok 38.000; sisa tagihan cicilan 2 = 162.000, status `sebagian`.

## Aturan

- **Nominal**: bilangan bulat > 0. Bila tidak dikirim, = `sisaTagihan` cicilan berjalan (perilaku lama tetap jalan).
- **Batas atas**: `nominal ≤ sisaTagihan berjalan + Σ sisa pokok cicilan sesudahnya` (422, `errors.nominal`).
  Bila nominal menutup **seluruh** sisa pokok sementara masih ada cicilan sesudahnya, tolak 422 dengan pesan
  "Untuk melunasi semuanya, pakai Lunasi." (supaya tidak tersisa cicilan yang hanya berisi bunga tanpa pokok).
- Hanya cicilan berjalan yang bisa dibayar (409 "Bayar cicilan ke-n dulu.", seperti sekarang).
- Tanggal bayar tidak boleh sebelum tanggal utang (400, seperti sekarang) **dan tidak boleh sebelum tanggal pembayaran
  terakhir** (400), supaya urutan pembayaran = urutan tanggal.
- Transaksi: satu `UTANG_BAYAR`/`PIUTANG_TERIMA` senilai `Σ alokasi.pokok`, satu `BUNGA_*` bila `Σ alokasi.bunga > 0`.
  Deskripsi menyebut cicilan yang tersentuh, mis. "Bayar utang Budi (cicilan 2–3/6)". Semua dalam satu `store.batch`
  bersama hitung ulang setor tabungan periode terdampak (pola `simpanPembayaran`).
- **Batalkan**: hanya pembayaran terakhir (urut `created_at`; 409 bila bukan). Hapus pembayaran, alokasinya, dan
  transaksinya. Bila `jenis = lunasi`, kembalikan `bunga = bunga_jadwal` pada cicilan yang bunganya diturunkan.
- **Lunasi dipercepat**: satu `UtangPembayaran` `jenis = lunasi` dengan alokasi ke semua cicilan belum lunas: seluruh sisa
  pokok, sisa bunga hanya untuk cicilan `jatuh_tempo ≤ tanggal`; cicilan mendatang `bunga = 0`. Satu transaksi pokok +
  satu transaksi bunga (dulu satu per cicilan).
- **Bayar bebas** (tenor 0): tetap `0 < nominal ≤ sisa`, sekarang menyimpan `UtangPembayaran` `jenis = bebas`.
- **Edit / hapus utang**: "sudah ada pembayaran" = ada baris `UtangPembayaran`. Aturan 409 lainnya tetap.
- Isolasi `user_id` untuk kedua tabel baru; ID milik pengguna lain → 404.

## Endpoint

| Method & path | Perubahan |
|---|---|
| `POST /utang/cicilan/{id}/bayar` | body `{akunId, tanggal?, nominal?}`; respons detail utang (+ `peringatan[]`) |
| `POST /utang/cicilan/{id}/pratinjau-bayar` | **baru**, body `{nominal}`; tanpa menyimpan; `{alokasi[], cicilan[]}` hasil seandainya dibayar, error sama dengan bayar |
| `DELETE /utang/pembayaran/{id}` | **baru**, batalkan pembayaran terakhir; menggantikan `DELETE /utang/cicilan/{id}/bayar` (hapus endpoint lama setelah web & mobile pindah, atau jadikan alias "batalkan pembayaran terakhir yang menyentuh cicilan ini") |
| `POST /utang/{id}/bayar` | tetap (tenor 0) |
| `POST /utang/{id}/lunasi` | tetap, isi sesuai aturan baru |
| `GET /utang/{id}` | `cicilan[]` + `terbayarPokok, terbayarBunga, sisaTagihan`, `status` `menunggu|sebagian|lunas`, `tanggalBayar`; hapus `akunId` per cicilan. Field baru `pembayaran[]`: `{id, jenis, tanggal, akunId, nominal, pokok, bunga, bisaDibatalkan, alokasi: [{cicilanId, noUrut, pokok, bunga}]}` urut terlama → terbaru |
| `GET /utang`, `GET /utang/pengingat`, `GET /dashboard` | bentuk tetap; nominal pengingat = `sisaTagihan` cicilan berjalan |

`total` cicilan (`pokok + bunga`) tetap dikirim (= tagihan jadwal setelah `lunasi`).

## Yang ikut diubah

- `server/services/utang.ts`: `sisaUtang`, `statusUtang`, `jatuhTempoTerdekat`, `itemManual`, `cicilanDto`, `detailUtang`.
- `server/services/utang-gabungan.ts`: pengingat (cicilan berjalan & `sisaTagihan`).
- `server/routes/utang.ts`: bayar, batal, bayar bebas, lunasi, edit/hapus.
- `src/lib/apiKatalog.ts` grup "Utang & Piutang", `docs/SAKU_API_SPEC.md` §15.1/15.4/15.5/15.6.
- **Web**: sheet bayar cicilan dapat input nominal (default sisa tagihan) + pratinjau; tabel jadwal menampilkan status
  `sebagian` dan sisa tagihan; daftar pembayaran dengan tombol batal di baris terakhir.

## Skenario uji tambahan (`tests/utang-bayar.test.ts`)

| # | Skenario | Hasil |
|---|---|---|
| U10 | Bayar = tagihan | Sama dengan perilaku lama (dua transaksi, cicilan `lunas`) |
| U11 | Lebih bayar | Cicilan berjalan lunas; kelebihan masuk pokok cicilan berikutnya; bunganya tetap ditagih |
| U12 | Lebih bayar melewati beberapa cicilan | Alokasi berurutan; satu transaksi pokok + satu bunga |
| U13 | Bayar sebagian | Bunga dulu, lalu pokok; status `sebagian`; lewat jatuh tempo → utang `terlambat` |
| U14 | Dua kali bayar sebagian lalu lunas | `tanggalBayar` = tanggal pembayaran kedua |
| U15 | Nominal melebihi batas / menutup semua pokok sebelum cicilan terakhir | 422 `errors.nominal` |
| U16 | Batal pembayaran lebih bayar | Potongan di cicilan berikutnya kembali; bukan pembayaran terakhir → 409 |
| U17 | Lunasi setelah lebih bayar & sebagian | Sisa pokok tepat; bunga mendatang 0; batal mengembalikan `bunga_jadwal` |
| U18 | Tanggal sebelum pembayaran terakhir | 400 |
| U19 | Pratinjau | Hasil sama dengan bayar, tidak menyimpan |
| U20 | Migrasi data lama | Detail utang sebelum dan sesudah migrasi identik (sisa, status, cicilan lunas, transaksi) |
