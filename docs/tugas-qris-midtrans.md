# Tugas: tambah metode "QRIS Midtrans" di Terima QRIS (tagihan-qris), metode lama tetap ada

Repo: D:\code\saku-web-vercel (Hono di Vercel, data di Google Sheets).
File terkait: server/routes/tagihan-qris.ts, server/services/tagihan-qris.ts, server/db/schema.ts, server/app.ts, tests/tagihan-qris.test.ts, src/lib/apiKatalog.ts, src/hooks/useTagihanQris.ts, src/pages/QrisPage.tsx, docs/SAKU_API_SPEC.md.
Baca dulu kode tagihan-qris yang ada beserta testnya sebelum mengubah apa pun.

## Latar
Sekarang tagihan QRIS dibuat dengan QRIS statis merchant. Payload dinamis dibuat di client, server hanya menyimpan tagihan, dan lunas ditandai manual lewat `PUT /tagihan-qris/{id}/lunas` (membuat/menghapus transaksi pemasukan). Alur ini HARUS tetap jalan tanpa perubahan perilaku. Ia menjadi metode `"statis"` (di UI disebut "QRIS GoPay").

Tambahkan metode kedua, `"midtrans"`: QR dibuat lewat Midtrans Core API, ada biaya admin, dan status lunas otomatis lewat webhook.

## Kontrak API

### POST /tagihan-qris
Body tambahan:
- `metode`: `"statis" | "midtrans"`. Default `"statis"` kalau tidak dikirim.
- `tanggungAdmin`: `"pembayar" | "saya"`. Default `"pembayar"`. Hanya berlaku untuk midtrans.

Response TagihanQris (semua metode) tambah field:
- `metode`
- `biayaAdmin` (int rupiah, 0 untuk statis)
- `total` (int, yang harus dibayar; = nominal untuk statis)
- `tanggungAdmin`
- Khusus midtrans: `qrString`, `qrUrl` (dari `actions` Midtrans, name `generate-qr-code`), `status` (`pending | settlement | expire | cancel | deny`), `expiry` (ISO string).
- Untuk statis: `status` = `lunas ? "settlement" : "pending"`, field midtrans lainnya null.

Baris lama di sheet tanpa kolom baru dibaca sebagai `metode: "statis"`, `biayaAdmin: 0`, `total: nominal`. Tambah kolom di schema secara kompatibel (lihat juga tests/sheets-lama.test.ts).

### Hitung biaya admin (di server, fungsi murni + unit test)
- `rate` = env `MIDTRANS_QRIS_FEE` (default `0.007`).
- `tanggungAdmin = "pembayar"`: `total = ceil(nominal / (1 - rate))`, `biayaAdmin = total - nominal`. Contoh: nominal 100000 → total 100705, biaya 705.
- `tanggungAdmin = "saya"`: `total = nominal`, `biayaAdmin = round(nominal * rate)`.
- Transaksi pemasukan saat lunas: `nominal` (kalau pembayar menanggung) atau `nominal - biayaAdmin` (kalau saya menanggung).

### Charge Midtrans (metode midtrans)
- `POST {base}/v2/charge`. `base` = `https://api.sandbox.midtrans.com`, atau `https://api.midtrans.com` kalau `MIDTRANS_IS_PRODUCTION=true`.
- Header: `Authorization: Basic base64(MIDTRANS_SERVER_KEY + ":")`, `Content-Type: application/json`, `Accept: application/json`.
- Body: `{ "payment_type": "qris", "transaction_details": { "order_id": <id tagihan>, "gross_amount": total }, "qris": { "acquirer": "gopay" }, "custom_expiry": { "expiry_duration": 30, "unit": "minute" } }`. Durasi expiry dari env `MIDTRANS_QRIS_EXPIRY_MENIT`, default 30.
- Simpan `qr_string`, url QR, `expiry_time`, `transaction_status`.
- Kalau Midtrans gagal, jangan simpan tagihan. Balas ProblemDetails 502 dengan title yang jelas.
- Server key HANYA dari env, jangan pernah dikirim ke client atau ditulis ke log.

### POST /api/midtrans/notifikasi (webhook baru)
- Tanpa cookie auth dan dikecualikan dari CSRF guard `X-Requested-With`. Pengecualian ini hanya untuk path ini.
- Verifikasi `signature_key === sha512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`. Signature salah → 403.
- Lebih aman lagi: konfirmasi ulang lewat `GET {base}/v2/{order_id}/status` sebelum menandai lunas.
- `settlement` (atau `capture` dengan fraud `accept`) → jalankan logika lunas yang sama dengan `PUT …/lunas` (buat transaksi pemasukan). `expire | cancel | deny` → update status.
- Harus idempotent. Notifikasi berulang tidak boleh membuat transaksi ganda. Order_id yang tidak dikenal → 200 (biar Midtrans berhenti retry), lalu log.
- Selalu balas 200 cepat setelah diproses.

### Endpoint lain
- `GET /tagihan-qris/{id}` (tambahkan kalau belum ada): dipakai app untuk polling status.
- `PUT /tagihan-qris/{id}/lunas`: tetap untuk statis. Untuk midtrans tolak dengan 409 ("dibayar otomatis lewat Midtrans").
- `DELETE /tagihan-qris/{id}`: midtrans yang masih pending → panggil `POST {base}/v2/{order_id}/cancel` dulu (abaikan error 404/412). Midtrans yang sudah settlement → 409.
- Transaksi pemasukan dari tagihan midtrans tetap terkunci di Riwayat (409), sama seperti sekarang.

## Env (Vercel + .env.example)
`MIDTRANS_SERVER_KEY`, `MIDTRANS_IS_PRODUCTION`, `MIDTRANS_QRIS_FEE`, `MIDTRANS_QRIS_EXPIRY_MENIT`.

## Web frontend
Update tipe di `src/hooks/useTagihanQris.ts` dan `src/lib/apiKatalog.ts` (apiKatalog jadi acuan app Flutter, jadi field barunya harus lengkap). Di `QrisPage.tsx` minimal jangan sampai rusak. Opsional: pilihan metode dan rincian biaya.

## Test (wajib)
- Unit test hitung biaya: 100000, 1, 50000, nominal besar, dan kedua `tanggungAdmin`.
- Route test dengan fetch Midtrans di-mock: create statis (perilaku lama tidak berubah), create midtrans (sukses dan gagal 502), webhook signature valid/invalid, webhook dipanggil 2× (idempotent), expire, PUT lunas midtrans → 409, delete pending → cancel dipanggil.
- Test baris sheet lama tetap terbaca.
- Jalankan seluruh test suite dan typecheck sampai hijau.

## Selesai kalau
- Semua test hijau.
- docs/SAKU_API_SPEC.md (atau docs/02-pekerjaan-dan-tampilan.md) diperbarui dengan kontrak di atas.
- Ringkasan akhir berisi: daftar field response final (untuk disalin ke `lib/api/models.dart` di app Flutter), URL webhook yang harus di-set di Midtrans Dashboard → Settings → Payment → Notification URL, dan langkah uji di sandbox (simulator QRIS Midtrans).

Jangan commit atau deploy tanpa konfirmasi saya.
