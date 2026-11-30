# Tugas: Fitur "Trip & Patungan" di app mobile Saku (Flutter)

## Konteks
Fitur ini adalah split bill dengan banyak pembayar. Dalam satu trip, beberapa orang membayar duluan (nota berbeda),
dan tiap item nota hanya ditanggung orang yang memakainya. App menghitung siapa harus transfer ke siapa dengan
jumlah transfer paling sedikit.

Backend sudah selesai dan sudah jalan di production. Kerjakan sisi mobile saja dan **jangan ubah backend**.
Fitur Trip adalah "saudara" fitur **Split Bill**: ikuti pola Split Bill yang sudah ada di app ini.

## Lokasi API
- **Base URL production**: `https://saku-web-one.vercel.app/api`. Semua endpoint Trip ada di bawah `/trip`.
- **Kode backend** ada di repo web `RaflyRoyan/saku-web-vercel` (branch `main`):
  - `server/routes/trip.ts`: semua endpoint `/api/trip`, didaftarkan di `server/app.ts`;
  - `server/services/trip.ts`: validasi body (zod), rumus bagian nota, saldo, dan saran transfer;
  - `server/db/schema.ts` dan `supabase/migrations/20261115000000_trip.sql`: tabel `trip`, `trip_peserta`,
    `trip_nota`, `trip_item`, `trip_bayar` (sudah dimigrasi di Supabase production);
  - `tests/trip.test.ts`: skenario uji yang menjadi acuan perilaku API;
  - `src/hooks/useTrip.ts` dan `src/pages/Trip*.tsx`: implementasi web, boleh dijadikan referensi tampilan dan alur.
- **Dokumentasi interaktif**: buka aplikasi web → Lainnya → Dokumentasi API → grup **"Trip"**. Halaman itu berisi
  field, contoh body, dan respons tiap endpoint.

## Stack: Flutter
- Sebelum menulis kode, baca `pubspec.yaml` dan modul Split Bill. Ikuti persis pola yang sama:
  - state management dan routing (dipakai apa adanya, jangan ganti),
  - HTTP client beserta cookie `saku_token` dan header `X-Requested-With: saku`,
  - penanganan error ProblemDetails,
  - widget umum (chip picker, money input, dialog konfirmasi, snackbar),
  - struktur folder (model / repository / screen).
- Jangan menambah dependency baru kalau yang setara sudah ada. Tanya dulu sebelum menambah package.
  - Share teks: pakai `share_plus` kalau sudah terpasang.
  - Kalau belum: `Clipboard.setData`, lalu snackbar "Ringkasan disalin, tempel di grup WhatsApp".
- Format uang: `NumberFormat.currency(locale: 'id_ID', symbol: 'Rp ', decimalDigits: 0)`.
- Tanggal API selalu string `yyyy-MM-dd`. Jangan diubah ke UTC saat dikirim.
- Angka dari API bisa `int` atau `double`. Parse dengan `(json['x'] as num).toInt()`.

## Aturan umum
- Semua teks UI dan pesan error dalam Bahasa Indonesia.
- Auth sama seperti endpoint lain: cookie `saku_token`. POST/PUT/DELETE wajib header `X-Requested-With: saku`.
- Error API berbentuk ProblemDetails: `{ "title": string, "errors"?: { [field]: string[] } }`.

  | Status | Tindakan di app |
  |---|---|
  | 400 | Validasi: tampilkan `errors[field][0]` di bawah field terkait |
  | 401 | Kembali ke login |
  | 404 | Data tidak ada |
  | 409 / 422 | Tampilkan `title` di snackbar |
  | 502 | "Gagal mengakses penyimpanan data." |

- Semua hitungan (bagian, saldo, saran transfer) **dihitung server**. Mobile hanya menampilkan.
  Pratinjau di form nota boleh dihitung lokal dengan rumus di bawah, tapi setelah simpan pakai respons server.
- Setelah mutasi apa pun di Trip, refresh juga data transaksi, saldo akun, ringkasan, dan dashboard.
  Nota dan pelunasan bisa membuat transaksi.

## Endpoint

| Method | Path | Body | Respons |
|---|---|---|---|
| GET | `/trip` | – | `TripRingkas[]` (urut tanggal terbaru) |
| GET | `/trip/{id}` | – | `Trip` |
| POST | `/trip` | `TripInput` | 201 `Trip` |
| PUT | `/trip/{id}` | `TripInput` | `Trip` |
| DELETE | `/trip/{id}` | – | 204 |
| POST | `/trip/{id}/nota` | `NotaInput` | 201 `Trip` + `peringatan: string[]` |
| PUT | `/trip/{id}/nota/{nid}` | `NotaInput` | `Trip` + `peringatan: string[]` |
| DELETE | `/trip/{id}/nota/{nid}` | – | `Trip` |
| POST | `/trip/{id}/bayar` | `{ dariId, keId, nominal, tanggal? }` | 201 `Trip` + `peringatan: string[]` |
| DELETE | `/trip/{id}/bayar/{bid}` | – | `Trip` |

Endpoint lain yang dipakai:
- **Autocomplete nama peserta**: `GET /split/nama` → `string[]`.
- **Akun & kategori**: endpoint master yang sudah dipakai Split Bill.
  - Akun: yang aktif dan dipilih pengguna.
  - Kategori: `tipe = "keluar"`, aktif, tanpa `kodeSistem`.

### Bentuk data
```text
TripRingkas = { id, nama, tanggal, total, jumlahPeserta, jumlahNota, belumLunas: { jumlah, nominal } }

Trip = {
  id, nama, tanggal, akunId, akunNama, kategoriId, kategoriNama,
  total,                         // Σ total semua nota
  peserta: [{ id, nama, saya, dibayar, bagian, dikirim, diterima,
              sisa }],           // + = masih harus MENERIMA, − = masih harus TRANSFER, 0 = impas
  nota: [{ id, nama, tanggal, pembayarId, akunId?, akunNama?, kategoriId?, kategoriNama?,
           subtotal, pajak, servis, diskon, total, transaksiId?,
           items: [{ id, nama, qty, harga /* harga total baris */, peserta: [idPeserta] }],
           bagian: { idPeserta: nominal } }],          // yang 0 tidak dikirim
  bayar: [{ id, dariId, keId, nominal, tanggal, transaksiId? }],   // pelunasan yang sudah dicatat
  saran: [{ dariId, keId, nominal }],                  // transfer yang masih perlu dilakukan
  belumLunas: { jumlah, nominal }
}

TripInput = { nama (≤60), tanggal?, akunId, kategoriId,
              peserta: [{ id?, nama (≤40), saya }] }   // ≥2 orang, tepat 1 saya:true
NotaInput = { nama (≤60), tanggal?, pembayarId, akunId?, kategoriId?,
              pajak, servis, diskon,                   // rupiah bulat ≥0, default 0
              items: [{ nama (≤80), qty (≥1), harga (>0), peserta: [idPeserta] (≥1) }] }  // 1–200 item
```
Field bertanda `?` boleh `null` atau tidak dikirim.

### Model Dart
- Model: `TripRingkas`, `Trip`, `TripPeserta`, `TripNota`, `TripItem`, `TripBayar`, `TripTransfer`.
  Semuanya immutable, `fromJson` manual atau mengikuti generator yang dipakai repo.
- Input: `TripInput` dan `NotaInput` dengan `toJson()`. Field opsional yang null **tidak ikut dikirim**.
  Ini penting untuk `akunId`/`kategoriId` saat pembayar bukan "saya".
- `TripNota.bagian` = `Map<String, int>`.

### Repository
`TripRepository` berisi:
- `list()`, `get(id)`
- `create(TripInput)`, `update(id, TripInput)`, `delete(id)`
- `addNota(tripId, NotaInput)`, `updateNota(tripId, notaId, NotaInput)`, `deleteNota(tripId, notaId)`
- `bayar(tripId, TripTransfer)`, `batalBayar(tripId, bayarId)`

Mutasi nota dan bayar mengembalikan `Trip` plus `List<String> peringatan`.

## Aturan bisnis
Aturan ini sudah ditegakkan server. UI harus selaras.

**Akun & kategori nota**
- `akunId` + `kategoriId` di `NotaInput` **wajib hanya jika pembayar = peserta `saya`**.
- Kalau pembayarnya orang lain, jangan kirim keduanya dan sembunyikan pemilihnya di form.

**Pencatatan keuangan** (dilakukan otomatis oleh server; cukup dijelaskan di UI)

| Kejadian | Transaksi yang dibuat server |
|---|---|
| Nota dibayar "saya" | Pengeluaran sebesar **total** nota dari akun nota |
| Pelunasan teman → saya | Pemasukan kategori "Patungan" ke akun trip |
| Pelunasan saya → teman | Pengeluaran kategori trip dari akun trip |
| Nota dibayar teman, atau pelunasan antar-teman | Tidak ada transaksi |

Transaksi dari trip tidak bisa diedit atau dihapus dari layar transaksi (server membalas 409). Tampilkan `title`.

**Ubah trip (PUT)**
- Peserta lama dicocokkan lewat `id`, jadi **kirim `id` untuk peserta lama**.
- Peserta yang sudah dipakai di nota atau pelunasan tidak bisa dihapus (422). Tandai di UI sebagai tidak bisa
  dihapus: peserta dengan `dibayar`, `bagian`, `dikirim`, atau `diterima` ≠ 0.
- Peserta "saya" tidak bisa dipindah setelah ada nota (422).

**Catat pelunasan (POST bayar)**
- Nominal harus ≤ sisa utang pengirim **dan** ≤ sisa piutang penerima; kalau tidak, 422. Ini juga menolak
  ketukan ganda.
- Tetap nonaktifkan tombol selama request berjalan.

**Peringatan**: `peringatan[]` di respons (saldo minus atau anggaran terlewati) ditampilkan sebagai snackbar
peringatan.

### Rumus pratinjau bagian satu nota (harus sama dengan server)
Taruh di fungsi murni `hitungBagianNota(...)` di file tersendiri, tanpa import Flutter, supaya bisa di-unit-test.
1. Untuk tiap item: `harga / jumlah pemakai` ditambahkan ke porsi tiap pemakai.
2. `subtotal = Σ harga`, `total = subtotal + pajak + servis − diskon`, `faktor = total / subtotal`.
3. `bagian[i] = round(porsi[i] × faktor)`. Selisih `total − Σ bagian` ditambahkan ke **pembayar** nota.

## Layar

### 1. Daftar Trip
- Menu "Trip & Patungan" ditaruh di samping Split Bill.
- Tiap item menampilkan nama dan `tanggal · N orang · N nota · total`.
- Badge:
  - "N transfer" (kuning) kalau `belumLunas.jumlah > 0`,
  - "Impas" (hijau) kalau 0,
  - tanpa badge kalau belum ada nota.
- Teks saat kosong: "Belum ada trip. Catat nota dari beberapa pembayar, Saku hitung siapa transfer ke siapa."
- Tombol "Trip baru".

### 2. Form Trip (buat & ubah)
- Nama, tanggal (default hari ini).
- Peserta berupa chip. Default "Saya" (kamu). Nama baru bisa ditambah dengan autocomplete.
- Pilihan akun, dengan label "Akun untuk terima & kirim pelunasan".
- Pilihan kategori, dengan keterangan "Dipakai saat kamu mentransfer bagianmu ke teman yang sudah membayar duluan."
- Setelah membuat trip, buka Detail Trip.

### 3. Detail Trip

**Header**
- Nama, tanggal, total, tombol ubah, tombol hapus.
- Hapus memakai konfirmasi: "Semua nota, pelunasan, dan transaksi yang dibuat trip ini ikut terhapus."

**Belum ada nota**: tampilkan empty state dan tombol "Tambah nota".

**Siapa transfer ke siapa** (`saran`)
- Tiap baris: "Dari → Ke", nominal, dan tombol **Lunas**. Tombol ini memanggil POST bayar dengan nilai dari
  saran itu.
- Nama "saya" diberi "(kamu)". Warnanya merah kalau saya pengirim, hijau kalau saya penerima.
- Kalau `saran` kosong: "Semua sudah impas."
- Catatan di bawahnya: "Tandai lunas setelah uang benar-benar ditransfer. Yang melibatkanmu tercatat sebagai
  pemasukan atau pengeluaran di {akunNama}."
- Tombol **Bagikan** membagikan teks dengan format di bawah. Kalau `saran` kosong, ganti bagian Transfer
  dengan "Semua sudah impas.".
  ```
  *{nama trip}*
  Total Rp … · N orang

  Bagian tiap orang:
  • {nama}: Rp {bagian} (bayar duluan Rp {dibayar})

  Transfer:
  • {dari} → {ke}: Rp {nominal}
  ```

**Per orang**
- Tiap orang: nama dan "Bayar Rp X · bagian Rp Y".
- Status dari `sisa`: "terima Rp …" (hijau), "kurang Rp …" (merah), atau "impas".

**Sudah lunas** (`bayar`, hanya tampil kalau ada isinya)
- Tiap baris: "Dari → Ke", nominal, tanggal, dan tombol **Batal** (DELETE bayar).

**Nota (N)**
- Tiap nota: nama, `tanggal · dibayar {nama} · N item · bagianmu Rp …`, dan total.
- Tap nota membuka Form Nota dalam mode ubah.
- Tombol "+ Nota".

### 4. Form Nota (buat & ubah)

**Isian utama**
- Nama nota, tanggal.
- "Siapa yang bayar?" berupa chip peserta. Default: saya.
- Kalau pembayarnya saya, tampilkan pilihan akun (default akun trip) dan kategori (default kategori trip).

**Daftar item**
- Tiap item berisi:
  - nama, qty, harga total,
  - chip peserta pemakai (default semua), dengan tombol "Semua" / "Kosongkan",
  - tombol hapus item.
- Tombol "Tambah item".
- Input pajak, servis, diskon.

**Pratinjau**: kotak berisi subtotal, "Bagian {nama}" untuk setiap bagian > 0, dan total.

**Mode ubah**
- Ada tombol hapus nota dengan konfirmasi.
- Kalau nota dibayar saya, teks konfirmasinya "Transaksi pengeluaran Rp … ikut terhapus."

**Error 400**: `items.{i}.peserta`, `items.{i}.harga`, `pembayarId`, `akunId`, `kategoriId`, dan `diskon`
ditampilkan di field terkait.

## Kriteria selesai
- `flutter analyze` bersih, `dart format` sudah diterapkan, dan `flutter test` lulus.
- Unit test `hitungBagianNota`:
  - 3 orang, 100.000 dibagi rata, pembayar orang ke-2 → bagian `[33333, 33334, 33333]`.
  - Item 30.000 milik A dan 30.000 milik B, pajak 6.000 → masing-masing 33.000.
- Unit test parsing `Trip.fromJson` memakai contoh respons di bawah sebagai fixture.
- Widget test Detail Trip:
  - saran transfer tampil dengan nama dan nominal yang benar,
  - tombol Lunas memanggil `bayar()` dengan `dariId`/`keId`/`nominal` dari saran,
  - tombol nonaktif selama request berjalan.
- Skenario manual ke API. Hasilnya harus sama dengan server:
  - **Trip**: 5 peserta (Saya, Najib, Ria, Andi, Budi).
  - **Nota 1** dibayar Saya: Villa 100.000 (semua), Makan 50.000 (Najib, Ria, Andi, Budi).
  - **Nota 2** dibayar Najib: Bensin 40.000 (Saya, Najib).
  - **Nota 3** dibayar Ria: Tiket qty 2, 70.000 (Ria, Andi).
  - **Hasil yang diharapkan**:
    - sisa per orang: Saya +110.000, Najib −12.500, Ria +2.500, Andi −67.500, Budi −32.500;
    - saran transfer: Andi→Saya 67.500, Budi→Saya 32.500, Najib→Saya 10.000, Najib→Ria 2.500;
    - setelah "Lunas" Andi→Saya: saran tinggal 3, Andi "impas", dan muncul pemasukan Patungan 67.500.
- Error 400, 409, dan 422 tampil dengan teks `title`/`errors` dari server.
- Tombol nonaktif saat request berjalan dan saat offline.
- Jangan commit kredensial.
- Laporkan file yang diubah serta hasil `flutter analyze` dan `flutter test`.

### Contoh respons `GET /api/trip/{id}` (dipotong, untuk fixture)
```json
{
  "id": "TP-ac2fmoob", "nama": "Liburan ke X", "tanggal": "2026-11-15",
  "akunId": "AK-umuvmrtr", "akunNama": "GoPay", "kategoriId": "KT-qyossm75", "kategoriNama": "Liburan",
  "total": 260000,
  "peserta": [
    { "id": "TE-1", "nama": "Saya", "saya": true, "dibayar": 150000, "bagian": 40000, "dikirim": 0, "diterima": 0, "sisa": 110000 },
    { "id": "TE-2", "nama": "Najib", "saya": false, "dibayar": 40000, "bagian": 52500, "dikirim": 0, "diterima": 0, "sisa": -12500 }
  ],
  "nota": [
    { "id": "TN-1", "nama": "Bensin", "tanggal": "2026-11-15", "pembayarId": "TE-2",
      "akunId": null, "akunNama": null, "kategoriId": null, "kategoriNama": null,
      "subtotal": 40000, "pajak": 0, "servis": 0, "diskon": 0, "total": 40000, "transaksiId": null,
      "items": [ { "id": "TI-1", "nama": "Bensin", "qty": 1, "harga": 40000, "peserta": ["TE-1", "TE-2"] } ],
      "bagian": { "TE-1": 20000, "TE-2": 20000 } }
  ],
  "bayar": [ { "id": "TY-1", "dariId": "TE-4", "keId": "TE-1", "nominal": 67500, "tanggal": "2026-11-15", "transaksiId": "TR-abc" } ],
  "saran": [ { "dariId": "TE-2", "keId": "TE-1", "nominal": 10000 } ],
  "belumLunas": { "jumlah": 1, "nominal": 10000 }
}
```
