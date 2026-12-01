# BeHealthy Web Admin

Panel web administrator untuk mengelola akun, pembayaran, dokter, dan rumah
sakit BeHealthy.

Web ini menggunakan Firebase Authentication untuk login dan koleksi Firestore
`users` untuk profil yang dibuat aplikasi Android. Perubahan akun dilakukan
oleh server dengan Firebase Admin SDK. API menolak semua permintaan tanpa token
Firebase yang valid dan klaim `admin: true`; jangan menaruh kredensial service
account di browser atau di repository.

## Menjalankan secara lokal

1. Daftarkan aplikasi Web di Firebase Console untuk project `behealthy-6ee8c`.
   Aktifkan metode login **Email/Password** pada Authentication.
2. Salin `.env.example` menjadi `.env`. Isi `FIREBASE_WEB_API_KEY` dan
   `FIREBASE_WEB_APP_ID` dari konfigurasi aplikasi Web Firebase.
3. Buat service account di Firebase Console > Project settings > Service
   accounts. Simpan JSON di luar folder ini dan isi
   `GOOGLE_APPLICATION_CREDENTIALS` dengan path file tersebut. Jangan commit
   file service account.
4. Buat akun admin melalui Firebase Authentication, lalu dari folder ini jalankan:

   ```powershell
   npm install
   npm run grant-admin -- admin@example.com
   npm start
   ```

5. Buka `http://localhost:3000`, lalu masuk memakai akun admin tersebut.
   Jika admin baru saja diberi klaim, keluar dan masuk kembali agar token
   diperbarui.

## CAPTCHA gratis untuk login

Login web admin dan login email/Google aplikasi Android menggunakan widget
Cloudflare Turnstile. Token CAPTCHA dikirim ke endpoint server `/api/captcha/verify`
dan diverifikasi dengan Siteverify sebelum UI meneruskan proses login. Turnstile
tersedia tanpa billing Firebase; buat widget gratis di Cloudflare Turnstile
Dashboard dengan hostname domain produksi. Untuk pengujian web lokal, daftarkan
`localhost` sebagai hostname widget.

Atur environment server (di `.env` lokal atau secret layanan hosting):

- `TURNSTILE_SITE_KEY`: site key publik widget.
- `TURNSTILE_SECRET_KEY`: secret Turnstile; hanya disimpan server, jangan
  masukkan ke Android atau frontend.
- `TURNSTILE_HOSTNAME`: hostname persis yang terdaftar di widget, tanpa skema
  atau path, misalnya `admin.example.com`.

Untuk uji lokal tanpa membuat widget sungguhan, Cloudflare menyediakan pasangan
test key publik. Atur `NODE_ENV=development`, `TURNSTILE_TEST_MODE=true`,
`TURNSTILE_SITE_KEY=1x00000000000000000000AA`,
`TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`, dan
`TURNSTILE_HOSTNAME=example.com`. Kunci test selalu meluluskan CAPTCHA dan
tidak melindungi apa pun; kode server hanya mengizinkan pasangan tersebut
bersama-sama dalam mode non-production dan melewati validasi action hanya
untuk respons test Cloudflare yang hostname-nya `example.com`. Jangan gunakan
kunci test atau `TURNSTILE_TEST_MODE` di deployment produksi.

Untuk Android, tambahkan ke `local.properties` (atau Gradle property lokal)
`CAPTCHA_SERVER_URL=https://admin.example.com`. Build ulang aplikasi setelah
URL server disetel. Aplikasi membuka halaman `/captcha-mobile.html` melalui
WebView HTTPS untuk menyelesaikan Turnstile, lalu memeriksa token melalui
endpoint server yang sama. Hostname widget harus cocok dengan host pada URL itu.

Setelah environment tersedia, mulai ulang server. Login akan gagal tertutup
(fail closed) jika CAPTCHA belum dikonfigurasi atau layanan verifikasi tidak
dapat dijangkau. Jangan gunakan test keys Cloudflare di produksi.

**Batasan penting:** karena project Firebase saat ini tidak memakai enforcement
reCAPTCHA Identity Platform (yang memerlukan billing account), Turnstile
menambah langkah verifikasi pada UI yang disediakan dan memvalidasi token
server-side, tetapi tidak dapat mencegah klien yang dimodifikasi atau pemanggil
langsung Firebase Authentication melewati UI tersebut. Integrasi mobile
Turnstile menggunakan WebView, sesuai panduan Cloudflare.

## OTP registrasi dan perlindungan spam

Pengiriman serta pemeriksaan OTP registrasi dilakukan oleh server, bukan oleh
aplikasi Android. Server menyimpan hash OTP ber-HMAC, kode berlaku 5 menit,
maksimal 5 percobaan verifikasi per kode, jeda 60 detik antarpermintaan untuk
alamat email yang sama, maksimal 5 email per alamat per jam, dan maksimal 20
permintaan per alamat IP per jam. Batas dihitung dan disimpan melalui transaksi
Firestore agar tetap berlaku setelah server dimulai ulang.

Atur variabel berikut pada `.env` lokal atau secret environment layanan hosting:

- `SMTP_HOST` (untuk Gmail: `smtp.gmail.com`)
- `SMTP_PORT` (untuk Gmail: `587`)
- `SMTP_USER` (alamat pengirim)
- `SMTP_PASSWORD` (Gmail App Password; hanya di server)
- `SMTP_FROM` (opsional; nama/alamat pengirim yang ditampilkan)
- `OTP_HASH_SECRET` (rahasia acak untuk melindungi hash OTP; buat dengan
  `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`)

Restart server setelah mengatur environment. Server harus tetap aktif dan
dapat dijangkau aplikasi selama registrasi. Quick Tunnel Cloudflare cocok
untuk pengujian sementara, bukan alamat tetap untuk pengguna produksi.

Hapus `OTP_EMAIL` dan `OTP_EMAIL_PASSWORD` dari `local.properties` Android;
versi aplikasi baru tidak lagi memasukkan kredensial SMTP ke dalam APK. Karena
kredensial sebelumnya pernah digunakan langsung oleh aplikasi, cabut/revoke
Gmail App Password lama di akun Google lalu buat yang baru dan simpan hanya di
environment server. Pembatasan login email/Google di aplikasi memakai cooldown
bertahap lokal (mulai 15 detik sampai maksimum 5 menit); pembatasan Firebase
Authentication tetap berlaku terpisah di sisi Firebase.

Akun yang tidak memiliki klaim admin tidak bisa membaca, mengubah, atau
menghapus data melalui API. Akun admin juga tidak dapat menghapus atau mengubah
akun admin lain dari panel ini. Penghapusan menghapus user di Authentication
dan dokumen profil `users/{uid}`. Mengubah email memperbarui Authentication
dan profil Firestore; kata sandi tidak ditampilkan atau dapat diubah dari panel.

## Data dokter dan rumah sakit

Halaman **Data Dokter** menyimpan nama, bidang/spesialisasi, nomor telepon,
email, nomor SIP, alamat praktik, dan catatan ke koleksi Firestore `doctors`.
Dokter yang tersimpan tersedia pada pilihan penugasan di halaman pembayaran.
Dokter bawaan aplikasi ditampilkan sebagai data baca-saja; dokter tersebut
tidak disimpan atau diubah oleh panel.

Halaman **Data Rumah Sakit** menyimpan nama, alamat, nomor telepon, serta
tautan Google Maps opsional ke koleksi `hospitals`. Untuk cara Google Maps,
cari tempat dari tombol pada formulir lalu salin tautan berbagi tempat ke
kolom yang disediakan. Nama, alamat, dan nomor telepon tetap perlu diperiksa
dan dimasukkan oleh admin. Integrasi ini tidak mengambil data tempat otomatis
dan tidak memerlukan Google Maps API key. Data rumah sakit tersimpan pada
panel web; struktur aplikasi Android tidak diubah.

## Deploy agar dapat diakses online

Server perlu memakai Firebase Admin SDK, jadi jangan deploy sebagai situs statis
saja. Pilihan awal yang mudah adalah layanan Node.js seperti **Render Web
Service**: hubungkan repository, gunakan folder `BeHealthyWeb` sebagai root,
perintah build `npm install`, dan perintah start `npm start`. Atur variabel
`FIREBASE_PROJECT_ID`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_WEB_API_KEY`,
`FIREBASE_WEB_APP_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, seluruh variabel SMTP,
dan `OTP_HASH_SECRET` melalui pengaturan Environment/Secrets layanan. Isi
variabel service account dengan seluruh isi JSON; jangan menaruh rahasia apa pun
di source code atau APK.

Paket gratis Render dapat memiliki batas pemakaian dan layanan dapat tidur saat
tidak digunakan, sehingga tidak menjamin akses selalu aktif tanpa jeda. Periksa
kebijakan paket terkini sebelum deploy. Firebase Hosting cocok untuk situs
statis, tetapi API admin harus tetap dijalankan di server tepercaya; Cloud
Functions/Cloud Run dapat menjadi alternatif, namun deployment server-side
Firebase umumnya meminta project menggunakan paket billing Blaze meskipun
pemakaian masih dapat berada dalam kuota gratis. Jangan menaruh service account
di frontend atau mengaktifkan akses admin melalui aturan Firestore publik.
