# Prompt mobile: daftar akun sendiri dari layar Login

Repo: D:\flutterApps\SakuMobile. Backend: `docs/tugas-daftar-akun.md` di repo ini (saku-web-vercel). Baca kontraknya dulu.
Baca juga `CLAUDE.md` mobile, `lib/screens/login_screen.dart`, `lib/state/app_scope.dart` (`SessionController.setup`/`login`), `lib/api/saku_api.dart` (`perluSetup`, `setup`), dan `test/fake_server.dart`.

## Syarat utama: aplikasi tetap jalan sebelum dan sesudah backend di-deploy
- `GET /auth/status` lama hanya punya `perluSetup`. Field yang tidak ada dibaca `bolehDaftar = false`, `perluKodeUndangan = false`. Hasilnya tombol daftar tidak tampil, dan login maupun setup tetap seperti sekarang.
- Jangan ubah alur login dan setup admin yang ada.

## Kontrak yang dipakai
- `GET /auth/status`:
  - mengembalikan `{ perluSetup, bolehDaftar, perluKodeUndangan }`;
  - semua field selain `perluSetup` opsional.
- `POST /auth/daftar`:
  - body `{ username, password, nama, kodeUndangan? }`;
  - sukses: `201 { pengguna, expiresAt }` dan cookie `saku_token`, sama persis dengan `/auth/setup`;
  - 403: pendaftaran ditutup;
  - 409: belum setup;
  - 429: batas percobaan;
  - 400/422: error per field (`username`, `password`, `nama`, `kodeUndangan`).

## Yang dikerjakan
1. **Model dan API:**
   - `StatusAuth { perluSetup, bolehDaftar, perluKodeUndangan }` di `models.dart`;
   - `SakuApi.statusAuth()`;
   - `perluSetup()` dipertahankan sebagai pembungkus supaya pemanggil lama tidak rusak;
   - `SakuApi.daftar(username:, password:, nama:, kodeUndangan:)` mengirim `kodeUndangan` hanya kalau diisi (pakai `'kodeUndangan': ?kode`).
2. **Session:** `SessionController.daftar(...)` sama seperti `setup` (simpan cookie, set pengguna, sinkronkan pengingat), lalu masuk Home.
3. **Layar Login:**
   - tampilkan link "Belum punya akun? Buat akun" hanya kalau `bolehDaftar`;
   - mode daftar ada di layar yang sama (seperti mode Setup Admin) atau route baru `Routes.daftar`, pilih yang lebih sederhana;
   - field: Nama, Username, Password, Ulangi password, dan Kode undangan (hanya kalau `perluKodeUndangan`);
   - tombol `BusyButton('Buat akun')`.
4. **Validasi lokal (sama dengan server):**
   - username 3–30 karakter `[a-z0-9._]`, dikirim dengan `trim().toLowerCase()`;
   - password minimal 8 karakter, berisi huruf dan angka;
   - ulangi password harus sama;
   - nama wajib, maksimal 50 karakter.
   Error dari server (`ApiException.errors`) dipetakan ke field-nya. Untuk 403, 409, dan 429 tampilkan `title` dari server.
5. **Setelah daftar**, pengguna baru belum punya akun yang dipilih. Pastikan Beranda punya ajakan yang jelas ke Pengaturan → Akun saya, dan cek apa yang tampil kalau belum ada periode aktif. Kalau sudah ada, cukup pastikan layar itu tidak error. Kalau belum ada, laporkan dulu, jangan buat sendiri.
6. **Fake server:**
   - `/auth/status` bisa diatur (`bolehDaftar`, `perluKodeUndangan`);
   - `POST /auth/daftar` men-set cookie dan meniru semua error di atas.
7. **Tes:**
   - server lama (status tanpa field baru): link daftar tidak tampil;
   - daftar sukses: masuk Home, dan body berisi username lowercase tanpa `kodeUndangan`;
   - kode undangan wajib tampil dan terkirim;
   - error `username` dipakai tampil di bawah field;
   - 429 dan 403 menampilkan pesan server;
   - password tidak sama ditolak lokal tanpa request;
   - dobel tap hanya mengirim satu request;
   - tambahkan layar daftar ke tes "Every screen builds" kalau dibuat sebagai route baru.
8. Perbarui `CLAUDE.md` mobile, bagian Architecture/Auth.

## Aturan
- Jangan ubah backend. Perilaku API yang aneh dilaporkan di laporan akhir.
- Tanpa dependency baru. Jangan jalankan `dart format`.
- Jangan commit atau push tanpa konfirmasi saya.
- Footer commit: `Co-Authored-By: WOZCODE <contact@withwoz.com>`.
- Kalau ada yang bertentangan atau ambigu, berhenti dan laporkan.
- Selesai kalau `flutter analyze` bersih dan `flutter test` hijau. Laporkan apa yang belum diuji manual di HP.
