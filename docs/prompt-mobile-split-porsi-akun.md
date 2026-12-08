# Prompt mobile: split bill — porsi per orang & akun bayar per orang

Repo mobile: D:\flutterApps\SakuMobile (Flutter). Kontrak API ada di `D:\code\saku-web-vercel\docs\tugas-split-porsi-akun.md` — baca dulu, itu sumber kebenaran. Baca juga `CLAUDE.md` mobile (bagian Split bill & QRIS), `lib/api/models.dart` (`SplitItem`, `SplitPeserta`, `SplitInput`), `lib/split/split_hitung.dart`, `lib/screens/split_form_screen.dart`, `lib/screens/split_detail_screen.dart`, `lib/split/kartu_tagihan.dart`, `test/fake_server.dart`, `test/split_hitung_test.dart`.

## Fitur 1: porsi per orang
- Model:
  - `SplitItem.porsi`: `List<int>?` (null = bagi rata), sejajar dengan `peserta`.
  - `SplitInput.items` ditambah `porsi` (`List<int>?`). Kirim key `porsi` **hanya** kalau tidak null.
- `split_hitung.dart`: `hitungBagian` menerima porsi per item, rumus sama persis dengan server (`harga * w / Σw`, pembulatan JS `Math.round`, sisa ke "saya"). Salin kasus angka dari `tests/split-hitung.test.ts` web ke `test/split_hitung_test.dart`.
- Form item (`split_form_screen.dart`):
  - Default tetap pilih orang = bagi rata (tanpa porsi).
  - Kalau qty > 1 dan orang yang dipilih ≥ 1, ada tombol "Atur jumlah per orang". Di mode itu tiap orang terpilih punya stepper −/+ (min 1). Orang yang tidak dipilih tidak punya porsi.
  - Tampilkan status di bawahnya: "5 dari 5 dibagi" atau "sisa 1 belum dibagi" / "kelebihan 1". Simpan diblok (pesan di item, bukan toast) sampai Σ porsi = qty.
  - Mengubah qty atau orang di mode porsi: sesuaikan porsi, jangan diam-diam balik ke bagi rata.
  - Tombol "Bagi rata" mengembalikan ke mode lama.
  - Pratinjau bagian per orang memakai porsi.
  - Buka split lama untuk diedit: item dengan `porsi != null` langsung masuk mode porsi.
- Rincian (`split_detail_screen.dart`) dan kartu bagikan (`kartu_tagihan.dart`): item berporsi menampilkan "Saya 1 · Najib 2 · Bimo 2".
- Error server `items.{i}.porsi` dipetakan ke item itu.

## Fitur 2: akun bayar per orang
- Model `SplitPeserta`: `akunId`, `akunNama` (`String?`).
- API: `setLunas(id, pid, lunas, {tanggal, akunId})` — kirim `akunId` hanya kalau dipilih.
- Rincian split:
  - Mencentang lunas membuka sheet "Dibayar lewat" (pakai `pickOne` / pola yang sudah ada): daftar akun aktif milik pengguna, default = akun penerima split, tombol "Tandai lunas".
  - Baris peserta lunas: "Lunas · Cash". Tap → sheet yang sama untuk ganti akun (memanggil endpoint lunas lagi dengan `akunId` baru) atau batalkan lunas.
  - Total "uang masuk" tetap dari nominal peserta lunas.
  - Satu aksi lunas sekali jalan (tombol diblok saat request berjalan).
  - `errors.akunId` / title server ditampilkan di sheet, sheet tidak tertutup.
- Form split: label "Terima di" diganti jadi "Default terima di" (akun penerima tetap wajib).

## Server lama
Server lama mengabaikan field yang tidak dikenal (zod strip), jadi `porsi`/`akunId` bisa hilang diam-diam:
- Setelah simpan split yang mengirim porsi: kalau respons item tidak punya key `porsi` sama sekali → tampilkan peringatan "Server belum mendukung porsi per orang, bagian dibagi rata." (pakai `showPeringatan`).
- Setelah lunas dengan `akunId`: kalau respons peserta tidak punya key `akunId` → peringatan "Server belum mendukung akun per orang, uang masuk ke akun penerima split."
- Respons lama tanpa field baru tetap terbaca (null).

## Tes
- `test/fake_server.dart`: `/split` menyimpan dan mengembalikan `porsi`, menghitung nominal dengan porsi, `PUT …/lunas` menerima `akunId` (ganti akun tanpa dobel transaksi), validasi Σ porsi = qty → 400 `items.{i}.porsi`.
- Unit: kasus porsi di `split_hitung_test.dart`.
- Widget:
  - 5 Es Teh @5.000, Saya 1 / Najib 2 / Bimo 2 → pratinjau 5.000 / 10.000 / 10.000, body berisi `porsi: [1,2,2]`;
  - sisa belum dibagi → tidak ada request;
  - bagi rata → body tanpa key `porsi`;
  - lunas pilih Cash → body `akunId`, baris "Lunas · Cash";
  - ganti akun; respons server lama → peringatan.
- Tambahkan route/sheet baru ke tes "Every screen builds" kalau ada.
- `flutter analyze` bersih, `flutter test` lulus.

## Aturan
- Jangan ubah backend; laporkan kalau perilaku API beda dari dokumen tugas.
- Jangan pecah item jadi beberapa baris untuk meniru porsi.
- Jangan jalankan `dart format`. Jangan tambah dependency tanpa tanya.
- Update `CLAUDE.md` mobile (bagian Split bill).
- Jangan commit atau push tanpa konfirmasi.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
