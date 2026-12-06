# Website Desa Wanasari

Template website profil dan layanan desa berdasarkan PRD `PRD_Website_Desa_Tema_Alam.docx`.

## Menjalankan

Memerlukan Node.js 24.5 atau lebih baru; tidak ada paket npm tambahan yang perlu dipasang.

```powershell
npm start
```

Buka `http://127.0.0.1:8000` untuk website publik dan `http://127.0.0.1:8000/admin.html` untuk dashboard.

Pada kunjungan pertama, dashboard meminta pembuatan akun super admin. Formulir ini hanya dapat digunakan dari perangkat yang menjalankan server. Nama pengguna perlu 3–40 karakter; kata sandi perlu 14–256 karakter. Untuk menyiapkan akun dari environment sebelum server dijalankan:

```powershell
$env:ADMIN_USERNAME = 'operator'
$env:ADMIN_PASSWORD = 'gunakan-kata-sandi-unik-minimal-14-karakter'
$env:ADMIN_NAME = 'Nama Operator'
npm start
```

## Fitur

- Halaman publik responsif berisi profil, pemerintahan, berita/pengumuman, potensi desa, layanan, agenda, galeri, dan kontak.
- Pencarian berita, filter kategori, detail berita/layanan/potensi, dan galeri foto.
- Hero menggunakan gambar fallback; video MP4/WebM dapat diunggah (maksimal 50 MB) atau ditautkan melalui URL HTTPS. Video tidak bersuara dan mengikuti preferensi reduced motion serta penghematan data.
- Dashboard dengan login, pembuatan akun awal, sesi HttpOnly, pembatasan peran, pembatasan percobaan login, dan jejak audit.
- CRUD berita, halaman profil/pemerintahan, agenda, layanan, potensi, dan galeri; pengaturan identitas, kontak, kanal sosial, serta hero; pengelolaan pengguna dan peran.
- Media disimpan di server dan divalidasi berdasarkan ukuran, tipe, serta tanda tangan file. Data konten disimpan dalam SQLite.

## Penyimpanan dan keamanan

Database serta unggahan tersimpan di `data/`. Folder ini tidak disajikan sebagai file publik selain media melalui URL `/uploads/...` dan diabaikan oleh Git. Buat backup terjadwal untuk database dan media. Sesi berakhir ketika proses server dimulai ulang.

Untuk penggunaan melalui reverse proxy HTTPS, atur `TRUST_PROXY=1` hanya jika proxy tepercaya mengirim `X-Forwarded-Proto` dengan benar. Server secara default hanya mendengarkan `127.0.0.1`; konfigurasi domain, TLS, firewall, backup, dan pemantauan tetap diperlukan sebelum peluncuran publik.

## Konten yang perlu diganti

Nama **Desa Wanasari**, berita, agenda, alamat, kontak, SOP layanan, dan foto adalah data contoh, bukan informasi resmi. Verifikasi dan ganti semuanya sebelum publikasi. Sumber foto ilustrasi dicatat di [`assets/PHOTO-SOURCES.md`](assets/PHOTO-SOURCES.md). Jangan memasukkan data pribadi warga ke dalam konten publik.
