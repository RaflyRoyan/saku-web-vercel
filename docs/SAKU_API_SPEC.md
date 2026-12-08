# Saku API: Spesifikasi Implementasi

> **Untuk Claude Code.** Dokumen ini adalah sumber kebenaran untuk membangun backend **Saku**.
> Kerjakan bertahap sesuai [§14 Milestone](#14-milestone-pengerjaan). Setelah setiap milestone, jalankan `dotnet build` dan `dotnet test`.
> Kalau ada yang ambigu, **tanyakan ke user dulu**, jangan berasumsi.
> Bahasa: identifier kode boleh Inggris atau Indonesia, tapi **pesan error ke user wajib Bahasa Indonesia**.
> **Catatan:** bagian Google Sheets (§5, §8) sudah usang; penyimpanan sekarang Postgres (lihat `CLAUDE.md` dan `docs/02-pekerjaan-dan-tampilan.md` §2). Fitur Utang & Piutang ada di [§15](#15-utang--piutang).

---

## 1. Ringkasan

Saku adalah aplikasi pencatatan keuangan pribadi **multi-pengguna** (data terpisah per pengguna).

```
Flutter (HP) ──HTTPS + Bearer JWT──▶ Saku API (.NET 8, Render free, Docker) ──Service Account──▶ Google Sheets
```

Konsep inti:

| Konsep | Arti |
|---|---|
| **Akun** | Tempat penyimpanan uang: `bank` / `ewallet` / `cash` |
| **Periode** | Rentang dari satu kali "Mulai Periode Baru" sampai yang berikutnya (biasanya gajian ke gajian). Dimulai manual. Hanya **1 periode aktif** per pengguna. |
| **Saldo awal** | Modal setiap akun di awal periode. **Gaji masuk lewat sini**, bukan transaksi. Akun yang tidak diisi = 0. |
| **Transaksi** | `keluar` (pengeluaran), `masuk` (pemasukan tambahan selain gaji), `transfer` (pindah antar akun sendiri, opsional `biaya_admin`) |
| **Sisa** | Saldo akhir setiap akun saat periode ditutup. Otomatis dicatat ke Tabungan sebagai `setor`. Boleh minus. |
| **Tabungan** | Σ setor + Σ simpan − Σ tarik. **Tarik** otomatis membuat transaksi `masuk` kategori `TARIK_TABUNGAN` di periode aktif. **Setor langsung** (§7.6a) membuat transaksi `keluar` kategori `SETOR_TABUNGAN`. |
| **Berulang** | Langganan dengan pengingat H-n dan konfirmasi manual (bisa juga dilewati) |

---

## 2. Stack & package

| Kebutuhan | Pilihan |
|---|---|
| Runtime | .NET 8, ASP.NET Core **Minimal API** |
| Google Sheets | `Google.Apis.Sheets.v4` (Service Account, scope `https://www.googleapis.com/auth/spreadsheets`) |
| Auth | `Microsoft.AspNetCore.Authentication.JwtBearer` 8.x |
| Hash password | `System.Security.Cryptography.Rfc2898DeriveBytes.Pbkdf2` (bawaan .NET), **tanpa** package tambahan |
| Cache | `IMemoryCache` |
| Test | xUnit + `Microsoft.AspNetCore.Mvc.Testing` |
| Deploy | Docker (`mcr.microsoft.com/dotnet/aspnet:8.0-alpine`) di Render free, region Singapore |

Membuat credential Google:

```csharp
// Google.Apis.Auth versi baru:
var credential = CredentialFactory.FromJson<ServiceAccountCredential>(json)
    .ToGoogleCredential()
    .CreateScoped(SheetsService.Scope.Spreadsheets);
// Kalau CredentialFactory belum ada di versi yang terpasang: GoogleCredential.FromJson(json).CreateScoped(...)
```

---

## 3. Struktur proyek

```
saku/
├── api/
│   ├── Saku.Api/
│   │   ├── Program.cs                  # DI, auth, middleware, map endpoint
│   │   ├── Config/SakuOptions.cs
│   │   ├── Sheets/
│   │   │   ├── ISheetStore.cs          # abstraksi baca/tulis baris
│   │   │   ├── GoogleSheetStore.cs     # implementasi Google Sheets API
│   │   │   ├── InMemorySheetStore.cs   # untuk dev lokal & test (SHEETS_MODE=memory)
│   │   │   └── SheetSchema.cs          # nama sheet + urutan kolom (§5)
│   │   ├── Domain/                     # record/entity per sheet + enum
│   │   ├── Repositories/               # 1 repository per sheet, mapping baris ⇄ entity
│   │   ├── Services/                   # logika bisnis (§7–§9)
│   │   ├── Endpoints/                  # 1 file per grup endpoint (§10)
│   │   ├── Auth/                       # JWT, hash password, lockout
│   │   └── Common/                     # IdGenerator, Clock (WIB), ProblemDetails helper
│   ├── Saku.Api.Tests/
│   └── Dockerfile
├── render.yaml
└── template/Saku_Template.xlsx
```

---

## 4. Konfigurasi (environment variable)

| Nama | Wajib | Keterangan |
|---|---|---|
| `SPREADSHEET_ID` | ✅ (kecuali mode memory) | ID dari URL spreadsheet |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | ✅ (kecuali mode memory) | Isi file key JSON. Terima **JSON mentah atau base64** (deteksi: diawali `{` → mentah) |
| `JWT_SECRET` | ✅ | Minimal 32 karakter acak |
| `JWT_EXPIRE_DAYS` | | Default `30` |
| `SHEETS_MODE` | | `google` (default) / `memory` |
| `PORT` | | Diisi Render. Default lokal `5080`. `UseUrls($"http://0.0.0.0:{port}")` |
| `CORS_ORIGINS` | | Opsional, dipisah koma (untuk versi web nanti) |

Aplikasi **gagal start** dengan pesan jelas kalau env wajib kosong.

---

## 5. Model data Google Sheets

### 5.1 Aturan umum

1. Setiap sheet: **header di baris 1**, data mulai baris 2. **API membaca dan menulis berdasarkan urutan kolom** di tabel bawah, bukan berdasarkan nama header. Saat startup, **validasi bahwa header cocok**. Kalau tidak cocok, log error dan endpoint `/health/sheets` mengembalikan 503 dengan detail kolom yang salah.
2. **ID** = prefix + `-` + 8 karakter acak base32 huruf kecil (`a-z2-7`), mis. `TR-k3f9x2ab`. Unik global (cek tabrakan saat generate).

   | Sheet | Prefix |
   |---|---|
   | Pengguna | `US` |
   | Akun | `AK` |
   | Kategori | `KT` |
   | Periode | `PR` |
   | SaldoAwal | `SA` |
   | Transaksi | `TR` |
   | Berulang | `RB` |
   | BerulangLewati | `RL` |
   | Tabungan | `TB` |

3. **Per pengguna:** semua sheet kecuali `Pengguna` dan `KategoriDefault` punya `user_id`. **Setiap query wajib difilter `user_id` = pengguna yang login.** Mengakses ID milik pengguna lain → **404** (bukan 403, supaya tidak membocorkan keberadaan data).
4. **Kolom audit** (4 kolom terakhir di setiap sheet): `created_by, created_at, updated_by, updated_at`. Diisi API dari JWT, **tidak pernah dari body request**. Data seed: `created_by = SYSTEM`.
5. **Format nilai** (tulis dengan `valueInputOption=RAW`):

   | Tipe | Format |
   |---|---|
   | tanggal | teks `yyyy-MM-dd` |
   | bulan | teks `yyyy-MM` |
   | datetime | teks ISO 8601 offset WIB, mis. `2026-10-29T10:15:00+07:00` |
   | angka | number (bukan teks), tanpa pemisah ribuan |
   | boolean | `TRUE` / `FALSE` |
   | kosong | string kosong `""` |

6. **Baca** dengan `valueRenderOption=UNFORMATTED_VALUE` dan `dateTimeRenderOption=SERIAL_NUMBER`. Parser harus toleran:
   - Tanggal bisa berupa teks (`yyyy-MM-dd`, `d/M/yyyy`) **atau** serial number (kalau diketik manual) → `DateTime.FromOADate`.
   - Angka bisa berupa number atau teks (`"1.500.000"`, `"Rp 1.500.000"`).
   - Boolean bisa `true`, `"TRUE"`, atau `"true"`.
   - Baris yang `id`-nya kosong dilewati.
7. **Master tidak dihapus** (`aktif = FALSE`). Transaksi, SaldoAwal, BerulangLewati, dan Tabungan `tarik` boleh **hapus baris**.
8. Semua waktu memakai **WIB (UTC+7)**. Buat `IClock` supaya mudah di-mock di test.

### 5.2 Kolom per sheet (urutan = urutan kolom A, B, C, …)

**`Pengguna`** (tidak per-user)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `US-…` |
| B | username | teks | unik (case-insensitive), disimpan huruf kecil, 3–30 karakter `[a-z0-9._]` |
| C | password_hash | teks | lihat §6.2 |
| D | nama | teks | 1–50 karakter |
| E | peran | teks | `admin` / `user` |
| F | aktif | boolean | |
| G | last_login | datetime | |
| H | versi_token | angka | mulai 1. Naik 1 saat ganti/reset password atau dinonaktifkan |
| I–L | audit | | |

**`Akun`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `AK-…` |
| B | user_id | teks | |
| C | nama | teks | 1–40 karakter, unik per user (case-insensitive, hanya di antara akun aktif) |
| D | jenis | teks | `bank` / `ewallet` / `cash` |
| E | urutan | angka | default = max + 1 |
| F | aktif | boolean | |
| G–J | audit | | |

**`AkunPengguna`** (akun master yang dipakai tiap pengguna, §7.1)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `AP-…` |
| B | user_id | teks | |
| C | akun_id | teks | ID `Akun`, satu baris per akun per pengguna |
| D | urutan | angka | urutan milik pengguna, mulai 1 |
| E–H | audit | | |

**`Kategori`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `KT-…` |
| B | user_id | teks | |
| C | nama | teks | 1–40 karakter, unik per user + tipe (di antara kategori aktif) |
| D | tipe | teks | `masuk` / `keluar` |
| E | kode_sistem | teks | kosong, `BIAYA_ADMIN` (keluar), `TARIK_TABUNGAN` (masuk), `SETOR_TABUNGAN` (keluar, setor langsung §7.6a; dibuat otomatis saat pertama dipakai), `PATUNGAN` (masuk, pelunasan split bill/trip §7.9; dibuat otomatis saat pertama dipakai kalau belum ada), atau `TALANGAN` (keluar, bagian orang lain di split/trip §7.9b; dibuat otomatis, kategori pengguna bernama sama tidak diambil alih → "Talangan (Sistem)"). `PATUNGAN` & `TALANGAN` = kode arus kas (§7.9b). **Kategori sistem tidak bisa dinonaktifkan, diganti tipenya, atau dibuat manual.** |
| F | aktif | boolean | |
| G–J | audit | | |
| J | kelompok_id | teks | ID `KelompokKategori`. Hanya tipe `keluar`; kosong = kelompok **Lainnya**. Ditaruh setelah audit supaya kolom lama tidak bergeser |

**`KelompokKategori`** (kategori induk pengeluaran; di UI disebut "Kategori", dan `Kategori` keluar disebut "Sub kategori")

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `KK-…` |
| B | nama | teks | 1–40 karakter, unik di antara kelompok aktif. "Lainnya" dicadangkan |
| C | urutan | angka | default = max + 1 |
| D | aktif | boolean | |
| E–H | audit | | |

Kelompok **Lainnya** (`id = "LAINNYA"`) tidak punya baris: selalu ada, selalu terakhir, tidak bisa diubah. Saat setup awal dibuat kelompok bawaan: Kebutuhan Harian, Tempat Tinggal, Transportasi, Tagihan & Langganan, Kesehatan, Belanja & Gaya Hidup, Hiburan & Liburan, Pendidikan, Sosial & Keluarga, Keuangan.

**`KategoriDefault`** (tidak per-user, read-only bagi API)

| # | Kolom | Tipe |
|---|---|---|
| A | id | `KD01` … |
| B | nama | teks |
| C | tipe | `masuk` / `keluar` |
| D | kode_sistem | teks |
| E | urutan | angka |
| F–I | audit | |

> Saat pengguna baru dibuat (setup awal atau oleh admin), **salin semua baris KategoriDefault** ke `Kategori` untuk pengguna tersebut. Kalau `BIAYA_ADMIN` atau `TARIK_TABUNGAN` tidak ada di KategoriDefault, tetap buat keduanya.

**`Periode`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `PR-…` |
| B | user_id | teks | |
| C | nama | teks | 1–50 karakter, default `"Periode {d MMM yyyy}"` |
| D | tanggal_mulai | tanggal | |
| E | tanggal_selesai | tanggal | **kosong = aktif**. Maksimal 1 aktif per user |
| F | keterangan | teks | opsional |
| G–J | audit | | |

**`SaldoAwal`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `SA-…` |
| B | user_id | teks | |
| C | periode_id | teks | |
| D | akun_id | teks | unik per (periode_id, akun_id) |
| E | saldo | angka | ≥ 0 |
| F–I | audit | | |

**`Anggaran`** (batas pengeluaran per periode, milik pengguna)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `AG-…` |
| B | user_id | teks | |
| C | periode_id | teks | |
| D | kelompok_id | teks | Batas **kategori induk** (`KelompokKategori` atau `LAINNYA`). Kosong kalau baris ini batas sub kategori |
| E | kategori_id | teks | Batas **sub kategori** (`Kategori` tipe `keluar`). Kosong kalau baris ini batas kategori induk |
| F | nominal | angka | > 0 (0 tidak disimpan) |
| G–J | audit | | |

Tepat satu dari `kelompok_id` / `kategori_id` terisi; unik per (periode_id, kelompok_id) dan (periode_id, kategori_id).

**`Transaksi`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `TR-…` |
| B | user_id | teks | |
| C | periode_id | teks | ditentukan server dari `tanggal` (§7.2) |
| D | tanggal | tanggal | |
| E | tipe | teks | `keluar` / `masuk` / `transfer` |
| F | akun_id | teks | sumber (keluar/transfer) atau penerima (masuk) |
| G | akun_tujuan_id | teks | wajib untuk transfer dan ≠ `akun_id`. Kosong untuk lainnya |
| H | kategori_id | teks | wajib untuk keluar/masuk, dan tipenya harus cocok. **Kosong untuk transfer** |
| I | nominal | angka | > 0, maks 1.000.000.000.000 |
| J | biaya_admin | angka | ≥ 0. Hanya untuk transfer (selain transfer harus 0) |
| K | deskripsi | teks | maks 200 karakter |
| L | berulang_id | teks | diisi oleh endpoint konfirmasi langganan |
| M–P | audit | | |
| Q | label | teks | ditambahkan setelah audit. Label bebas (mis. `Liburan Jogja`), maks 50 karakter, kosong = tanpa label. Spasi dirapikan; kalau label yang sama (beda huruf besar/kecil) sudah dipakai pengguna, ejaan lama yang dipakai |

**`Berulang`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `RB-…` |
| B | user_id | teks | |
| C | nama | teks | 1–50 karakter |
| D | akun_id | teks | akun aktif |
| E | kategori_id | teks | kategori `keluar` aktif |
| F | nominal | angka | > 0 |
| G | tgl_jatuh_tempo | angka | 1–31 |
| H | ingatkan_h_min | angka | 0–15, default 3 |
| I | mulai | bulan | |
| J | selesai | bulan | kosong = tanpa batas, ≥ mulai |
| K | aktif | boolean | |
| L–O | audit | | |

**`BerulangLewati`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `RL-…` |
| B | user_id | teks | |
| C | berulang_id | teks | |
| D | bulan | bulan | unik per (berulang_id, bulan) |
| E–H | audit | | |

**`Tabungan`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `TB-…` |
| B | user_id | teks | |
| C | tanggal | tanggal | setor = tanggal_selesai periode asal; tarik = input |
| D | jenis | teks | `setor` (sisa saat tutup periode) / `simpan` (setor langsung §7.6a) / `tarik` |
| E | periode_id | teks | setor: periode asal sisa. Tarik: periode aktif saat ditarik |
| F | akun_id | teks | |
| G | nominal | angka | setor = sisa akun − `diteruskan` (boleh minus/0); tarik > 0 |
| H | keterangan | teks | setor: `"Sisa {nama periode}"` |
| I | transaksi_id | teks | tarik: ID transaksi `masuk` TARIK_TABUNGAN; simpan: ID transaksi `keluar` SETOR_TABUNGAN (dibuat otomatis) |
| J–M | audit | | |
| N | diteruskan | angka | setor: bagian sisa akun yang diteruskan ke periode baru (bukan ditabung). Kosong = 0. Ditaruh setelah audit supaya kolom lama tidak bergeser |

**`SplitBill`** (§7.9)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `SB-…` |
| B | user_id | teks | |
| C | tanggal | tanggal | tanggal struk = tanggal transaksi keluar |
| D | nama | teks | 1–60 karakter |
| E | akun_id | teks | akun pembayar |
| F | kategori_id | teks | kategori keluar |
| G | akun_terima_id | teks | akun tujuan pemasukan dari peserta |
| H | pajak | angka | ≥ 0 |
| I | servis | angka | ≥ 0 |
| J | diskon | angka | ≥ 0 |
| K | total | angka | Σ harga item + pajak + servis − diskon, > 0 |
| L | transaksi_id | teks | transaksi `keluar` bagian saya (kategori pilihan); kosong kalau 0 |
| M–P | audit | | |
| Q | transaksi_talangan_id | teks | transaksi `keluar` kategori `TALANGAN` = total − bagian saya; kosong kalau 0 (§7.9b) |

**`SplitItem`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `SI-…` |
| B | user_id | teks | |
| C | split_id | teks | |
| D | nama | teks | |
| E | qty | angka | ≥ 1 (informasi) |
| F | harga | angka | harga total baris, > 0 |
| G | peserta | teks | ID `SplitPeserta` pemilik, dipisah koma |
| H | urutan | angka | |
| I–L | audit | | |
| M | porsi | teks | unit milik tiap peserta, dipisah koma, sejajar dengan `peserta`; kosong = bagi rata |

**`SplitPeserta`**

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `SP-…` |
| B | user_id | teks | |
| C | split_id | teks | |
| D | nama | teks | unik per split (tanpa beda huruf besar/kecil) |
| E | saya | boolean | tepat 1 per split |
| F | nominal | angka | bagian peserta (§7.9) |
| G | lunas | boolean | `saya` selalu TRUE |
| H | transaksi_id | teks | transaksi `masuk` PATUNGAN saat lunas |
| I | urutan | angka | |
| J–M | audit | | |
| N | akun_id | teks | akun uang masuk pilihan peserta saat lunas; kosong = ikut `akun_terima_id` split |

**`Pengaturan`** (per pengguna)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `PG-…` |
| B | user_id | teks | |
| C | kunci | teks | unik per pengguna. Saat ini: `qris` |
| D | nilai | teks | `qris`: payload QRIS statis (EMV) |
| E–H | audit | | |

**`TagihanQris`** (§7.9a)

| # | Kolom | Tipe | Aturan |
|---|---|---|---|
| A | id | teks | `TQ-…` |
| B | user_id | teks | |
| C | tanggal | tanggal | hari QR dibuat (WIB) |
| D | nominal | angka | > 0 |
| E | keterangan | teks | maks. 100 karakter, boleh kosong |
| F | akun_id | teks | akun penerima pemasukan |
| G | kategori_id | teks | kategori `masuk` |
| H | lunas | boolean | |
| I | transaksi_id | teks | transaksi `masuk` saat lunas |
| J–M | audit | | |

---

## 6. Autentikasi & otorisasi

### 6.1 Alur

| Langkah | Detail |
|---|---|
| Setup awal | `GET /api/auth/status` → `{ "perluSetup": true }` kalau sheet Pengguna kosong. `POST /api/auth/setup` membuat **admin pertama**. Hanya bisa dipanggil **sekali**: kalau sudah ada pengguna → 409. Kategori default ikut disalin. |
| Daftar mandiri | `POST /api/auth/daftar` `{username, password, nama, kodeUndangan?}` → 201 `{ pengguna, expiresAt }` + cookie, peran selalu `user`. Tertutup kecuali env `DAFTAR_TERBUKA=true`; `KODE_UNDANGAN` (opsional) mewajibkan kode; maksimal `BATAS_DAFTAR_PER_JAM` (default 10) percobaan per IP per jam (tabel `batas_akses`). Urutan: belum setup 409 → ditutup 403 → batas 429 → validasi 400 → kode 400 (`kodeUndangan`) → username dipakai 409. |
| Login | `POST /api/auth/login` `{username, password}` → `{ token, expiresAt, pengguna }`. Update `last_login`. |
| Request | Header `Authorization: Bearer <token>`. Semua `/api/*` wajib token **kecuali** `auth/status`, `auth/setup`, dan `auth/login`. |
| Token | JWT HS256 dengan claim `sub` = user id, `role` = peran, `ver` = versi_token, `name` = nama. Berlaku `JWT_EXPIRE_DAYS` hari. |
| Validasi token | Setiap request: cek pengguna masih `aktif` dan `ver` == `versi_token` di sheet (pakai cache pengguna 60 detik). Kalau tidak cocok → 401 `"Sesi berakhir, silakan login ulang."` |
| Ganti password | `PUT /api/auth/password` `{passwordLama, passwordBaru}` → `versi_token++`, lalu kembalikan token baru. |
| Lockout | Gagal login **5×** dalam 15 menit per username → kunci 15 menit (simpan in-memory, cukup karena 1 instance). Pesan error **sama** untuk username salah dan password salah: `"Username atau password salah."` |

### 6.2 Hash password

- Format string: `pbkdf2-sha256$<iterasi>$<salt base64>$<hash base64>`
- Iterasi `600000`, salt 16 byte acak, hash 32 byte
- Bandingkan dengan `CryptographicOperations.FixedTimeEquals`
- Aturan password: minimal 8 karakter, mengandung huruf dan angka

### 6.3 Peran

| Peran | Hak |
|---|---|
| `user` | Hanya data miliknya sendiri |
| `admin` | Sama dengan `user`, ditambah kelola pengguna (§10.2). **Admin tidak bisa melihat data keuangan pengguna lain.** |

- Admin tidak bisa menonaktifkan dirinya sendiri.
- Harus selalu ada minimal 1 admin aktif.

---

## 7. Aturan bisnis

### 7.1 Akun & kategori

- Akun atau kategori yang **nonaktif** tidak boleh dipakai di transaksi baru, saldo awal baru, atau langganan baru. Tetapi tetap tampil di riwayat dan ringkasan kalau punya data di periode tersebut.
- Akun tidak bisa dinonaktifkan kalau saldonya di periode aktif ≠ 0 → 409 `"Saldo akun masih Rp X. Pindahkan dulu sebelum dinonaktifkan."`
- Ubah nama, jenis, dan urutan selalu boleh.
- **Akun pilihan pengguna** (sheet `AkunPengguna`, diatur di Pengaturan → Akun saya): tiap pengguna memilih akun master yang dipakai + urutannya sendiri.
  - Pengguna yang belum punya baris sama sekali = memakai semua akun aktif dengan urutan master (pengguna lama).
  - Setelah pilihan disimpan, akun baru dari admin **tidak** otomatis dipilih.
  - Akun yang tidak dipilih ditolak di transaksi baru (asal/tujuan), langganan, tarik tabungan, dan saldo awal > 0 → 400 `"Akun X belum dipilih di Pengaturan."`. Nilai lama saat edit tetap boleh.
  - Akun tidak bisa dilepas kalau saldonya di periode aktif pengguna ≠ 0 → 409 `"Saldo X masih Rp Y. Pindahkan dulu sebelum akun dilepas."`
  - Ringkasan menampilkan akun aktif yang dipilih + akun lain yang punya data di periode itu, urut menurut pengguna.

### 7.2 Penentuan `periode_id` transaksi

Diberi `tanggal` dari pengguna:

1. Cari periode milik user yang mencakup tanggal tersebut: `tanggal_mulai ≤ tanggal ≤ (tanggal_selesai ?? ∞)`.
2. Kalau tidak ketemu (tanggal sebelum periode pertama, atau belum ada periode sama sekali) → 422 `"Belum ada periode untuk tanggal ini. Mulai periode baru dulu."`
3. Tanggal di masa depan diperbolehkan maksimal sampai hari ini + 31 hari.

Saat transaksi di-**edit** dan tanggalnya berubah, `periode_id` dihitung ulang. Kalau tanggalnya tidak berubah, `periode_id` tetap (termasuk transaksi yang dibiarkan di periode lama saat mulai periode baru, §7.4).

### 7.3 Rumus saldo per akun dalam satu periode

```
saldo_awal     = SaldoAwal.saldo (periode, akun) atau 0
masuk          = Σ nominal  tipe=masuk    dengan akun_id=akun
keluar         = Σ nominal  tipe=keluar   dengan akun_id=akun
biaya_admin    = Σ biaya_admin tipe=transfer dengan akun_id=akun
transfer_masuk = Σ nominal  tipe=transfer dengan akun_tujuan_id=akun
transfer_keluar= Σ nominal  tipe=transfer dengan akun_id=akun

saldo_akhir = saldo_awal + masuk − keluar − biaya_admin + transfer_masuk − transfer_keluar
```

Hanya transaksi dengan `periode_id` = periode tersebut yang dihitung.

Dalam **laporan per kategori**, `biaya_admin` dihitung sebagai pengeluaran kategori `BIAYA_ADMIN` dari akun asal, digabung dengan transaksi `keluar` biasa yang memakai kategori itu.

`total_pengeluaran` periode = Σ keluar + Σ biaya_admin. Transfer **tidak** termasuk.

Peringatan saldo minus **tidak memblokir** transaksi. Response transaksi menyertakan `peringatan: ["Saldo BCA menjadi minus Rp 25.000"]`.

### 7.4 Mulai periode baru (tutup buku)

`POST /api/periode/mulai`, dikerjakan di bawah **write lock** dan bersifat atomik secara logika:

1. Validasi input:
   - `tanggalMulai` default = hari ini.
   - Kalau ada periode aktif P: `tanggalMulai` > `P.tanggal_mulai`. Transaksi P yang bertanggal ≥ `tanggalMulai` (sudah tercatat sebelum periode baru dimulai) **dibiarkan tetap di P**: `periode_id` tidak diubah, ikut sisa & tabungan P. Jumlahnya dikembalikan di `transaksiTetapDiPeriodeLama`.
   - `saldoAwal[]`: setiap akun_id harus milik user, aktif, tidak duplikat, saldo ≥ 0. Akun aktif yang tidak dikirim dianggap 0 dan **tidak** dibuatkan baris SaldoAwal.
   - `teruskan[]` (`{ akunId, nominal }`): bagian sisa akun P yang diteruskan, 0 ≤ nominal ≤ max(0, sisa akun), akun tidak dobel → 400 di `teruskan.{i}.nominal`. Akun yang tidak dikirim = seluruh sisa ditabung. Saldo awal periode baru tetap diisi lewat `saldoAwal[]` (frontend mengisinya otomatis dari nominal diteruskan).
2. Kalau ada P:
   1. `P.tanggal_selesai = tanggalMulai − 1 hari`.
   2. Hitung `saldo_akhir` setiap akun untuk P (§7.3). Akun yang dihitung = akun yang punya SaldoAwal atau transaksi di P.
   3. Untuk setiap akun tersebut, **upsert** baris Tabungan `jenis=setor, periode_id=P, akun_id` dengan `diteruskan` dari input, `nominal = saldo_akhir − diteruskan`, `tanggal = P.tanggal_selesai`, `keterangan = "Sisa {P.nama}"`. Nominal 0 tetap dicatat (menyimpan `diteruskan`), tapi tidak tampil di riwayat tabungan. Sisa minus tetap mengurangi tabungan.
3. Buat Periode baru dan baris SaldoAwal-nya.
4. Response: periode baru, `setorTabungan`, `diteruskan` (akun dengan nominal > 0), `anggaranDisalin`, `transaksiTetapDiPeriodeLama`, dan total tabungan.

Urutan tulis ke Sheets: tabungan → update P → periode baru → saldo awal. Kalau gagal di tengah jalan, endpoint harus **idempoten saat diulang**:
- Upsert tabungan.
- Kalau P sudah tertutup dengan `tanggal_selesai = tanggalMulai − 1` dan periode baru belum ada, lanjutkan saja.

Log setiap langkah.

`GET /api/periode/aktif/pratinjau-tutup` mengembalikan **pratinjau** sisa setiap akun yang akan masuk tabungan, tanpa menulis apa pun.

### 7.5 Konsistensi tabungan setelah edit

Kalau ada perubahan pada **periode yang sudah tertutup**, yaitu:
- tambah, edit, atau hapus transaksi,
- edit saldo awal,
- transaksi pindah periode karena tanggalnya diedit,

maka **hitung ulang** baris Tabungan `setor` untuk periode yang terdampak (bisa 2 periode kalau transaksi pindah) dengan upsert per akun. Ini memastikan tidak pernah ada setor ganda. `diteruskan` tidak berubah, jadi selisihnya masuk tabungan (`nominal = saldo_akhir − diteruskan`, boleh minus).

### 7.6 Tarik tabungan

`POST /api/tabungan/tarik` `{tanggal?, akunId, nominal, keterangan}`:

1. Harus ada periode aktif, dan tanggal (default hari ini) berada di periode aktif.
2. `nominal` ≤ saldo tabungan **akun tersebut** (Σ setor − Σ tarik untuk akun_id). Kalau lebih → 422 `"Tabungan di {akun} hanya Rp X."`
3. Buat **Transaksi** `tipe=masuk`, kategori `TARIK_TABUNGAN`, akun_id yang sama, deskripsi = keterangan.
4. Buat baris **Tabungan** `jenis=tarik`, `periode_id` = periode aktif, `transaksi_id` = ID transaksi dari langkah 3.

Alasannya: uang tabungan yang ditarik menambah modal periode aktif, lalu pemakaiannya dicatat sebagai pengeluaran biasa. Tanpa transaksi `masuk` ini, uang akan terhitung dua kali.

Aturan terkait:
- Menghapus tarik tabungan (`DELETE /api/tabungan/{id}`, hanya untuk `jenis=tarik` di periode aktif) juga menghapus transaksinya.
- Transaksi dengan kategori `TARIK_TABUNGAN` **tidak boleh diedit atau dihapus lewat endpoint transaksi** → 409 `"Ubah lewat menu Tabungan."`
- Kategori `TARIK_TABUNGAN` tidak muncul di pilihan kategori saat membuat transaksi `masuk` biasa (endpoint kategori mendukung filter `untukInput=true`).

### 7.6a Setor langsung ke tabungan

`POST /api/tabungan/setor` `{tanggal?, akunId, nominal, keterangan?}`: memindahkan saldo akun ke tabungan tanpa menunggu tutup periode.

1. Harus ada periode aktif (422), tanggal (default hari ini) di periode aktif, akun aktif & dipilih pengguna.
2. `nominal` ≤ saldo akun di periode aktif (§7.3). Kalau lebih → 422 `"Saldo {akun} hanya Rp X."`
3. Buat baris **Tabungan** `jenis=simpan`, `periode_id` = periode aktif, lalu **Transaksi** `tipe=keluar`, kategori `SETOR_TABUNGAN`, deskripsi = keterangan (default "Setor tabungan").
4. Respons 201 `{ id, saldoTabunganAkun, transaksi }`.

Saldo akun langsung berkurang, jadi sisa saat tutup periode (`setor`) ikut lebih kecil: uang tidak terhitung dua kali. **Bukan pengeluaran**: tidak masuk `totalPengeluaran`, pengeluaran per kategori, anggaran, maupun ringkasan label. Ringkasan per akun menampilkannya di field `ditabung` (`saldoAkhir = … − keluar − ditabung − …`).

Aturan sama dengan tarik: hapus lewat `DELETE /api/tabungan/{id}` selama masih di periode aktif (transaksinya ikut terhapus); transaksi `SETOR_TABUNGAN` tidak bisa diedit/dihapus lewat endpoint transaksi (409), dan kategorinya tidak bisa dipakai manual (400 `"Kategori ini hanya untuk setor tabungan."`). Label tetap boleh.

### 7.7 Langganan (Berulang)

Untuk tanggal acuan `hari` (default hari ini, WIB):

- **Jatuh tempo di bulan B** = `min(tgl_jatuh_tempo, hari terakhir bulan B)`.
- Langganan **berlaku** di bulan B kalau `aktif`, `mulai ≤ B`, dan `(selesai kosong atau B ≤ selesai)`.
- **Sudah dibayar** di bulan B = ada transaksi dengan `berulang_id` ini yang tanggalnya di bulan B.
- **Dilewati** = ada baris BerulangLewati (berulang_id, B).
- **Pengingat**: periksa B = bulan ini **dan** bulan depan (karena H-n bisa melewati batas bulan). Tampilkan kalau berlaku, belum dibayar, belum dilewati, dan `hari ≥ jatuh_tempo − ingatkan_h_min`.
  - Status `akan_datang` kalau hari < jatuh tempo, `hari_ini`, atau `terlambat` (hari > jatuh tempo, hanya untuk bulan berjalan).
  - Bulan sebelumnya yang terlewat **tidak** ditampilkan.
- **Konfirmasi** `POST /api/berulang/{id}/konfirmasi` `{bulan, tanggal?, nominal?, akunId?, deskripsi?}`:
  - Membuat transaksi `keluar` dengan nilai default dari data langganan. `tanggal` default = hari ini, `deskripsi` default = nama langganan.
  - Kalau bulan itu sudah dibayar → 409.
- **Lewati** `POST /api/berulang/{id}/lewati` `{bulan}`. **Batal lewati** `DELETE /api/berulang/{id}/lewati/{bulan}`.

### 7.8 Anggaran

- Anggaran berlaku per periode; sisa yang tidak terpakai **hangus** (tidak dibawa ke periode berikutnya).
- Batas bisa diisi untuk kategori induk, sub kategori, atau keduanya. Batas kategori induk yang kosong = jumlah batas sub kategorinya.
- Jumlah batas sub kategori tidak boleh melebihi batas kategori induknya → 400 di `items.{i}.nominal`.
- **Terpakai** = pengeluaran periode itu: transaksi `keluar` per `kategori_id` + biaya admin transfer (kategori `BIAYA_ADMIN`), sama dengan ringkasan §7.3. Terpakai kategori induk = semua sub kategorinya, termasuk yang tidak dianggarkan.
- **Status**: `aman` (< 80%), `hampir` (≥ 80% dan ≤ 100%), `lewat` (terpakai > anggaran). Tanpa batas → `anggaran`, `sisa`, `persen`, `status` = null.
- Transaksi yang melewati anggaran **tidak diblokir**. `POST/PUT /api/transaksi` dan `POST /api/berulang/{id}/konfirmasi` menambah `peringatan[]`: `"Anggaran Kopi terlewati Rp 10.000 (terpakai Rp 60.000 dari Rp 50.000)."` (juga untuk kategori induk).
- Periode baru: `salinAnggaran: true` di `POST /api/periode/mulai` menyalin anggaran periode sebelumnya (hanya kategori/kelompok yang masih aktif). Default tidak disalin.

### 7.9 Split bill

- Pengguna menalangi satu struk lalu menagih bagian peserta lain. Saat dibuat: keluar sebesar `total` dari `akun_id`, dipecah dua transaksi (§7.9b): bagian saya (`nominal` peserta `saya`, kategori pilihan, deskripsi = nama split) + talangan (sisanya, kategori `TALANGAN`, deskripsi `"Talangan {nama}"`); akun & tanggal sama, nominal 0 tidak dibuat. Peringatan saldo dari total keluar; peringatan anggaran hanya dari bagian saya.
- Respons: `bagianSaya`, `transaksiId` (bagian saya), `transaksiTalanganId` (null kalau tidak ada).
- **Bagian peserta**: harga tiap item dibagi rata antar pemiliknya, atau sebanding `porsi` (unit per pemilik: `harga × w / Σw`) kalau dikirim; pajak + servis − diskon dibagi sebanding subtotal masing-masing (faktor `total / Σ harga`). Dibulatkan ke rupiah, sisa pembulatan ke peserta `saya`, sehingga Σ bagian = total.
- Validasi (400 per field): min 1 item; tiap item min 1 pemilik yang valid (`items.{i}.peserta`); min 2 peserta, tepat 1 `saya` (`peserta`); nama dobel atau peserta tanpa item (`peserta.{i}.nama`); total ≤ 0 (`diskon`). `porsi` (opsional, int 1–9999, sejajar `peserta`): panjang beda → `items.{i}.porsi` "Porsi tidak valid."; Σ ≠ qty → "Jumlah porsi (4) harus sama dengan jumlah item (5)."; tidak dicek kalau `items.{i}.peserta` sudah error. Akun pembayar & penerima mengikuti aturan akun §7.1; kategori harus `keluar`.
- **Lunas**: centang = transaksi `masuk` kategori `PATUNGAN` ke `akunId` (default `akun_terima_id`), tanggal default hari ini, deskripsi `"Patungan {split} — {peserta}"`. `akunId` divalidasi seperti akun penerima (aktif & dipilih; akun yang sudah tercatat boleh tetap) → 400 `errors.akunId`; disimpan di `split_peserta.akun_id` (kosong kalau tidak dikirim). Sudah lunas: `akunId` sama dengan akun efektif atau tidak dikirim → no-op; beda → transaksi masuk yang sama pindah akun + hitung ulang setor (satu transaksi database). Uncentang = transaksi itu dihapus, `akun_id` dikosongkan. Idempoten. Peserta `saya` → 422.
- Respons peserta: `akunId`, `akunNama` = akun efektif uang masuk (`akun_id || akun_terima_id`) hanya kalau `lunas && !saya`, selain itu `null`. Item: `porsi: number[] | null`.
- **Edit**: peserta lama dicocokkan lewat `id`; peserta lunas tidak boleh dihapus → 422. Item diganti semua. Transaksi keluar dan transaksi masuk peserta lunas ikut diperbarui (nominal, akun, deskripsi): akun = `akun_id` peserta kalau ada, selain itu `akunTerimaId` baru. Peserta yang berubah jadi `saya` kehilangan transaksi & `akun_id`. Error akun milik peserta → `peserta.{i}.akun`.
- Edit juga memperbarui / membuat / menghapus transaksi bagian saya & talangan sesuai nominal baru (ID tetap selama masih ada).
- **Hapus**: split + item + peserta + transaksi keluar (bagian saya & talangan) + semua transaksi masuknya.
- Transaksi milik split hanya bisa diubah lewat split bill: `PUT/DELETE /api/transaksi/{id}` → 409 `"Transaksi ini bagian dari split bill {nama}. Ubah lewat halaman Split Bill."`
- **QRIS**: pengguna menyimpan QRIS statis (merchant) di Pengaturan. Validasi: TLV EMV, `00=01`, `58=ID`, penanda `ID.CO.QRIS` di tag 26–51, CRC16-CCITT tag `63`. Kartu tagihan dibuat di browser: tag `01` → `12`, tag `54` = nominal peserta, CRC dihitung ulang. OCR struk (Tesseract.js) dan gambar kartu dikerjakan di browser; foto struk tidak dikirim ke server.

### 7.9b Talangan (split bill & trip)

- **Kode arus kas** (`KODE_ARUS_KAS`, `server/services/utang-kode.ts`) = pokok utang (§15) + `TALANGAN` + `PATUNGAN`. Transaksinya mengubah saldo akun, tetapi **tidak** masuk total masuk/keluar, ringkasan per kategori, anggaran (terpakai & peringatan), atau ringkasan label. Saldo & tutup buku tetap dari semua transaksi.
- Ringkasan per akun: pokok utang → `utangMasuk`/`utangKeluar`; `TALANGAN` → `talanganKeluar`, `PATUNGAN` → `talanganMasuk`. `saldoAkhir = saldoAwal + masuk − keluar − ditabung + utangMasuk − utangKeluar + talanganMasuk − talanganKeluar − biayaAdmin + transferMasuk − transferKeluar`.
- `TALANGAN` tidak bisa dipakai di `POST/PUT /transaksi` (400 `errors.kategoriId`: "Kategori ini hanya untuk split bill & trip."). Anggaran untuk kategori arus kas → 400 `items.{i}.kategoriId`: "{nama} bukan pengeluaran, tidak bisa dianggarkan."
- **Trip**: `S` = bagian saya di semua nota (`bagianSaya` di respons trip), `K` = Σ transaksi keluar saya (nota yang saya bayar, urut nota, lalu pelunasan yang saya kirim). Tiap transaksi keluar dipecah jadi bagian kategori trip + talangan (`TripNota.transaksi_talangan_id`, `TripBayar.transaksi_talangan_id`, deskripsi `"Talangan {deskripsi}"`): Σ bagian kategori trip = `min(S, K)`, proporsional terhadap nominal (dibulatkan ke bawah, sisa ke transaksi terakhir, tidak minus/melebihi nominal). Setiap mutasi trip (trip, nota, pelunasan) menyusun ulang semua pecahan dalam satu transaksi database; nominal 0 → transaksinya dihapus/tidak dibuat. Pelunasan yang saya terima tetap `PATUNGAN`. Respons nota & pelunasan: `transaksiTalanganId`.
- Transaksi talangan split/trip terkunci di `/transaksi` (409, pesan sama dengan transaksi split/trip).
- Data lama: `npm run migrasi:talangan` (dry-run) / `-- --tulis` (`scripts/pecah-talangan.ts`), idempoten.

### 7.9a Tagihan QRIS

- Halaman Terima QRIS: pengguna mengisi nominal, keterangan, akun penerima, dan kategori `masuk`. Saat "Buat QRIS", tagihan langsung tersimpan (belum lunas) supaya halaman boleh ditutup sebelum dibayar. Akun & kategori divalidasi dengan aturan transaksi masuk (§7.1).
- **Lunas**: transaksi `masuk` ke akun & kategori tagihan, tanggal default hari ini, deskripsi = keterangan atau `"Pembayaran QRIS"`. Batal lunas = transaksi itu dihapus. Idempoten.
- **Hapus**: tagihan + transaksi masuknya (kalau sudah lunas).
- Transaksi dari tagihan hanya bisa diubah lewat halaman Terima QRIS: `PUT/DELETE /api/transaksi/{id}` → 409 `"Transaksi ini dari tagihan QRIS. Ubah lewat halaman Terima QRIS."`

---

## 8. Akses Google Sheets

| Topik | Aturan |
|---|---|
| Kuota | Sheets API: ±60 request baca/menit/user. **Baca banyak sheet sekaligus dengan `values:batchGet`**, jangan satu per satu. |
| Cache | Cache **seluruh isi setiap sheet** di `IMemoryCache` (TTL 30 detik, master 5 menit). **Invalidasi sheet terkait setelah setiap tulis.** |
| Tulis | `values:append` (`insertDataOption=INSERT_ROWS`) untuk baris baru. `values:update` untuk ubah satu baris (range `Sheet!A{row}:{lastCol}{row}`). `batchUpdate` + `deleteDimension` untuk hapus baris (butuh `sheetId` numerik, di-cache). Beberapa update sekaligus → `values:batchUpdate`. |
| Lock | Satu `SemaphoreSlim(1,1)` global untuk **semua operasi tulis** (Render free = 1 instance). Sebelum update atau hapus, **baca ulang sheet tanpa cache** di dalam lock untuk mendapatkan nomor baris terbaru berdasarkan `id`. |
| Retry | 429 dan 5xx dari Google → retry 3× dengan exponential backoff (500 ms, 1 s, 2 s). |
| Error | 403 dari Google → log `"Spreadsheet belum di-share ke {email service account}"`. Ke client cukup 502 `"Gagal mengakses penyimpanan data."` |
| Abstraksi | `ISheetStore` dengan method `ReadAllAsync(sheet)`, `ReadManyAsync(sheets[])`, `AppendAsync(sheet, rows)`, `UpdateRowAsync(sheet, rowNumber, values)`, `DeleteRowAsync(sheet, rowNumber)`. `InMemorySheetStore` mengimplementasikan interface yang sama untuk test. |

---

## 9. Validasi & format error

- Semua error memakai **ProblemDetails** (`application/problem+json`) dengan `title` dalam Bahasa Indonesia.
- Validasi per field → 400 `ValidationProblem` dengan `errors: { "nominal": ["Nominal harus lebih dari 0."] }`. Nama field memakai camelCase sesuai body.

| Status | Kapan |
|---|---|
| 400 | Input tidak valid / JSON rusak |
| 401 | Token tidak ada, salah, kedaluwarsa, atau versi token tidak cocok |
| 403 | Bukan admin pada endpoint admin |
| 404 | Data tidak ada **atau milik user lain** |
| 409 | Konflik aturan: duplikat, setup sudah dilakukan, sudah dibayar, kategori sistem, dll. |
| 422 | Aturan bisnis gagal: tidak ada periode, tabungan kurang, dll. |
| 429 | Lockout login / kuota Google |
| 502 | Gagal akses Google Sheets |

JSON memakai camelCase, tanggal `yyyy-MM-dd`, dan datetime ISO.

---

## 10. Endpoint

Semua endpoint di bawah `/api` wajib token, kecuali yang ditandai 🔓.

### 10.1 Auth

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET 🔓 | `/api/auth/status` | | `{ perluSetup, bolehDaftar, perluKodeUndangan }` |
| POST 🔓 | `/api/auth/setup` | `{ username, password, nama }` | 201 `{ token, expiresAt, pengguna }` |
| POST 🔓 | `/api/auth/daftar` | `{ username, password, nama, kodeUndangan? }` | 201 `{ pengguna, expiresAt }` + cookie (peran `user`) |
| POST 🔓 | `/api/auth/login` | `{ username, password }` | `{ token, expiresAt, pengguna }` |
| GET | `/api/auth/me` | | `pengguna` |
| PUT | `/api/auth/password` | `{ passwordLama, passwordBaru }` | `{ token, expiresAt }` |
| PUT | `/api/auth/profil` | `{ nama }` | `pengguna` |

`pengguna` = `{ id, username, nama, peran, aktif, lastLogin }`. **`password_hash` tidak pernah dikirim.**

### 10.2 Pengguna (admin)

| Method | Path | Body | Keterangan |
|---|---|---|---|
| GET | `/api/pengguna` | | Daftar semua pengguna |
| POST | `/api/pengguna` | `{ username, password, nama, peran }` | Kategori default ikut disalin |
| PUT | `/api/pengguna/{id}` | `{ nama, peran, aktif }` | Nonaktif → `versi_token++` |
| POST | `/api/pengguna/{id}/reset-password` | `{ passwordBaru }` | `versi_token++` |

### 10.3 Akun

| Method | Path | Body / Query | Keterangan |
|---|---|---|---|
| GET | `/api/akun?termasukNonaktif=false` | | `false`: akun aktif yang dipilih pengguna, urut pengguna. `true`: semua akun, urut `urutan` master. Sertakan `saldo` pada periode aktif (atau `null` kalau belum ada periode), `dipilih`, dan `urutanSaya` |
| GET | `/api/akun/pilihan` | | `{ eksplisit, akun: [{ id, nama, jenis, dipilih, saldo }] }`. Akun aktif: yang dipilih dulu (urut pengguna), lalu sisanya |
| PUT | `/api/akun/pilihan` | `{ ids: [...] }` | Ganti pilihan akun pengguna; urutan = urutan `ids`. Minimal 1, akun harus aktif. Aturan §7.1 |
| POST | `/api/akun` | `{ nama, jenis, urutan? }` | |
| PUT | `/api/akun/{id}` | `{ nama, jenis, urutan }` | |
| PUT | `/api/akun/{id}/aktif` | `{ aktif }` | Aturan §7.1 |
| PUT | `/api/akun/urutan` | `{ ids: [...] }` | Atur ulang urutan sekaligus |

### 10.4 Kategori

| Method | Path | Body / Query | Keterangan |
|---|---|---|---|
| GET | `/api/kategori?tipe=keluar&untukInput=true&termasukNonaktif=false` | | `untukInput=true` menyembunyikan TARIK_TABUNGAN dan BIAYA_ADMIN |
| POST | `/api/kategori` | `{ nama, tipe, kelompokId? }` | `kelompokId` hanya untuk `keluar` (kosong/`LAINNYA` = Lainnya); kelompok harus aktif |
| PUT | `/api/kategori/{id}` | `{ nama, kelompokId? }` | Tipe tidak bisa diubah. `kelompokId` tidak dikirim = tidak berubah |
| PUT | `/api/kategori/{id}/aktif` | `{ aktif }` | Kategori sistem → 409 |

Respons kategori memuat `kelompokId` + `kelompokNama` (pemasukan: `null`).

**Kelompok kategori** (admin menulis, semua pengguna membaca)

| Method | Path | Body / Query | Keterangan |
|---|---|---|---|
| GET | `/api/kelompok-kategori?termasukNonaktif=false` | | Urut `urutan`, "Lainnya" (`sistem: true`) terakhir |
| POST | `/api/kelompok-kategori` | `{ nama }` | |
| POST | `/api/kelompok-kategori/bawaan` | | Tambah kelompok bawaan yang belum ada → `{ ditambah }`. Idempoten |
| PUT | `/api/kelompok-kategori/urutan` | `{ ids: [...] }` | "Lainnya" diabaikan |
| PUT | `/api/kelompok-kategori/{id}` | `{ nama }` | |
| PUT | `/api/kelompok-kategori/{id}/aktif` | `{ aktif }` | Nonaktif ditolak (409) kalau masih ada sub kategori aktif |

`GET /api/transaksi` menerima `kelompokId` (semua sub kategori di kelompok itu). Ringkasan menambah `pengeluaranPerKelompok` (total + `jumlah` + `sub` per sub kategori), di level periode dan per akun.

### 10.5 Periode

| Method | Path | Body | Keterangan |
|---|---|---|---|
| GET | `/api/periode` | | Semua periode, terbaru di atas |
| GET | `/api/periode/aktif` | | Periode aktif + saldo awal, atau 404 kalau belum ada |
| GET | `/api/periode/aktif/pratinjau-tutup` | | §7.4 pratinjau |
| POST | `/api/periode/mulai` | `{ nama?, tanggalMulai?, keterangan?, saldoAwal: [{ akunId, saldo }], teruskan?: [{ akunId, nominal }], salinAnggaran? }` | §7.4, §7.8. Response menyertakan `anggaranDisalin` (jumlah baris) |
| PUT | `/api/periode/{id}` | `{ nama, keterangan }` | Tanggal tidak bisa diubah lewat sini |
| PUT | `/api/periode/{id}/saldo-awal` | `{ saldoAwal: [{ akunId, saldo }] }` | Ganti seluruh saldo awal periode itu (upsert + hapus yang tidak dikirim). Periode tertutup → hitung ulang tabungan (§7.5) |
| GET | `/api/periode/{id}/ringkasan` | | §10.9 |
| GET | `/api/periode/{id}/anggaran` | | §7.8. `{ periodeId, ada, total, kelompok: [{ kelompokId, nama, anggaranSendiri, anggaran, terpakai, sisa, persen, status, sub: [{ kategoriId, nama, anggaran, terpakai, sisa, persen, status }] }] }`. Kategori induk tampil kalau punya batas atau pengeluaran, urut master (Lainnya terakhir) |
| PUT | `/api/periode/{id}/anggaran` | `{ items: [{ kelompokId? | kategoriId?, nominal }] }` | Ganti seluruh anggaran periode itu (upsert + hapus yang tidak dikirim / 0). Response = hasil GET terbaru |

### 10.6 Transaksi

| Method | Path | Body / Query | Keterangan |
|---|---|---|---|
| GET | `/api/transaksi` | `periodeId` (default aktif), `akunId`, `tipe`, `kategoriId`, `q` (cari deskripsi), `dari`, `sampai`, `label` (tidak peka huruf besar/kecil), `halaman`=1, `ukuran`=50 (maks 200) | Urut tanggal desc, lalu created_at desc. Response `{ data, total, halaman, ukuran }`. **Filter `akunId` juga mencakup transfer dengan akun tersebut sebagai tujuan.** Setiap item disertai nama akun/kategori (denormalisasi untuk tampilan). |
| GET | `/api/transaksi/{id}` | | |
| POST | `/api/transaksi` | `{ tanggal?, tipe, akunId, akunTujuanId?, kategoriId?, nominal, biayaAdmin?, deskripsi?, label? }` | 201. Response menyertakan `peringatan[]` |
| PUT | `/api/transaksi/{id}` | Sama dengan POST | Aturan §7.5 dan §7.6. `label` tidak dikirim = label lama tetap; `null`/kosong = hapus label |
| GET | `/api/transaksi/label` | | `[{ label, jumlah }]`, paling sering dulu |
| GET | `/api/transaksi/label/ringkasan` | `label` (wajib) | `{ label, jumlah, masuk, keluar, dari, sampai, perKategori: [{ kategoriId, kategoriNama, nominal }] }` lintas periode; transfer tidak dihitung; `perKategori` hanya pengeluaran |
| PUT | `/api/transaksi/label` | `{ ids: string[] (1–500), label: string | null }` | Beri/hapus label banyak transaksi sekaligus (satu batchUpdate). Berlaku juga untuk transaksi split bill, tagihan QRIS, dan tarik tabungan. ID milik pengguna lain → 404. Response `{ label, jumlah }` |
| DELETE | `/api/transaksi/{id}` | | 204. Aturan §7.5 dan §7.6 |

### 10.7 Berulang

| Method | Path | Body | Keterangan |
|---|---|---|---|
| GET | `/api/berulang?termasukNonaktif=false` | | Sertakan status bulan ini: `belum`, `dibayar` (+ transaksiId), atau `dilewati` |
| POST | `/api/berulang` | `{ nama, akunId, kategoriId, nominal, tglJatuhTempo, ingatkanHMin?, mulai, selesai? }` | |
| PUT | `/api/berulang/{id}` | Sama dengan POST + `aktif` | |
| GET | `/api/berulang/pengingat?tanggal=` | | §7.7 → `[{ berulang, bulan, jatuhTempo, status, sisaHari }]` |
| POST | `/api/berulang/{id}/konfirmasi` | `{ bulan, tanggal?, nominal?, akunId?, deskripsi? }` | 201 transaksi |
| POST | `/api/berulang/{id}/lewati` | `{ bulan }` | 201 |
| DELETE | `/api/berulang/{id}/lewati/{bulan}` | | 204 |

### 10.8 Tabungan

| Method | Path | Body | Keterangan |
|---|---|---|---|
| GET | `/api/tabungan` | | `{ total, perAkun: [{ akunId, nama, setor, tarik, saldo }], riwayat: [...] }` |
| POST | `/api/tabungan/tarik` | `{ tanggal?, akunId, nominal, keterangan }` | §7.6 |
| POST | `/api/tabungan/setor` | `{ tanggal?, akunId, nominal, keterangan? }` | Setor langsung §7.6a |
| DELETE | `/api/tabungan/{id}` | | Hanya `tarik` / `simpan` di periode aktif |

### 10.8a Split bill & pengaturan

| Method | Path | Body | Keterangan |
|---|---|---|---|
| GET | `/api/split` | | `[{ id, nama, tanggal, total, jumlahPeserta, belumLunas: { jumlah, nominal } }]` |
| GET | `/api/split/nama` | | Nama peserta yang pernah dipakai |
| GET | `/api/split/{id}` | | Detail + `items[]` + `peserta[]` |
| POST | `/api/split` | `{ nama, tanggal?, akunId, kategoriId, akunTerimaId, pajak?, servis?, diskon?, peserta: [{ id?, nama, saya }], items: [{ nama, qty, harga, peserta: indeks[], porsi? }] }` | 201 + `peringatan[]` (§7.9) |
| PUT | `/api/split/{id}` | sama dengan POST | §7.9 Edit |
| DELETE | `/api/split/{id}` | | 204 |
| PUT | `/api/split/{id}/peserta/{pid}/lunas` | `{ lunas, tanggal?, akunId? }` | Detail terbaru |
|  | respons split | | `bagianSaya`, `transaksiTalanganId` (§7.9b) |
| GET | `/api/pengaturan/qris` | | `{ payload, merchant, kota }` atau `null` |
| PUT | `/api/pengaturan/qris` | `{ payload | null }` | 400 `payload` kalau bukan QRIS |
| GET | `/api/tagihan-qris` | | `[{ id, tanggal, nominal, keterangan, akunId, akunNama, kategoriId, kategoriNama, lunas, transaksiId }]`, terbaru dulu |
| POST | `/api/tagihan-qris` | `{ nominal, keterangan?, akunId, kategoriId }` | 201 + tagihan (§7.9a) |
| PUT | `/api/tagihan-qris/{id}/lunas` | `{ lunas, tanggal? }` | Tagihan terbaru |
| DELETE | `/api/tagihan-qris/{id}` | | 204 |

### 10.9 Ringkasan & dashboard

`GET /api/periode/{id}/ringkasan`:

```json
{
  "periode": { "id": "PR-…", "nama": "Gajian Nov 2026", "tanggalMulai": "2026-11-25", "tanggalSelesai": null, "aktif": true },
  "totalSaldoAwal": 6000000,
  "totalMasuk": 0,
  "totalPengeluaran": 3500,
  "totalSaldoAkhir": 5996500,
  "perAkun": [
    {
      "akunId": "AK-…", "nama": "BCA", "jenis": "bank",
      "saldoAwal": 6000000, "masuk": 0, "keluar": 0, "biayaAdmin": 2500,
      "transferMasuk": 0, "transferKeluar": 3000000, "saldoAkhir": 2997500,
      "jumlahTransaksi": 2,
      "pengeluaranPerKategori": [{ "kategoriId": "KT-…", "nama": "Biaya Admin Bank", "total": 2500, "jumlah": 1 }]
    }
  ],
  "pengeluaranPerKategori": [ … ],
  "pemasukanPerKategori": [ … ],
  "setorTabungan": [ { "akunId": "…", "nominal": 0 } ]
}
```

- `perAkun` berisi semua akun aktif, ditambah akun nonaktif yang punya data di periode itu. Urut `urutan`.
- `setorTabungan` hanya terisi untuk periode yang sudah tertutup.

`GET /api/dashboard` = ringkasan periode aktif (atau `null`) + `anggaran` periode aktif (§7.8, atau `null`) + `totalTabungan` + `pengingat` (§7.7) + `transaksiTerakhir` (5 item).

### 10.10 Health

| Path | Auth | Keterangan |
|---|---|---|
| `GET /health` | 🔓 | `{ status: "ok", waktu }` tanpa menyentuh Google. Dipakai Render dan cron ping. |
| `GET /health/sheets` | 🔓 | Cek koneksi + validasi header semua sheet. 200 `{ ok: true, sheets: [...] }` atau 503 dengan detail. **Jangan bocorkan data, cukup nama sheet dan status.** |

---

## 11. Non-fungsional

- **Rate limit** (`Microsoft.AspNetCore.RateLimiting`): 120 request/menit per user, dan 10/menit per IP untuk `/api/auth/login`.
- **Logging:** request method, path, status, dan durasi. **Jangan pernah log** password, token, atau isi JSON service account.
- Response gzip.
- Kompatibel dengan Render free: start < 10 detik dan RAM < 300 MB. Image alpine, `DOTNET_gcServer=0`.
- **Swagger/OpenAPI** hanya aktif di Development.

---

## 12. Deploy

`api/Dockerfile`: multi-stage `sdk:8.0-alpine` → `aspnet:8.0-alpine`, `EXPOSE 10000`, `ENV DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=true`.

`render.yaml`:

```yaml
services:
  - type: web
    name: saku-api
    runtime: docker
    plan: free
    region: singapore
    dockerContext: ./api
    dockerfilePath: ./api/Dockerfile
    healthCheckPath: /health
    envVars:
      - key: SPREADSHEET_ID
        sync: false
      - key: GOOGLE_SERVICE_ACCOUNT_JSON
        sync: false
      - key: JWT_SECRET
        generateValue: true
```

Cron ping (cron-job.org): `GET /health` setiap 10 menit, jam 06.00–23.00 WIB.

---

## 13. Pengujian (wajib)

Gunakan `InMemorySheetStore` + `IClock` palsu. Minimal skenario berikut harus lulus:

| # | Skenario | Ekspektasi |
|---|---|---|
| T1 | Setup awal dua kali | Kedua kalinya 409. Kategori default tersalin (termasuk 2 kategori sistem) |
| T2 | Login salah 5× | Percobaan ke-6 → 429 walaupun password benar. Setelah 15 menit (clock maju) bisa login |
| T3 | Ganti password | Token lama → 401, token baru OK |
| T4 | User A akses transaksi milik user B | 404 |
| T5 | **Bagi gaji** (contoh README): mulai periode BCA 6.000.000. Transfer BCA→Mandiri 2.000.000 (admin 2.500), BCA→Jago 1.000.000, Jago→GoPay 300.000 (admin 1.000) | Saldo akhir BCA 2.997.500 · Mandiri 2.000.000 · Jago 699.000 · GoPay 300.000 · total 5.996.500 · totalPengeluaran 3.500 · kategori Biaya Admin Bank 3.500 |
| T6 | Lanjutan T5: keluar 25.000 dari GoPay, lalu mulai periode baru dengan BCA 6.000.000 | Tabungan setor: BCA 2.997.500, Mandiri 2.000.000, Jago 699.000, GoPay 275.000 → total 5.971.500. Periode lama `tanggal_selesai` = mulai baru − 1 |
| T7 | Edit transaksi GoPay di periode lama dari 25.000 menjadi 50.000 | Setor GoPay menjadi 250.000, **tidak ada baris setor ganda** |
| T8 | Pengeluaran melebihi saldo | Transaksi tetap tersimpan, ada `peringatan`. Saat tutup periode, setor akun itu minus |
| T9 | Tarik tabungan 500.000 dari BCA | Tercipta transaksi masuk TARIK_TABUNGAN + baris tarik. Saldo tabungan BCA berkurang. Saldo akhir BCA periode aktif bertambah 500.000. Edit transaksi itu lewat endpoint transaksi → 409 |
| T10 | Tarik melebihi tabungan akun | 422 |
| T11 | Mulai periode dengan tanggal ≤ mulai periode aktif, atau ada transaksi setelah tanggal tersebut | 409 / 400 |
| T12 | Langganan tgl 31, bulan Februari | Jatuh tempo 28/29 Feb |
| T13 | Langganan tgl 2, H-3, hari ini 30 Okt | Muncul pengingat bulan November |
| T14 | Konfirmasi langganan dua kali di bulan sama | Kedua kalinya 409. Setelah lewati, tidak muncul di pengingat |
| T15 | Nonaktifkan akun bersaldo | 409. Saldo 0 → OK, dan akun tidak bisa dipakai di transaksi baru |
| T16 | Parser: tanggal serial number, nominal teks `"Rp 1.500.000"`, boolean `"TRUE"` | Terbaca benar |
| T17 | Header sheet salah urutan | `/health/sheets` → 503 |

Tambahkan juga test integrasi endpoint (WebApplicationFactory) untuk alur T5–T7 lewat HTTP.

---

## 14. Milestone pengerjaan

| # | Milestone | Selesai jika |
|---|---|---|
| M1 | Kerangka proyek, config, `ISheetStore` (memory + Google), schema & validasi header, parser nilai, `/health`, `/health/sheets` | T16, T17 lulus. `/health/sheets` OK terhadap spreadsheet asli |
| M2 | Auth: setup, login, JWT, hash, lockout, versi token, pengguna (admin), salin kategori default | T1–T4 lulus |
| M3 | Akun & kategori | T15 lulus |
| M4 | Periode, saldo awal, transaksi, ringkasan | T5, T8, T11 lulus |
| M5 | Tutup periode + tabungan (setor, hitung ulang, tarik) | T6, T7, T9, T10 lulus |
| M6 | Berulang + pengingat + dashboard | T12–T14 lulus |
| M7 | Rate limit, logging, Dockerfile, render.yaml, README API (cara run lokal, env, daftar endpoint) | Build Docker sukses, semua test hijau |

Setelah M7: deploy ke Render, isi env, cek `/health/sheets`, lalu lakukan setup awal lewat `POST /api/auth/setup`.

---

## Lampiran: keputusan desain

| Keputusan | Alasan |
|---|---|
| Saldo tidak disimpan | Selalu konsisten dengan transaksi |
| Setor tabungan disimpan (bukan dihitung saat dibaca) | Sesuai permintaan user ("sheet tabungan"). Konsistensi dijaga dengan hitung ulang §7.5 |
| Tarik tabungan membuat transaksi masuk | Mencegah uang terhitung dua kali (§7.6) |
| Relasi via ID | Nama akun/kategori bisa diganti tanpa merusak data |
| 404 untuk data user lain | Tidak membocorkan keberadaan data |
| Lock global + 1 instance | Google Sheets tidak punya transaksi atau locking. Render free memang hanya 1 instance |

---

## 15. Utang & Piutang

> Bagian ini ditulis untuk implementasi Postgres/Hono saat ini. Bagian Google Sheets di dokumen ini (§5, §8) sudah usang; kolom tabel di bawah sama dengan kolom Postgres di `supabase/migrations/20261129000000_utang.sql` `20261201000000_utang_pembayaran.sql` dan `server/db/schema.ts`.
> Bayar cicilan fleksibel: `docs/tugas-utang-bayar-fleksibel.md`.
> Desain: `docs/superpowers/specs/2026-11-29-utang-design.md`. Rencana: `docs/superpowers/plans/2026-11-29-utang.md`.

### 15.1 Model data

**`Utang`** (tabel `utang`): `id, user_id, arah` (`utang` = saya berutang | `piutang` = orang berutang ke saya)`, pihak, tanggal` (date)`, pokok` (rupiah bulat)`, akun_id, catat_saldo` (bool)`, transaksi_id` (transaksi awal)`, metode_bunga` (`tanpa|flat|anuitas`)`, bunga_bps` (persen per tahun × 100)`, tenor_bulan` (0 = tanpa cicilan)`, tgl_jatuh_tempo` (1–31, untuk cicilan)`, jatuh_tempo` (date, untuk utang tanpa cicilan, boleh kosong)`, ingatkan_h_min` (default 3)`, keterangan, aktif` (false = diarsipkan) + audit.

**`UtangCicilan`** (tabel `utang_cicilan`, jadwal saja): `id, user_id, utang_id, no_urut, jatuh_tempo, pokok` (jadwal, tidak berubah)`, bunga` (yang ditagih; `lunasi` menurunkannya untuk cicilan mendatang, batal mengembalikan)`, bunga_jadwal` + audit.

**`UtangPembayaran`** (tabel `utang_pembayaran`): `id, user_id, utang_id, jenis` (`cicilan|bebas|lunasi`)`, tanggal, akun_id, nominal, pokok, bunga, transaksi_pokok_id, transaksi_bunga_id` + audit. Satu pembayaran = paling banyak satu transaksi pokok + satu bunga. Urutan pembayaran = urutan insert (kolom `no`).

**`UtangPembayaranAlokasi`** (tabel `utang_pembayaran_alokasi`): `id, user_id, pembayaran_id, cicilan_id, pokok, bunga` + audit. Pembayaran bebas (tenor 0) tidak punya alokasi.

Semua status **diturunkan**, tidak disimpan. Per cicilan: `terbayarPokok/terbayarBunga` = Σ alokasi; `sisaTagihan = (pokok − terbayarPokok) + (bunga − terbayarBunga)`; `lunas` bila 0, `sebagian` bila ada yang terbayar, selain itu `menunggu`; `tanggalBayar` = tanggal pembayaran yang melunasinya. Per utang: `sisa = pokok − Σ terbayarPokok` (tenor 0: − Σ pembayaran); `lunas` bila semua cicilan lunas (tenor 0: sisa 0); `terlambat` bila ada cicilan belum lunas dengan `jatuh_tempo < hari ini (WIB)` (tenor 0: `jatuh_tempo` manual); selain itu `aktif`.

### 15.2 Kategori sistem

| Kode | Nama | Tipe | Perlakuan |
|---|---|---|---|
| `UTANG_TERIMA` | Terima Pinjaman | masuk | pokok (arus kas) |
| `UTANG_BAYAR` | Bayar Utang | keluar | pokok |
| `PIUTANG_BERI` | Beri Pinjaman | keluar | pokok |
| `PIUTANG_TERIMA` | Terima Pembayaran Piutang | masuk | pokok |
| `BUNGA_UTANG` | Bunga Utang | keluar | biaya biasa |
| `BUNGA_PIUTANG` | Bunga Piutang | masuk | pendapatan biasa |

- Kategori **pokok** mengubah saldo akun tetapi **tidak** masuk total masuk/keluar, ringkasan per kategori, anggaran, atau ringkasan label. Di ringkasan per akun tampil sebagai `utangMasuk` / `utangKeluar`; `saldoAkhir` lihat §7.9b (rumus lengkap termasuk talangan). Pokok utang bersama `TALANGAN`/`PATUNGAN` = kode arus kas, tidak bisa dianggarkan. Sisa saat tutup periode otomatis ikut.
- Kategori **bunga** dihitung seperti transaksi biasa (masuk anggaran & statistik).
- Keenam kode: `POST/PUT /transaksi` menolak (400, `errors.kategoriId`: "Kategori ini hanya untuk menu Utang."); transaksinya terkunci (`PUT/DELETE /transaksi/{id}` → 409), kecuali `PUT /transaksi/label`.
- `TARIK_TABUNGAN` tetap dihitung pemasukan seperti sebelumnya (tidak diubah).
- Dibuat lewat `ensureKategoriSistem` (data lama dilengkapi saat endpoint utang pertama dipakai).

### 15.3 Rumus jadwal (`server/services/utang-hitung.ts`, fungsi murni)

Jatuh tempo cicilan ke-1 = `tgl_jatuh_tempo` di bulan berikutnya setelah `tanggal`, lalu tiap bulan; tanggal lebih besar dari panjang bulan dipotong ke akhir bulan (seperti T12). Pembulatan `Math.round`; pembagian rata `Math.floor`, sisa ke cicilan terakhir.

- **Tanpa bunga**: `pokok_k = floor(pokok / tenor)`, sisa ke cicilan terakhir.
- **Flat**: `bungaTotal = round(pokok × bps × tenor / 120000)`; `bunga_k = floor(bungaTotal / tenor)`, sisa ke cicilan terakhir.
- **Anuitas**: `r = bps / 10000 / 12`; `PMT = round(pokok × r / (1 − (1+r)^−tenor))`; tiap bulan `bunga_k = round(sisa × r)`, `pokok_k = PMT − bunga_k`; cicilan terakhir `pokok_k = sisa`.
- Contoh: 1.200.000, flat 12%/tahun, 6 bulan → tiap cicilan pokok 200.000 + bunga 12.000. Anuitas yang sama → angsuran 207.058 (cicilan 1–5), cicilan 1: bunga 12.000.
- Invarian: `Σ pokok_k = pokok`, `pokok_k ≥ 0`.
- Validasi: `metodeBunga ≠ tanpa` butuh `bungaBps > 0` dan `tenorBulan > 0`; `tenorBulan > 0` butuh `tglJatuhTempo` 1–31; `catatSaldo` butuh `akunId`; `pokok` bilangan bulat > 0.

### 15.4 Aturan

- **Catat awal**: bila `catatSaldo`, transaksi `masuk`/`UTANG_TERIMA` (utang) atau `keluar`/`PIUTANG_BERI` (piutang) senilai pokok lewat `resolveTransaksi`. Saldo kurang → `peringatan[]`, tidak memblokir.
- **Bayar cicilan**: hanya cicilan berjalan (cicilan pertama yang belum lunas; selain itu 409). `nominal` opsional (default sisa tagihannya). Alokasi (`alokasiBayar`): sisa bunga cicilan berjalan, lalu pokoknya, lalu **pokok saja** cicilan sesudahnya. 422 `errors.nominal` bila melebihi tagihan berjalan + Σ sisa pokok sesudahnya, atau (saat membayar lebih dari tagihan) menghabiskan seluruh pokok padahal masih ada cicilan sesudahnya. Satu transaksi pokok + satu bunga bila > 0, satu `store.batch` bersama hitung ulang setor. Tanggal bayar tidak boleh sebelum tanggal utang atau pembayaran terakhir (400).
- **Bayar bebas** (tenor 0): `0 < nominal ≤ sisa` (422 bila melebihi), tanpa bunga; utang bercicilan → 409.
- **Batalkan pembayaran**: hanya pembayaran terakhir (409 bila bukan). Menghapus pembayaran, alokasi, dan transaksinya; cicilan teralokasi yang bunganya diturunkan kembali ke `bunga_jadwal`.
- **Lunasi dipercepat**: satu pembayaran `lunasi` dengan alokasi ke semua cicilan belum lunas: seluruh sisa pokok; sisa bunga hanya untuk cicilan `jatuh_tempo ≤ tanggal`. Cicilan mendatang: `bunga` = bunga yang sudah dibayar (biasanya 0). Utang tanpa cicilan: bayar seluruh sisa.
- **Edit** (`PUT`, ganti penuh): `pihak, keterangan, jatuhTempo, ingatkanHMin, aktif` selalu boleh. `arah, pokok, tanggal, akunId, metodeBunga, bungaBps, tenorBulan, tglJatuhTempo, catatSaldo` hanya bila belum ada pembayaran (jadwal dibuat ulang, transaksi awal disesuaikan/dibuat/dihapus); selain itu 409.
- **Hapus**: hanya bila belum ada pembayaran (409). Jadwal dan transaksi awal ikut terhapus.
- **Arsip**: `aktif = false` menyembunyikan dari daftar default, ringkasan, dashboard, dan pengingat; tetap terlihat dengan `status=semua` dan `GET /utang/{id}`; pembayaran tetap boleh.
- Isolasi: semua baca/tulis difilter `user_id`; ID milik pengguna lain → 404.

### 15.5 Endpoint

Katalog lengkap dengan field ada di `src/lib/apiKatalog.ts` (grup "Utang & Piutang"). Ringkas:

| Method & path | Fungsi |
|---|---|
| `GET /utang?arah=&status=&sumber=` | `{ ringkasan: { totalUtang, totalPiutang, jumlahJatuhTempo, jumlahTerlambat }, items[] }` |
| `GET /utang/pengingat?tanggal=` | cicilan/jatuh tempo manual yang masuk jendela `ingatkanHMin` atau terlambat |
| `POST /utang/pratinjau-jadwal` | jadwal tanpa menyimpan |
| `POST /utang`, `GET/PUT/DELETE /utang/{id}` | CRUD utang manual |
| `POST /utang/cicilan/{id}/bayar` | bayar cicilan (`akunId`, `tanggal?`, `nominal?`) |
| `POST /utang/cicilan/{id}/pratinjau-bayar` | alokasi & cicilan seandainya dibayar (`nominal`), tanpa menyimpan |
| `DELETE /utang/pembayaran/{id}` | batalkan pembayaran terakhir |
| `DELETE /utang/cicilan/{id}/bayar` | alias lama: batalkan pembayaran terakhir yang menyentuh cicilan |
| `POST /utang/{id}/bayar` | bayar bebas (`nominal`, `akunId`, `tanggal?`) |
| `POST /utang/{id}/lunasi` | lunasi dipercepat (`akunId`, `tanggal?`) |
| `GET /dashboard` | + blok `utang: { totalUtang, totalPiutang, jumlahJatuhTempo, jumlahTerlambat }` |

**Daftar gabungan**: `manual` dari tabel `Utang`; `split` dari `SplitPeserta` milik pengguna yang bukan `saya` dan belum `lunas` (piutang); `qris` dari `TagihanQris` belum lunas (piutang); `trip` dari saran transfer trip yang melibatkan peserta `saya` (arah sesuai siapa mentransfer ke siapa; hitungan dari `services/trip.ts`). Item non-manual read-only, tidak disalin; id = id sumber (trip: `<tripId>:<idPesertaLawan>`), `rujukan: { tipe, id }` menunjuk sumber. Selesai/lunas di sumbernya → hilang dari daftar.

Validasi field → 400 ProblemDetails (`errors` camelCase); aturan bisnis → 409/422.

### 15.6 Skenario uji (Vitest, `tests/utang*.test.ts`)

| # | Skenario | Hasil |
|---|---|---|
| U1 | Buat utang `catatSaldo` | Transaksi `UTANG_TERIMA` terbentuk, saldo akun naik, total masuk periode tidak naik |
| U2 | Piutang, saldo kurang | 201 dengan `peringatan[]` |
| U3 | Jadwal flat & anuitas | Tersimpan sesuai fungsi hitung, jumlah baris = tenor; pratinjau tidak menyimpan |
| U4 | Bayar cicilan | Dua transaksi (pokok + bunga); bunga masuk anggaran, pokok tidak |
| U5 | Bayar cicilan melompat urutan | 409 |
| U6 | Batalkan pembayaran | Terakhir: transaksi terhapus, bunga = `bunga_jadwal`; bukan terakhir: 409 |
| U7 | Bayar bebas melebihi sisa | 422; sisa & status turunan benar; lunas saat sisa 0 |
| U8 | Lunasi dipercepat | Bunga hanya untuk cicilan jatuh tempo; atomik (gagal di tengah → tidak ada perubahan) |
| U9 | Edit pokok | Setelah ada pembayaran 409; sebelum: jadwal & transaksi awal ikut berubah |
| U10 | Hapus utang | Berpembayaran 409; tanpa pembayaran bersih (cicilan & transaksi hilang) |
| U11 | Transaksi kategori sistem utang | `PUT/DELETE /transaksi/{id}` 409; `POST /transaksi` ditolak; label bulk boleh |
| U12 | Daftar gabungan | Split belum lunas, QRIS menunggu, saran trip tampil read-only dengan `rujukan` benar; setelah lunas hilang |
| U13 | `GET /utang/pengingat` | H-min, terlambat, tgl 31 di Februari |
| U14 | Isolasi pengguna | ID milik user lain → 404 |
| U15 | `GET /dashboard` | Memuat blok `utang`, field lama tidak berubah |

Bayar fleksibel punya skenario U10–U20 sendiri (penomoran dokumen tugas), di `tests/utang-fleksibel.test.ts` dan `tests/utang-migrasi.test.ts`.

## 16. Target Tabungan

> Ditulis untuk implementasi Postgres/Hono saat ini. Desain: `docs/superpowers/specs/2026-11-30-target-tabungan-design.md`. Rencana: `docs/superpowers/plans/2026-11-30-target-tabungan.md`. Migrasi: `supabase/migrations/20261130000000_target_tabungan.sql`.

### 16.1 Model data

**`TargetTabungan`** (tabel `target_tabungan`): `id` (prefix `TT`), `user_id`, `nama`, `nominal_target` (rupiah bulat), `tenggat` (date, boleh kosong), `akun_id`, `aktif` (false = arsip), kolom audit.

**`Tabungan`** mendapat kolom `target_id` (kosong = belum dialokasikan). Data lama dan setor tutup periode otomatis tanpa target.

Semua angka progres **diturunkan**, tidak disimpan:
- `terkumpul` = Σ (setor + simpan) − Σ tarik pada baris `Tabungan` ber-`target_id` itu.
- `persen` = `round(terkumpul × 100 / nominalTarget)` (boleh > 100); `terkumpul` negatif dianggap 0.
- `status`: `tercapai` (terkumpul ≥ nominalTarget), `lewat_tenggat` (belum tercapai dan `tenggat` < hari ini WIB), selain itu `berjalan`.
- `sisaBulan` = selisih bulan kalender hari ini → tenggat, minimal 1 (`null` tanpa tenggat). `sarankanPerBulan` = `ceil((nominalTarget − terkumpul) / sisaBulan)`; 0 bila tercapai atau tanpa tenggat.
- `belumDialokasikan` (per akun, di `GET /tabungan`) = Σ setor/simpan − Σ tarik pada baris akun itu yang **tanpa** target.

### 16.2 Aturan

1. `POST /tabungan/setor` dan `/tarik` menerima `targetId` opsional. Tanpa `targetId` perilaku lama, kecuali aturan 3.
2. Tarik dengan `targetId` > `terkumpul` target → 422.
3. Tarik tanpa `targetId` > `belumDialokasikan` → 422, hanya untuk akun yang punya target aktif **atau** target arsip yang masih bersaldo. Akun lain: perilaku lama.
4. `targetId` tidak ada / milik pengguna lain / akun beda → 400 (field `targetId`); target arsip → 422.
5. `PUT /tabungan/{id}/target` `{ targetId | null }` memindahkan satu baris (jenis apa pun, periode mana pun). Ditolak 422 bila `terkumpul` target asal/tujuan atau `belumDialokasikan` menjadi negatif. Hitung ulang setor periode tertutup mempertahankan `target_id`.
7. `terkumpul` bisa negatif setelah hitung ulang setor periode tertutup (setor turun di bawah tarik ber-target); DTO dan dashboard menampilkannya apa adanya. Pemindahan dan penghapusan baris hanya ditolak (422) bila membuat nilai negatif **dan lebih buruk** dari sebelumnya.
8. `tenggat` harus tanggal kalender valid (400 bila tidak). `targetId: null` di setor/tarik = tanpa target.
6. Hapus target dengan setoran/penarikan terkait → 409 (arsipkan saja). Target arsip tidak tampil di daftar default dan blok dashboard.

### 16.3 Endpoint

`GET /target-tabungan` (`?status=aktif|semua`), `GET /target-tabungan/{id}`, `POST /target-tabungan`, `PUT /target-tabungan/{id}` (ganti seluruh isi; `akunId` tetap), `DELETE /target-tabungan/{id}`, `PUT /tabungan/{id}/target`. Aditif: `GET /tabungan` (`perAkun[].belumDialokasikan`, `riwayat[].targetId/targetNama`), `GET /dashboard` (`targetTabungan: { aktif, tercapai, totalTarget, totalTerkumpul }`, hanya target aktif).
