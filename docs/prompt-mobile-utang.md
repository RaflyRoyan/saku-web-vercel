# Tugas: Fitur "Utang & Piutang" di app mobile Saku (Flutter)

## Konteks
Pengguna bisa mencatat **utang** (saya berutang) dan **piutang** (orang berutang ke saya), dengan opsi cicilan
terjadwal dan bunga otomatis (flat atau anuitas). Satu daftar menampilkan semuanya, termasuk tagihan yang sudah ada
di fitur lain: split bill, tagihan QRIS, dan saran transfer Trip. Item dari fitur lain hanya ditampilkan (read-only);
untuk mengubahnya, arahkan ke layar fitur asalnya.

Backend sudah selesai dan ada di `main` (tabel sudah dimigrasi di Supabase production). Kerjakan sisi mobile saja dan
**jangan ubah backend**. Kalau menemukan perilaku API yang janggal, catat di laporan akhir, jangan ditambal di mobile.

## Lokasi API
- **Base URL production**: `https://saku-web-one.vercel.app/api`. Semua endpoint ada di bawah `/utang`.
- **Kode backend** ada di repo web `RaflyRoyan/saku-web-vercel` (branch `main`):
  - `server/routes/utang.ts`: semua endpoint `/api/utang`;
  - `server/services/utang.ts`: validasi body (zod), DTO, status turunan;
  - `server/services/utang-hitung.ts`: rumus jadwal (fungsi murni);
  - `server/services/utang-gabungan.ts`: daftar gabungan, ringkasan, pengingat;
  - `docs/SAKU_API_SPEC.md` bagian **§15 Utang & Piutang**: model, aturan, skenario U1–U15;
  - `tests/utang.test.ts`, `tests/utang-bayar.test.ts`, `tests/utang-daftar.test.ts`: acuan perilaku API;
  - `src/lib/apiKatalog.ts` (grup "Utang & Piutang"): field dan contoh body tiap endpoint.
- **Dokumentasi interaktif**: aplikasi web → Lainnya → Dokumentasi API → grup **"Utang & Piutang"**.

## Stack: Flutter
- Sebelum menulis kode, baca `pubspec.yaml` dan modul **Split Bill** serta **Trip**. Ikuti persis pola yang sama:
  state management dan routing (jangan ganti), HTTP client beserta cookie `saku_token` dan header
  `X-Requested-With: saku`, penanganan error ProblemDetails, widget umum (chip picker, money input, dialog konfirmasi,
  snackbar), dan struktur folder (model / repository / screen).
- Jangan menambah dependency baru kalau yang setara sudah ada. Tanya dulu sebelum menambah package.
- Format uang: `NumberFormat.currency(locale: 'id_ID', symbol: 'Rp ', decimalDigits: 0)`.
- Tanggal API selalu string `yyyy-MM-dd`. Jangan diubah ke UTC saat dikirim.
- Angka dari API bisa `int` atau `double`. Parse dengan `(json['x'] as num).toInt()`.
- Nilai `bungaBps` adalah persen per tahun × 100 (12% = 1200). Tampilkan ke pengguna sebagai persen, kirim sebagai bps.

## Aturan umum
- Semua teks UI dan pesan error dalam Bahasa Indonesia.
- Auth sama seperti endpoint lain: cookie `saku_token`. POST/PUT/DELETE wajib header `X-Requested-With: saku`.
- Error API berbentuk ProblemDetails: `{ "title": string, "errors"?: { [field]: string[] } }`.

  | Status | Tindakan di app |
  |---|---|
  | 400 | Validasi field: tampilkan `errors[field][0]` di bawah field terkait |
  | 401 | Kembali ke login |
  | 404 | Data tidak ada |
  | 409 / 422 | Tampilkan `title` di snackbar. Khusus 422 pada bayar bebas, `errors.nominal` juga ada |
  | 502 | "Gagal mengakses penyimpanan data." |

  Catatan: validasi field (termasuk tanggal bayar sebelum tanggal utang dan kategori sistem di `/transaksi`) memakai
  **400**, bukan 422.
- Semua hitungan (jadwal, sisa, status, ringkasan) **dihitung server**. Mobile hanya menampilkan. Pratinjau jadwal di
  form diambil dari `POST /utang/pratinjau-jadwal`, jangan port rumusnya ke Dart.
- **Cegah kirim ganda**: nonaktifkan tombol bayar / lunasi / simpan selama request berjalan. Server belum menjaga dua
  request bersamaan untuk cicilan yang sama; kalau terkirim dua kali bersamaan, akun terpotong dua kali. Retry setelah
  request pertama selesai aman (dijawab 409).
- Setelah mutasi apa pun di Utang, refresh juga: daftar utang, dashboard, transaksi, saldo akun, dan ringkasan periode.
  Pembayaran dan catat awal membuat transaksi.

## Endpoint

| Method | Path | Body | Respons |
|---|---|---|---|
| GET | `/utang?arah=&status=&sumber=` | – | `{ ringkasan, items: ItemUtang[] }` |
| GET | `/utang/pengingat?tanggal=` | – | `PengingatUtang[]` |
| POST | `/utang/pratinjau-jadwal` | `PratinjauInput` | `{ cicilan: [{noUrut, jatuhTempo, pokok, bunga, total}], totalPokok, totalBunga, totalBayar }` |
| POST | `/utang` | `UtangInput` | 201 `DetailUtang` + `peringatan: string[]` |
| GET | `/utang/{id}` | – | `DetailUtang` |
| PUT | `/utang/{id}` | `UtangInput` + `aktif` | `DetailUtang` + `peringatan: string[]` |
| DELETE | `/utang/{id}` | – | 204 |
| POST | `/utang/cicilan/{cid}/bayar` | `{ akunId, tanggal? }` | 201 `DetailUtang` + `peringatan: string[]` |
| DELETE | `/utang/cicilan/{cid}/bayar` | – | `DetailUtang` |
| POST | `/utang/{id}/bayar` | `{ nominal, akunId, tanggal? }` | 201 `DetailUtang` + `peringatan: string[]` |
| POST | `/utang/{id}/lunasi` | `{ akunId, tanggal? }` | `DetailUtang` + `peringatan: string[]` |
| GET | `/dashboard` | – | field lama + `utang: RingkasanUtang` |

Endpoint lain yang dipakai: akun (yang aktif dan dipilih pengguna) dari endpoint master yang sudah dipakai Split Bill.
Kategori tidak perlu dipilih untuk utang.

### Bentuk data
```text
RingkasanUtang = { totalUtang, totalPiutang, jumlahJatuhTempo, jumlahTerlambat }

ItemUtang = {
  id,                       // manual: id utang. split: id peserta. qris: id tagihan. trip: "tripId:idPesertaLawan"
  sumber: "manual" | "split" | "qris" | "trip",
  arah: "utang" | "piutang",
  pihak, keterangan,
  pokok, terbayar, sisa,
  jatuhTempo: string | null,   // terdekat yang belum dibayar
  status: "aktif" | "terlambat" | "lunas",
  tenorBulan, cicilanLunas, cicilanTotal,
  aktif: boolean,              // false = diarsipkan (hanya manual)
  rujukan: { tipe: "manual" | "split" | "qris" | "trip", id }   // id sumber aslinya
}

DetailUtang = ItemUtang + {
  tanggal, metodeBunga: "tanpa" | "flat" | "anuitas", bungaBps, tglJatuhTempo | null,
  jatuhTempoManual | null,     // jatuh tempo utang tanpa cicilan
  ingatkanHMin, catatSaldo, akunId | null, transaksiId | null,
  cicilan: Cicilan[]
}
Cicilan = { id, noUrut, jatuhTempo | null, pokok, bunga, bungaJadwal, total, status: "menunggu" | "lunas",
            tanggalBayar | null, akunId | null }
// Utang tanpa cicilan (tenorBulan = 0): "cicilan" hanya berisi pembayaran bebas (status lunas, jatuhTempo null, bunga 0).

PengingatUtang = { utangId, cicilanId | null, jatuhTempo, status: "akan_datang" | "hari_ini" | "terlambat",
                   sisaHari, nominal, utang: ItemUtang }

PratinjauInput = { pokok, tanggal?, metodeBunga?, bungaBps?, tenorBulan?, tglJatuhTempo? }
UtangInput = {
  arah, pihak (maks 50), pokok (int > 0),
  akunId?,            // wajib bila catatSaldo = true
  catatSaldo?,        // default true
  tanggal?,           // default hari ini
  metodeBunga?,       // default "tanpa"
  bungaBps?, tenorBulan?, tglJatuhTempo?,
  jatuhTempo?,        // hanya untuk tenorBulan = 0, boleh kosong
  ingatkanHMin?,      // 0–15, default 3
  keterangan?,        // maks 200
  aktif?              // default true
}
```

## Aturan bisnis yang memengaruhi UI
- **Validasi form** (server tetap penentu, tampilkan juga di klien):
  - `metodeBunga` flat/anuitas → `bungaBps > 0` dan `tenorBulan > 0`.
  - `tenorBulan > 0` → `tglJatuhTempo` 1–31 wajib.
  - `catatSaldo = true` → akun wajib dipilih.
  - `pokok` bilangan bulat > 0.
- **Catat saldo**: bila aktif, pokok langsung menambah (utang) atau mengurangi (piutang) saldo akun. Itu bukan
  pemasukan/pengeluaran dan tidak masuk statistik. Jelaskan di form lewat teks bantuan.
- **Jadwal**: cicilan ke-1 jatuh tempo di bulan berikutnya dari `tanggal`. Jadwal dihitung sekali saat dibuat.
- **Bayar cicilan**: wajib berurutan. Tombol bayar hanya aktif pada cicilan `menunggu` dengan `noUrut` terkecil.
  Satu aksi membuat transaksi pokok dan (bila bunga > 0) transaksi bunga.
- **Batalkan pembayaran**: hanya pembayaran terakhir (cicilan lunas dengan `noUrut` terbesar; untuk pembayaran bebas,
  barisnya dihapus). Tampilkan aksi hanya pada baris itu, dengan dialog konfirmasi.
- **Bayar bebas**: hanya utang `tenorBulan = 0`. `0 < nominal ≤ sisa`.
- **Lunasi dipercepat**: semua cicilan menunggu jadi lunas. Bunga hanya dibayar untuk cicilan yang sudah jatuh tempo
  pada tanggal pelunasan, sisanya 0. Tampilkan dialog konfirmasi yang menyebut hal ini.
- **Edit**: `pihak, keterangan, jatuhTempo, ingatkanHMin, aktif` selalu boleh. Field lain (`arah, pokok, tanggal, akunId,
  metodeBunga, bungaBps, tenorBulan, tglJatuhTempo, catatSaldo`) hanya sebelum ada pembayaran. Setelah ada
  pembayaran, kunci field itu di form (read-only) dan jelaskan alasannya. `PUT` mengganti seluruh data, jadi **kirim
  semua field** dari form (jangan hanya yang berubah).
- **Hapus**: hanya bila belum ada pembayaran (409 kalau ada). Sarankan "Arsipkan" (`aktif = false`) sebagai gantinya.
- **Arsip**: `aktif = false` disembunyikan dari daftar default, ringkasan, dashboard, dan pengingat. Tampil dengan
  filter status "Semua".
- **Item non-manual** (split, QRIS, trip): read-only. Jangan panggil `/utang/{id}` untuk id mereka (404). Ketuk item =
  buka layar fitur asal lewat `rujukan` (`split` → detail split, `qris` → daftar tagihan QRIS, `trip` → detail trip).
  Item hilang dari daftar otomatis setelah lunas di fitur asalnya.
- **Kategori sistem baru** muncul di `GET /kategori` dan di `kodeSistem` transaksi:
  `UTANG_TERIMA`, `UTANG_BAYAR`, `PIUTANG_BERI`, `PIUTANG_TERIMA`, `BUNGA_UTANG`, `BUNGA_PIUTANG`.
  - Jangan tampilkan di pilihan kategori form transaksi (sudah disembunyikan bila memakai `untukInput=true`, ikuti
    pola yang ada untuk kategori sistem lain).
  - Transaksi dengan kode ini **tidak bisa diubah/dihapus** lewat `/transaksi` (409): tampilkan seperti transaksi
    tabungan/split, dengan keterangan "Ubah lewat menu Utang". Label tetap boleh diubah.
  - Tambahkan nilai enum baru ini ke model `kodeSistem` agar parsing tidak gagal.
- **Ringkasan periode**: `perAkun` punya dua field baru `utangMasuk` dan `utangKeluar`. Saldo akhir sudah
  memperhitungkannya. Tambahkan field ini di model (nilai default 0) dan, bila layar akun menampilkan rincian
  ("Ditabung", dll.), tampilkan baris "Pinjaman masuk" / "Pinjaman keluar" bila tidak nol.
- **Peringatan** (`peringatan[]`): non-blocking, tampilkan di snackbar setelah sukses (mis. "Saldo BCA menjadi minus ...").

## Layar yang dibuat
1. **Daftar Utang & Piutang** (menu baru, mis. di tab Lainnya)
   - Kartu ringkasan: total utang, total piutang, jumlah jatuh tempo, jumlah terlambat.
   - Filter: arah (Semua / Utang / Piutang), status (Aktif / Terlambat / Lunas / Semua), sumber (opsional).
   - Item: pihak, keterangan, sisa, jatuh tempo, badge status (terlambat = merah), progres cicilan bila ada, label sumber.
   - FAB "Catat utang". Pull-to-refresh. Tampilan kosong yang ramah.
2. **Form catat / ubah utang**
   - Pilihan arah (utang / piutang), pihak, pokok, tanggal, akun, switch "Catat ke saldo akun".
   - Bagian bunga & cicilan: metode, bunga (% per tahun), tenor, tanggal jatuh tempo tiap bulan. Untuk utang tanpa
     cicilan: jatuh tempo opsional.
   - Pengingat (H-min), keterangan.
   - **Pratinjau jadwal** langsung di form (panggil `pratinjau-jadwal` dengan debounce): tabel cicilan, total bunga,
     total bayar.
   - Mode ubah: field terkunci setelah ada pembayaran; switch arsip.
3. **Detail utang**
   - Header: pihak, arah, pokok, terbayar, sisa, status.
   - Daftar cicilan dengan status. Aksi per baris: "Bayar" (cicilan berikutnya), "Batalkan" (pembayaran terakhir).
   - Tombol: "Bayar" (bebas, bila tenor 0), "Lunasi sekarang", "Ubah", "Hapus".
   - Dialog bayar: pilih akun dan tanggal (default hari ini).
4. **Dashboard**: kartu kecil utang/piutang memakai blok `utang` dari `GET /dashboard`, ketuk → daftar. Tampilkan
   `jumlahTerlambat > 0` sebagai peringatan.
5. **Pengingat**: gabungkan `GET /utang/pengingat` ke daftar pengingat yang sudah ada (langganan). Item terlambat
   diberi tanda. Jangan tambah notifikasi push kecuali app sudah punya mekanisme itu untuk langganan; kalau ada, ikuti
   pola yang sama.

## Pengujian
- Unit test model/parsing: `ItemUtang`, `DetailUtang` (termasuk `jatuhTempo`/`tglJatuhTempo` null), `kodeSistem` baru,
  `RingkasanAkun` dengan field baru.
- Widget test minimal: form (validasi bunga/tenor/akun), detail (aksi bayar hanya di cicilan berikutnya, batal hanya di
  pembayaran terakhir), daftar (filter dan badge terlambat).
- Uji manual terhadap production memakai akun uji, urutan: buat utang flat 6 bulan → pratinjau cocok dengan jadwal
  tersimpan → bayar cicilan 1 (cek 2 transaksi muncul di Riwayat dan terkunci) → batalkan → lunasi dipercepat →
  arsipkan. Cek juga item split/QRIS/trip tampil di daftar dan hilang setelah lunas.
- `flutter analyze` dan `flutter test` harus bersih sebelum selesai.

## Di luar cakupan
Notifikasi push baru, denda keterlambatan, bunga berjalan untuk utang tanpa tenor, bayar sebagian di luar jadwal untuk
utang bercicilan, sinkronisasi offline, perubahan backend, dan port rumus jadwal ke Dart.

## Cara kerja
1. Baca modul Split Bill dan Trip di app ini, lalu `docs/SAKU_API_SPEC.md` §15 di repo web.
2. Kerjakan bertahap: model & repository → daftar → form + pratinjau → detail & pembayaran → dashboard & pengingat →
   penyesuaian model transaksi/ringkasan. Satu commit kecil per tahap.
3. Kalau instruksi ini bertentangan dengan kode yang ada atau ada hal ambigu, **berhenti dan laporkan**. Jangan menebak.
4. Jangan commit kredensial atau file `.env`.

## Laporan akhir
Ringkas: apa yang selesai, deviasi beserta alasannya, hasil `flutter analyze` / `flutter test`, perilaku API yang
janggal, dan hal terkait yang ditemukan tetapi tidak dikerjakan.
