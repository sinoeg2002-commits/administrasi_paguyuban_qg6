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
- **Admin**: pemilik halaman.
- **Pengurus**: diundang sebagai Editor.
- **Warga**: Viewer atau lewat link (hanya melihat, tanpa data pribadi warga).

## Catatan teknis
Halaman ini berjalan sebagai artifact di claude.ai dan memakai kemampuan `db`, `assets`, `user` dan `downloads` dari platform tersebut. Jika dibuka langsung dari file, data tidak akan termuat.
