# Panduan keamanan

## Kontrol yang diterapkan aplikasi

- Kata sandi baru disimpan dengan bcrypt biaya 12. Hash lama berbasis scrypt diverifikasi saat login lalu dinaikkan ke bcrypt. SHA-256 sebelum bcrypt menjaga agar kata sandi panjang tidak terpotong pada batas input bcrypt.
- Sesi memakai token acak, berlaku 12 jam, cookie `HttpOnly` dan `SameSite=Strict`, serta `Secure` melalui HTTPS. Database menyimpan hash token sesi. Permintaan perubahan data memerlukan token CSRF dan pemeriksaan `Origin`.
- Peran diperiksa di server untuk setiap endpoint admin. Mengganti kata sandi, peran, atau status akun akan mengakhiri semua sesi akun tersebut.
- Login dibatasi hingga enam kegagalan per alamat IP selama 15 menit. Catatan pembatasan disimpan di database dan kejadian login berhasil/gagal serta perubahan admin masuk ke audit log.
- API dibatasi hingga 180 permintaan per menit per alamat IP pada proses server. Pembatas ini bersifat lokal per proses; gunakan aturan di edge untuk pembatasan terdistribusi dan perlindungan DDoS.
- Query database memakai parameter. Input dibatasi dan divalidasi server. Konten yang ditampilkan di-escape, sedangkan unggahan hanya menerima format, ukuran, dan tanda tangan file yang diizinkan. Nama file dibuat acak dan path diperiksa sebelum file statis dibaca.
- Header mencakup CSP, HSTS pada HTTPS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, dan `Permissions-Policy`.
- `.env`, database, dan unggahan lokal dikecualikan dari Git. Secret produksi harus disimpan di environment hosting.

## Sebelum deploy

1. Gunakan HTTPS untuk domain produksi. Di Vercel, atur domain dan environment production; bila memakai Cloudflare, aktifkan proxy, TLS **Full (strict)**, WAF, proteksi bot/DDoS, dan aturan rate limit untuk `/api/*`, khususnya `/api/admin/login`. Pastikan jalur langsung ke origin juga terlindungi.
2. Simpan `DATABASE_URL` dan `BLOB_READ_WRITE_TOKEN` sebagai secret pada environment service API. Gunakan database dan Blob store terpisah untuk production dan preview. Isi `ADMIN_PASSWORD` hanya untuk membuat admin pertama, lalu hapus dari environment setelah akun tersedia. Jangan kirim secret melalui log atau commit.
3. Gunakan akun database khusus untuk aplikasi dan batasi ke database desa. Server saat ini membuat tabel yang belum ada saat startup, jadi akun tersebut perlu izin skema untuk inisialisasi; batasi haknya ke database dan skema aplikasi, bukan seluruh organisasi atau server database.
4. Aktifkan backup terkelola dan point-in-time recovery di penyedia PostgreSQL. Simpan backup media Blob sesuai kebijakan penyedia. Uji pemulihan ke database terpisah secara berkala.
5. Untuk server sendiri, jalankan Node sebagai akun layanan tanpa hak administrator/root. Buka hanya port yang diperlukan, batasi SSH dengan kunci dan daftar alamat tepercaya, nonaktifkan login SSH root/kata sandi, pasang TLS di reverse proxy, dan jadwalkan pembaruan OS serta dependency.

## Backup SQLite lokal

Jalankan backup konsisten untuk database SQLite dan unggahan lokal:

```powershell
npm run backup:local
```

Hasil berada di `data/backups/` secara default. Untuk jadwal otomatis, buat tugas harian di Windows Task Scheduler atau cron yang menjalankan perintah ini dari folder proyek. Atur `BACKUP_DIR` ke penyimpanan terenkripsi di luar mesin, batasi akses folder, dan terapkan retensi agar disk tidak penuh. Perintah ini tidak mencadangkan Neon atau Blob; gunakan fitur backup penyedia untuk deployment Vercel.

## Pemulihan akun dan insiden

- Reset admin SQLite lokal: `npm run admin:reset -- NAMA_PENGGUNA`.
- Reset admin PostgreSQL: atur `DATABASE_URL` dari secret manager untuk database yang benar, lalu jalankan `npm run admin:reset -- --remote NAMA_PENGGUNA`. Perintah ini meminta kata sandi secara tersembunyi, mengganti hash, mengakhiri sesi admin, dan mencatat reset ke audit log. Tambahkan `--generate` sebelum username untuk membuat kata sandi acak.
- Jika menduga akun atau secret bocor, batasi akses melalui WAF/hosting, rotasi kredensial database dan Blob, reset kata sandi admin, lalu periksa aktivitas di `/admin.html` → Audit. Untuk mengakhiri seluruh sesi PostgreSQL, jalankan `DELETE FROM sessions;` dari konsol database tepercaya.
- Pulihkan backup ke lingkungan terpisah terlebih dahulu, verifikasi data dan media, lalu arahkan aplikasi ke database yang dipulihkan. Simpan salinan database yang dicurigai sebelum pemulihan untuk membantu pemeriksaan insiden.
