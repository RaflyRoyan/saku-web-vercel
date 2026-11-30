# Tugas: Fitur "Target Tabungan" di app mobile Saku (Flutter)

## Konteks
Pengguna bisa membuat **target tabungan** (mis. "Liburan Rp12.000.000 sebelum Maret 2027") pada satu akun tabungan.
Satu akun boleh punya banyak target. Setiap setor atau tarik tabungan bisa diarahkan ke satu target. Uang yang tidak
diarahkan ke target mana pun disebut **belum dialokasikan**. Setor otomatis saat tutup periode juga masuk ke "belum
dialokasikan"; pengguna memindahkannya ke target lewat aksi "Pindahkan ke target".

Backend sudah selesai dan ada di `main` (tabel sudah dimigrasi di Supabase production). Kerjakan sisi mobile saja dan
**jangan ubah backend**. Kalau menemukan perilaku API yang janggal, catat di laporan akhir, jangan ditambal di mobile.

## Lokasi API
- **Base URL production**: `https://saku-web-one.vercel.app/api`.
- **Kode backend** ada di repo web `RaflyRoyan/saku-web-vercel` (branch `main`):
  - `server/routes/target-tabungan.ts`: endpoint `/api/target-tabungan`;
  - `server/routes/tabungan.ts`: setor, tarik, hapus, dan `PUT /tabungan/{id}/target`;
  - `server/services/target-tabungan.ts`: rumus progres, status, saran setor (fungsi murni) dan aturan validasi target;
  - `docs/SAKU_API_SPEC.md` bagian **§16 Target Tabungan**: model, rumus, aturan;
  - `tests/target-tabungan.test.ts`, `tests/target-tabungan-gerak.test.ts`, `tests/target-tabungan-hitung.test.ts`: acuan perilaku;
  - `src/lib/apiKatalog.ts` (grup "Target Tabungan" dan grup "Tabungan"): field dan contoh body.
- **Dokumentasi interaktif**: aplikasi web → Lainnya → Dokumentasi API → grup **"Target Tabungan"** dan **"Tabungan"**.

## Stack: Flutter
- Sebelum menulis kode, baca `pubspec.yaml` dan modul **Tabungan** yang sudah ada, lalu **Utang** (bila sudah dikerjakan)
  atau **Split Bill**. Ikuti persis pola yang sama: state management dan routing (jangan ganti), HTTP client beserta
  cookie `saku_token` dan header `X-Requested-With: saku`, penanganan error ProblemDetails, widget umum (chip picker,
  money input, dialog konfirmasi, snackbar), dan struktur folder (model / repository / screen).
- Jangan menambah dependency baru kalau yang setara sudah ada. Tanya dulu sebelum menambah package.
- Format uang: `NumberFormat.currency(locale: 'id_ID', symbol: 'Rp ', decimalDigits: 0)`.
- Tanggal API selalu string `yyyy-MM-dd`. Jangan diubah ke UTC saat dikirim.
- Angka dari API bisa `int` atau `double`. Parse dengan `(json['x'] as num).toInt()`.

## Aturan umum
- Semua teks UI dan pesan error dalam Bahasa Indonesia.
- Auth sama seperti endpoint lain: cookie `saku_token`. POST/PUT/DELETE wajib header `X-Requested-With: saku`.
- Error API berbentuk ProblemDetails: `{ "title": string, "errors"?: { [field]: string[] } }`.

  | Status | Tindakan di app |
  |---|---|
  | 400 | Validasi field: tampilkan `errors[field][0]` di bawah field terkait (`nama`, `nominalTarget`, `tenggat`, `akunId`, `targetId`) |
  | 401 | Kembali ke login |
  | 404 | Data tidak ada |
  | 409 / 422 | Tampilkan `title` di snackbar |
  | 502 | "Gagal mengakses penyimpanan data." |

  Validasi field memakai **400**, bukan 422. Aturan bisnis (saldo kurang, target arsip, pemindahan membuat nilai
  negatif) memakai **422**. Hapus target yang sudah dipakai memakai **409**.
- Semua hitungan (terkumpul, persen, status, saran setor per bulan, belum dialokasikan) **dihitung server**. Mobile
  hanya menampilkan. Jangan port rumusnya ke Dart.
- **Cegah kirim ganda**: nonaktifkan tombol simpan / setor / tarik / pindah selama request berjalan. Server belum
  menjaga dua request bersamaan.
- Setelah mutasi apa pun di Target Tabungan, refresh juga: daftar target, layar Tabungan (`GET /tabungan`), dashboard,
  dan (untuk setor/tarik) transaksi, saldo akun, dan ringkasan periode.

## Endpoint

| Method | Path | Body | Respons |
|---|---|---|---|
| GET | `/target-tabungan?status=` | – | `Target[]` (`status` = `aktif` default / `semua`) |
| GET | `/target-tabungan/{id}` | – | `Target` (termasuk yang diarsipkan) |
| POST | `/target-tabungan` | `{ nama, nominalTarget, akunId, tenggat? }` | 201 `Target` |
| PUT | `/target-tabungan/{id}` | `{ nama, nominalTarget, tenggat?, aktif }` | `Target` |
| DELETE | `/target-tabungan/{id}` | – | 204 |
| POST | `/tabungan/setor` | `{ akunId, nominal, tanggal?, keterangan?, targetId? }` | 201 `{ id, saldoTabunganAkun, transaksi }` |
| POST | `/tabungan/tarik` | `{ akunId, nominal, tanggal?, keterangan?, targetId? }` | 201 `{ id, saldoTabunganAkun, transaksi }` |
| PUT | `/tabungan/{id}/target` | `{ targetId: string \| null }` | `{ id, targetId \| null, targetNama }` |
| GET | `/tabungan` | – | `{ total, perAkun[], riwayat[] }` (ada field baru, lihat bawah) |
| GET | `/dashboard` | – | field lama + `targetTabungan: RingkasanTarget` |

Akun (yang aktif dan dipilih pengguna) diambil dari endpoint master yang sudah dipakai layar Tabungan.

### Bentuk data
```text
Target = {
  id, nama, nominalTarget, tenggat: string | null, akunId, akunNama, aktif: boolean,
  terkumpul,                // bisa NEGATIF, lihat aturan
  persen,                   // dibulatkan, boleh > 100
  status: "berjalan" | "tercapai" | "lewat_tenggat",
  sisaBulan: int | null,    // null bila tanpa tenggat
  sarankanPerBulan          // 0 bila tercapai atau tanpa tenggat
}

RingkasanTarget = { aktif, tercapai, totalTarget, totalTerkumpul }   // hanya target aktif

GET /tabungan:
  perAkun[] = { akunId, nama, setor, tarik, saldo, belumDialokasikan }   // belumDialokasikan BARU
  riwayat[] = { ...field lama, targetId: string | null, targetNama: string }   // targetId/targetNama BARU
```

## Aturan bisnis yang memengaruhi UI
- **Buat target**: `nama` 1–100 karakter, `nominalTarget` bilangan bulat > 0, `akunId` wajib (akun aktif yang dipilih
  pengguna), `tenggat` opsional dan harus tanggal kalender yang valid (`2026-02-30` ditolak 400). `akunId` **tidak bisa
  diubah** setelah dibuat.
- **Ubah target**: `PUT` mengganti seluruh isi, jadi **kirim semua field** dari form: `nama`, `nominalTarget`,
  `tenggat`, dan `aktif`. Kalau `aktif` tidak dikirim, server menganggap `true` dan **mengaktifkan kembali** target
  yang diarsipkan. Selalu kirim nilai `aktif` yang sebenarnya.
- **Arsip**: `aktif = false`. Target arsip hilang dari daftar default dan dashboard, dan tidak bisa menerima
  setor/tarik/pemindahan (422). Tampil dengan filter "Semua" dan lewat `GET /target-tabungan/{id}`.
  Uang di target arsip tetap tersimpan di sana. Kalau `terkumpul > 0`, beri peringatan sebelum mengarsipkan: uang itu
  baru bisa ditarik setelah target diaktifkan lagi atau barisnya dipindahkan.
- **Hapus target**: hanya bila belum ada setor/tarik terkait (409 kalau ada, pesan: arsipkan saja). Tawarkan
  "Arsipkan" sebagai ganti.
- **Setor ke target**: `targetId` opsional. Target harus di akun yang sama dengan `akunId` (400 kalau beda) dan aktif
  (422 kalau arsip). Kirim `targetId: null` atau tanpa field = tidak diarahkan ke target (boleh keduanya).
- **Tarik dari target**: `nominal` tidak boleh melebihi `terkumpul` target (422).
- **Tarik tanpa target**: pada akun yang punya target aktif (atau target arsip yang masih bersaldo), `nominal` tidak
  boleh melebihi `belumDialokasikan` akun itu (422). Pada akun tanpa target, perilakunya sama seperti sebelumnya
  (hanya dibatasi saldo tabungan akun). Di form tarik, saat tidak memilih target, tampilkan batas
  `belumDialokasikan`; saat memilih target, tampilkan batas `terkumpul` target.
- **Pindahkan ke target** (`PUT /tabungan/{id}/target`): mengarahkan satu baris riwayat (setor tutup periode, setor
  langsung, atau tarik, di periode mana pun) ke target lain, atau melepasnya dengan `targetId: null`. Ditolak 422 bila
  membuat `terkumpul` target atau `belumDialokasikan` akun menjadi negatif dan lebih buruk dari sebelumnya.
  Tampilkan aksi ini di riwayat tabungan.
- **`terkumpul` bisa negatif**: terjadi bila pengeluaran periode lama diedit sehingga setor tutup periode turun di
  bawah jumlah yang sudah ditarik dari target itu. Tampilkan apa adanya (jangan di-clamp ke 0) dan beri teks bantuan
  "Saldo target terkoreksi karena perubahan transaksi periode lalu". `persen` tetap 0. Dashboard `totalTerkumpul`
  memakai angka yang sama dengan jumlah `terkumpul` di daftar.
- **Hapus setor/tarik** (`DELETE /tabungan/{id}`, aturan lama: hanya tarik atau setor langsung di periode aktif): kini
  bisa 422 bila penghapusan membuat target atau `belumDialokasikan` negatif dan lebih buruk. Tampilkan `title`.
- **Status dan saran**: `tercapai` = `terkumpul` ≥ `nominalTarget`. `lewat_tenggat` = belum tercapai dan tenggat
  sudah lewat (badge merah). `sarankanPerBulan` ditampilkan sebagai "Saran setor per bulan" bila > 0.
- **Klien lama**: setor/tarik tanpa `targetId` tetap berjalan. Setor tanpa target menambah `belumDialokasikan`.
- **Peringatan lain**: tidak ada `peringatan[]` di endpoint target. Pesan sukses setor/tarik sama seperti sebelumnya.

## Layar yang dibuat / diubah
1. **Daftar Target Tabungan** (menu baru, mis. di layar Tabungan atau tab Lainnya)
   - Kartu target: nama, akun, progres bar (`persen`, dibatasi 100 untuk bar), `terkumpul` / `nominalTarget`, tenggat,
     badge status (tercapai = hijau, lewat tenggat = merah), saran setor per bulan.
   - Filter Aktif / Semua. FAB "Buat target". Pull-to-refresh. Tampilan kosong yang ramah.
2. **Form buat / ubah target**: nama, nominal target, akun (terkunci saat ubah), tenggat opsional (date picker),
   switch arsip (hanya mode ubah). Peringatan arsip bila `terkumpul > 0`.
3. **Detail target**: header progres, saran setor, tombol "Setor ke target" dan "Tarik dari target" (form setor/tarik
   dengan `targetId` terisi dan terkunci), riwayat setor/tarik yang ber-`targetId` itu (filter dari `GET /tabungan`),
   tombol Ubah / Arsipkan / Hapus.
4. **Layar Tabungan yang sudah ada**
   - Per akun: tampilkan `belumDialokasikan` ("Belum dialokasikan: Rp …") di samping saldo.
   - Form setor dan tarik: tambahkan pilihan target (opsional, hanya target aktif di akun yang dipilih; default
     "Tanpa target"). Untuk tarik, tampilkan batas sesuai aturan di atas.
   - Riwayat: tampilkan `targetNama` bila ada, dan aksi "Pindahkan ke target" (dialog pilih target atau "Lepas dari
     target").
5. **Dashboard**: kartu kecil target tabungan memakai `targetTabungan` (jumlah aktif, jumlah tercapai, total
   terkumpul / total target). Ketuk → daftar target. Sembunyikan kartu bila `aktif == 0`.

## Pengujian
- Unit test model/parsing: `Target` (termasuk `tenggat` dan `sisaBulan` null, `terkumpul` negatif), `RingkasanTarget`,
  `perAkun` dengan `belumDialokasikan`, `riwayat` dengan `targetId` null.
- Widget test minimal: form target (validasi nama/nominal/tenggat), form tarik (batas berubah menurut target dipilih),
  kartu target (badge status, bar progres dibatasi 100).
- Uji manual terhadap production memakai akun uji, urutan: buat target di akun tabungan → setor langsung ke target →
  cek `terkumpul` dan `belumDialokasikan` → tarik melebihi `terkumpul` (harus 422) → setor tanpa target → tarik tanpa
  target melebihi `belumDialokasikan` (422) → pindahkan baris riwayat ke target → arsipkan → coba setor ke target arsip
  (422) → aktifkan lagi.
- `flutter analyze` dan `flutter test` harus bersih sebelum selesai.

## Di luar cakupan
Notifikasi push pengingat target, setor otomatis ke target, ekspor atau laporan, perubahan backend, dan port rumus ke
Dart.

## Cara kerja
1. Baca modul Tabungan di app ini, lalu `docs/SAKU_API_SPEC.md` §16 di repo web.
2. Kerjakan bertahap: model & repository → daftar target → form + detail → perubahan layar Tabungan (setor/tarik/
   riwayat/pindah) → dashboard. Satu commit kecil per tahap.
3. Kalau instruksi ini bertentangan dengan kode yang ada atau ada hal ambigu, **berhenti dan laporkan**. Jangan menebak.
4. Jangan commit kredensial atau file `.env`.

## Laporan akhir
Ringkas: apa yang selesai, deviasi beserta alasannya, hasil `flutter analyze` / `flutter test`, perilaku API yang
janggal, dan hal terkait yang ditemukan tetapi tidak dikerjakan.
