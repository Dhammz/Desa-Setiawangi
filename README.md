# Website Profil Desa Setiawangi

Template website profil dan layanan desa berdasarkan PRD `PRD_Website_Desa_Tema_Alam.docx`.

## Menjalankan secara lokal

Memerlukan Node.js 24.5 atau lebih baru.

```powershell
npm install
npm start
```

Buka `http://127.0.0.1:8000` untuk website publik dan `http://127.0.0.1:8000/admin.html` untuk dashboard. Mode lokal memakai SQLite di `data/desa.sqlite` dan menyimpan unggahan di `data/uploads/`.

Untuk membuat akun admin pertama secara otomatis, isi environment sebelum menjalankan server:

```powershell
$env:ADMIN_USERNAME = 'operator'
$env:ADMIN_PASSWORD = 'gunakan-kata-sandi-unik-minimal-14-karakter'
$env:ADMIN_NAME = 'Nama Operator'
npm start
```

Tanpa environment tersebut, buat akun pertama dari dashboard pada komputer yang menjalankan server.

Jika lupa password admin lokal, reset tanpa membuka password lama:

```powershell
npm run admin:reset -- NAMA_PENGGUNA
```

Ganti `NAMA_PENGGUNA` dengan username admin. Terminal akan meminta password baru dua kali tanpa menampilkannya, lalu mengakhiri semua sesi akun itu. Perintah ini hanya mengubah `data/desa.sqlite` lokal, bukan database Neon di Vercel.

Untuk mereset admin PostgreSQL di Neon, atur `DATABASE_URL` dari secret manager lalu jalankan `npm run admin:reset -- --remote NAMA_PENGGUNA`. Untuk membuat backup SQLite lokal beserta unggahan, jalankan `npm run backup:local`; atur `BACKUP_DIR` untuk menyimpan hasil di lokasi lain. Lihat [panduan keamanan](SECURITY.md) untuk jadwal backup, keamanan deploy, dan pemulihan insiden.

## Deploy multi-service ke Vercel

`vercel.json` menyiapkan dua service: frontend Vite di `web/` dan backend Node.js di `backend/`. Di pengaturan Vercel, pilih framework project **Services**. Services masih berstatus Beta di dokumentasi Vercel.

Siapkan Neon PostgreSQL dan Vercel Blob untuk project tersebut. Atur `DATABASE_URL` ke connection string Neon pada environment service API. Hubungkan Blob store sebagai public store dan sediakan `BLOB_READ_WRITE_TOKEN` pada service API; token ini dipakai backend untuk membuat izin unggah browser. Unggahan browser dikirim langsung ke Blob, termasuk video hingga 50 MB. File media dan sesi admin tidak disimpan pada filesystem sementara Function.

Untuk deploy dengan data baru, isi `ADMIN_USERNAME`, `ADMIN_PASSWORD`, dan opsional `ADMIN_NAME` pada environment service API sebelum deployment pertama. Backend membuat akun super admin saat database belum berisi akun. Setelah akun terbentuk, hapus `ADMIN_PASSWORD` dari environment.

Untuk memindahkan konten dan akun dari SQLite lokal ke Neon, gunakan database Neon kosong. Dari PowerShell di folder repo, isi environment `DATABASE_URL` dan `BLOB_READ_WRITE_TOKEN`, lalu jalankan:

```powershell
npm install
npm run migrate:vercel
```

Script membaca `data/desa.sqlite`, menyalin pengguna, konten, pengaturan, dan audit log ke Neon, serta mengunggah media lokal yang tercatat di database ke Blob. Jangan jalankan migrasi ke database yang sudah berisi perubahan produksi karena baris dengan ID yang sama akan diperbarui. Jika database Neon sudah memiliki akun, kredensial admin environment tidak diperlukan.

## Fitur

- Halaman publik responsif berisi profil, pemerintahan, berita/pengumuman, potensi desa, layanan, agenda, galeri, dan kontak.
- Pencarian berita, filter kategori, detail berita/layanan/potensi, dan galeri foto.
- Hero responsif memakai utilitas Tailwind CSS dan model wilayah 3D Three.js dari poligon GeoJSON Setiawangi yang diberikan. Permukaan model memakai tile peta OpenStreetMap dengan atribusi, serta pin interaktif Pusat Pemukiman dan Curug Tonjong.
- Build frontend menghasilkan `tailwind.css` dan `hero-map.bundle.js`. Untuk memperbarui keduanya secara lokal, jalankan `npm install` lalu `npm run build` dari folder `web/`; Vercel menjalankan build service frontend saat deployment.
- Dashboard dengan login bcrypt, sesi aman, pembatasan peran dan percobaan login, rate limit API, serta jejak audit.
- CRUD berita, halaman profil/pemerintahan, agenda, layanan, potensi, dan galeri; pengaturan identitas, kontak, kanal sosial, hero; pengelolaan pengguna dan peran.
- Media diperiksa berdasarkan ukuran, tipe, dan tanda tangan file.

## Konten yang perlu diganti

Berita, agenda, alamat kantor rinci, kontak, SOP layanan, dan foto adalah data contoh, bukan informasi resmi. Foto hero yang ada berasal dari Unsplash dan bukan foto Desa Setiawangi; ganti dengan foto panorama desa yang berizin sebelum publikasi. Sumber foto ilustrasi dicatat di [`assets/PHOTO-SOURCES.md`](assets/PHOTO-SOURCES.md). Jangan memasukkan data pribadi warga ke dalam konten publik.
