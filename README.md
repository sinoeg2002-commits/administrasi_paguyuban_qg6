# Administrasi Paguyuban Queen Garden 6

Aplikasi administrasi dan dashboard paguyuban QG6 dalam satu file (`index.html`).

## Fitur
- **Dashboard**: saldo kas umum dan dana sosial, arus kas per bulan, regu ronda malam ini, rumah yang belum bayar iuran, kegiatan mendatang, pengurus.
- **Warga**: database per rumah (kepala keluarga, HP, jumlah jiwa, status, foto KK dan KTP).
- **Iuran**: iuran kas dan iuran sosial per bulan, dua centang per bulan.
- **Kas**: pemasukan dan pengeluaran per dana (Kas umum / Dana sosial); iuran dan jimpitan masuk otomatis.
- **Ronda**: regu per hari (Senin sampai Minggu) dari daftar warga, dan laporan ronda per malam.
- **Jimpitan**: catatan jimpitan per malam dengan kalender bulanan.
- **Kegiatan**: bulanan, tahunan, insidental; tuan rumah, lokasi, catatan/notulensi; pembuat jadwal rutin.
- **Pengurus** dan **Pengaturan**.

## Level pengguna
- **Admin**: login dengan akun admin; mengelola pengaturan, pengurus, dan akun pengguna.
- **Pengurus**: login dengan akun yang dibuat admin; mencatat data.
- **Warga**: cukup buka link tanpa login; hanya melihat, tanpa data pribadi warga.

## Catatan teknis
- Situs: https://administrasi-paguyuban-qg6.netlify.app (Netlify).
- `public/index.html`: aplikasi (satu file).
- `netlify/functions/api.mts`: API (`/api/*`) untuk data, login, akun pengguna, dan foto.
- `netlify/database/migrations/`: skema Netlify Database (Postgres).
- Foto KK/KTP disimpan di Netlify Blobs dan hanya bisa dibuka oleh pengguna yang login.
- Variabel lingkungan di Netlify: `SESSION_SECRET` (kunci sesi) dan `SETUP_CODE` (kode untuk membuat akun admin pertama dan impor data awal).
