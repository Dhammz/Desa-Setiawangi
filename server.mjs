import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads'));
const DB_PATH = path.join(DATA_DIR, 'desa.sqlite');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8000);
const SESSION_MAX_AGE = 12 * 60 * 60 * 1000;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const SESSION_COOKIE = 'desa_session';
const roles = new Set(['super_admin', 'content_admin', 'editor', 'service_officer']);
const sessions = new Map();
const loginAttempts = new Map();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

await mkdir(DATA_DIR, { recursive: true });
await mkdir(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH, { timeout: 5000 });
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL, date TEXT NOT NULL, excerpt TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
    author_id TEXT, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'published',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    requirements TEXT NOT NULL DEFAULT '', procedure TEXT NOT NULL DEFAULT '',
    service_hours TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'published', updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS potentials (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'published', updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pages (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gallery (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, media_url TEXT NOT NULL,
    media_type TEXT NOT NULL CHECK(media_type IN ('image','video')),
    alt_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, file_name TEXT NOT NULL, file_url TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL, size INTEGER NOT NULL, alt_text TEXT NOT NULL DEFAULT '',
    uploaded_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL,
    entity_type TEXT NOT NULL, entity_id TEXT, created_at TEXT NOT NULL
  );
`);

const nowIso = () => new Date().toISOString();
const countUsers = () => db.prepare('SELECT COUNT(*) AS count FROM users').get().count;

function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}.${derived.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored || '').split('.');
  if (!saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(24).toString('hex'));

function createUser({ name, username, password, role = 'super_admin' }) {
  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(normalizedUsername)) throw new HttpError(400, 'Nama pengguna harus 3–40 karakter (huruf, angka, titik, garis bawah, atau tanda hubung).');
  if (String(password || '').length < 14 || String(password).length > 256) throw new HttpError(400, 'Kata sandi harus memiliki 14–256 karakter.');
  if (!roles.has(role)) throw new HttpError(400, 'Peran pengguna tidak dikenal.');
  const user = {
    id: randomUUID(), name: String(name || '').trim().slice(0, 80) || normalizedUsername,
    username: normalizedUsername, role, created_at: nowIso()
  };
  db.prepare('INSERT INTO users (id,name,username,password_hash,role,active,created_at) VALUES (?,?,?,?,?,1,?)')
    .run(user.id, user.name, user.username, hashPassword(password), role, user.created_at);
  return user;
}

function seedData() {
  if (db.prepare('SELECT COUNT(*) AS count FROM posts').get().count === 0) {
    const seedPosts = [
      ['sambut-musim-tanam', 'Gotong royong, cara sederhana menjaga kebersamaan', 'Berita', '2026-11-18', 'Warga berkumpul merawat lingkungan dan mempererat tali silaturahmi di sekitar desa.', 'Kebersamaan tumbuh dari hal-hal yang dilakukan bersama. Kegiatan warga seperti kerja bakti, musyawarah, dan saling membantu menjadi bagian penting dari kehidupan desa.\n\nCatatan ini merupakan contoh konten. Ganti dengan berita desa yang telah diverifikasi.', '/assets/berita-warga.jpg'],
      ['layanan-desa', 'Informasi persyaratan layanan kini lebih mudah ditemukan', 'Pengumuman', '2026-11-12', 'Kenali alur dan dokumen yang perlu disiapkan sebelum mengunjungi kantor desa.', 'Warga dapat membaca informasi persyaratan dan prosedur layanan melalui halaman Layanan. Hubungi kantor desa untuk memastikan persyaratan terbaru sebelum berkunjung.\n\nInformasi ini contoh dan harus disesuaikan dengan SOP resmi desa.', '/assets/potensi-alam.jpg'],
      ['potensi-lokal', 'Mengenal potensi lokal yang tumbuh dari desa', 'Berita', '2026-11-04', 'Alam, hasil bumi, dan karya warga menyimpan banyak cerita untuk dikenalkan.', 'Potensi desa hadir dalam berbagai bentuk: bentang alam, pertanian, budaya, hingga usaha warga. Artikel ini hanya contoh konten untuk template.', '/assets/potensi-pertanian.jpg']
    ];
    const insert = db.prepare('INSERT INTO posts (id,title,slug,category,date,excerpt,body,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const [id, title, category, date, excerpt, body, image] of seedPosts) insert.run(id, title, id, category, date, excerpt, body, image, 'published', nowIso());
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM events').get().count === 0) {
    const insert = db.prepare('INSERT INTO events (id,name,date,type,location,description,status,updated_at) VALUES (?,?,?,?,?,?,?,?)');
    [
      ['warga-1', 'Musyawarah warga', '2026-12-18', 'Pertemuan warga · contoh agenda', '', '', 'published'],
      ['warga-2', 'Pasar karya lokal', '2026-12-22', 'Kegiatan masyarakat · contoh agenda', '', '', 'published'],
      ['warga-3', 'Kegiatan bersih lingkungan', '2027-01-05', 'Gotong royong · contoh agenda', '', '', 'published']
    ].forEach((event) => insert.run(...event, nowIso()));
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM services').get().count === 0) {
    const insert = db.prepare('INSERT INTO services (id,name,description,requirements,procedure,service_hours,contact,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    [
      ['surat-pengantar', 'Surat pengantar', 'Informasi layanan surat pengantar desa.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published'],
      ['surat-keterangan', 'Surat keterangan', 'Informasi layanan surat keterangan.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published'],
      ['administrasi-warga', 'Administrasi warga', 'Informasi administrasi warga.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published']
    ].forEach((service) => insert.run(...service, nowIso()));
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM potentials').get().count === 0) {
    const insert = db.prepare('INSERT INTO potentials (id,title,category,description,location,contact,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    [
      ['wisata-alam', 'Wisata alam', 'Wisata', 'Tambahkan informasi lokasi, fasilitas, dan akses wisata desa.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/potensi-wisata.jpg', 'published'],
      ['pertanian', 'Pertanian', 'Pertanian', 'Tambahkan cerita hasil bumi dan kelompok tani setempat.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/potensi-pertanian.jpg', 'published'],
      ['umkm', 'Karya warga & UMKM', 'UMKM', 'Tambahkan informasi produk dan kontak pelaku usaha.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/berita-warga.jpg', 'published']
    ].forEach((item) => insert.run(...item, nowIso()));
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM pages').get().count === 0) {
    const insert = db.prepare('INSERT INTO pages (id,title,slug,category,content,status,updated_at) VALUES (?,?,?,?,?,?,?)');
    [
      ['sejarah', 'Sejarah desa', 'sejarah-desa', 'Profil', 'Tambahkan sejarah desa yang telah diverifikasi oleh pemerintah desa.', 'published'],
      ['visi-misi', 'Visi dan misi', 'visi-misi', 'Profil', 'Tambahkan visi dan misi resmi desa.', 'published'],
      ['geografi', 'Kondisi geografis', 'kondisi-geografis', 'Profil', 'Tambahkan kondisi dan batas wilayah yang telah diverifikasi.', 'published'],
      ['demografi', 'Demografi', 'demografi', 'Profil', 'Tambahkan ringkasan data demografi yang boleh dipublikasikan.', 'draft'],
      ['struktur-pemerintahan', 'Struktur pemerintahan', 'struktur-pemerintahan', 'Pemerintahan', 'Tambahkan nama, jabatan, dan lembaga pemerintahan desa yang telah disetujui untuk dipublikasikan.', 'published']
    ].forEach((page) => insert.run(...page, nowIso()));
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM gallery').get().count === 0) {
    const insert = db.prepare('INSERT INTO gallery (id,title,media_url,media_type,alt_text,status,updated_at) VALUES (?,?,?,?,?,?,?)');
    [
      ['galeri-desa', 'Suasana desa', '/assets/galeri-desa.jpg', 'image', 'Pemandangan permukiman desa dengan latar persawahan, foto contoh', 'published'],
      ['galeri-sawah', 'Hamparan persawahan', '/assets/hero-sawah.jpg', 'image', 'Pemandangan desa dengan hamparan sawah dan perbukitan, foto contoh', 'published'],
      ['galeri-alam', 'Petani di sawah', '/assets/potensi-alam.jpg', 'image', 'Petani bekerja di sawah, foto contoh', 'published'],
      ['galeri-panen', 'Hasil pertanian', '/assets/potensi-pertanian.jpg', 'image', 'Hasil panen sayuran, foto contoh', 'published']
    ].forEach((item) => insert.run(...item, nowIso()));
  }
  const defaults = {
    villageName: 'Desa Wanasari', location: 'DESA WANASARI · INDONESIA',
    heroTitle: 'Kenali desa,\ntemukan ceritanya.',
    heroDescription: 'Ruang untuk mengenal kehidupan, layanan, dan potensi yang tumbuh bersama masyarakat desa.',
    heroImage: '/assets/hero-sawah.jpg', heroVideo: '',
    address: '[Alamat Kantor Desa], [Kabupaten/Kota]', officeHours: 'Senin–Jumat · [Jam pelayanan resmi]',
    phone: '[Nomor telepon resmi]', email: 'info@desa.id', mapUrl: '',
    instagramUrl: '', facebookUrl: '', youtubeUrl: '', whatsappUrl: ''
  };
  const putSetting = db.prepare('INSERT OR IGNORE INTO site_settings (key,value,updated_at) VALUES (?,?,?)');
  Object.entries(defaults).forEach(([key, value]) => putSetting.run(key, value, nowIso()));
}

seedData();

if (countUsers() === 0 && process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  try {
    const admin = createUser({ name: process.env.ADMIN_NAME || 'Administrator', username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD, role: 'super_admin' });
    console.log(`Admin awal dibuat untuk pengguna "${admin.username}".`);
  } catch (error) {
    console.error(`Akun admin dari environment tidak dibuat: ${error.message}`);
  }
}

function json(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(body);
}

function userView(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, username: user.username, role: user.role };
}

function requestIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function isLoopback(req) {
  const address = requestIp(req).replace(/^::ffff:/, '');
  return address === '127.0.0.1' || address === '::1' || address === 'localhost';
}

function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const item of cookies) {
    const separator = item.indexOf('=');
    if (separator < 0) continue;
    if (item.slice(0, separator).trim() === name) return decodeURIComponent(item.slice(separator + 1).trim());
  }
  return '';
}

function secureCookie(req) {
  return Boolean(req.socket.encrypted || (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https'));
}

function makeCookie(req, token, ageSeconds = SESSION_MAX_AGE / 1000) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${ageSeconds}${secureCookie(req) ? '; Secure' : ''}`;
}

function currentSession(req) {
  const token = cookieValue(req, SESSION_COOKIE);
  const record = sessions.get(token);
  if (!record || record.expiresAt < Date.now()) {
    if (record) sessions.delete(token);
    return null;
  }
  const user = db.prepare('SELECT id,name,username,role,active FROM users WHERE id = ?').get(record.userId);
  if (!user || !user.active) {
    sessions.delete(token);
    return null;
  }
  return { token, csrf: record.csrf, user };
}

function requireAuth(req) {
  const session = currentSession(req);
  if (!session) throw new HttpError(401, 'Sesi admin tidak aktif. Silakan masuk kembali.');
  return session;
}

function requireRole(session, allowed) {
  if (!allowed.includes(session.user.role)) throw new HttpError(403, 'Akun ini tidak memiliki izin untuk tindakan tersebut.');
}

function requireCsrf(req, session) {
  const supplied = String(req.headers['x-csrf-token'] || '');
  const expected = Buffer.from(session.csrf);
  const actual = Buffer.from(supplied);
  if (!supplied || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new HttpError(403, 'Token keamanan tidak valid. Muat ulang halaman lalu coba lagi.');
  const origin = req.headers.origin;
  if (origin) {
    const protocol = secureCookie(req) ? 'https:' : 'http:';
    const expectedOrigin = `${protocol}//${req.headers.host}`;
    if (origin !== expectedOrigin) throw new HttpError(403, 'Permintaan lintas situs ditolak.');
  }
}

function audit(userId, action, entityType, entityId = '') {
  db.prepare('INSERT INTO audit_logs (id,user_id,action,entity_type,entity_id,created_at) VALUES (?,?,?,?,?,?)')
    .run(randomUUID(), userId || null, action, entityType, entityId, nowIso());
}

async function readBody(req, limit = MAX_JSON_BYTES) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new HttpError(413, 'Ukuran permintaan terlalu besar.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new HttpError(415, 'Permintaan harus berupa JSON.');
  const body = await readBody(req);
  try {
    const value = JSON.parse(body.toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('object required');
    return value;
  } catch { throw new HttpError(400, 'Format data tidak valid.'); }
}

function textField(value, limit, fallback = '') {
  return String(value ?? fallback).trim().slice(0, limit);
}

function validateDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new HttpError(400, 'Tanggal harus menggunakan format YYYY-MM-DD.');
  return date;
}

function validateStatus(value) {
  if (!['draft', 'published', 'archived'].includes(value)) throw new HttpError(400, 'Status publikasi tidak valid.');
  return value;
}

function slugify(value) {
  return String(value).toLocaleLowerCase('id-ID').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100) || randomUUID();
}

function settingMap() {
  return Object.fromEntries(db.prepare('SELECT key,value FROM site_settings').all().map((row) => [row.key, row.value]));
}

function listPosts({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,slug,category,date,excerpt,body,image,status,updated_at AS updatedAt FROM posts ${where} ORDER BY date DESC, updated_at DESC`).all();
}

function listEvents({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,name,date,type,location,description,status,updated_at AS updatedAt FROM events ${where} ORDER BY date ASC`).all();
}

function listServices({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,name,description,requirements,procedure,service_hours AS serviceHours,contact,status,updated_at AS updatedAt FROM services ${where} ORDER BY name`).all();
}

function listPotentials({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,category,description,location,contact,image,status,updated_at AS updatedAt FROM potentials ${where} ORDER BY title`).all();
}

function listPages({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,slug,category,content,status,updated_at AS updatedAt FROM pages ${where} ORDER BY category,title`).all();
}

function listGallery({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,media_url AS mediaUrl,media_type AS mediaType,alt_text AS altText,status,updated_at AS updatedAt FROM gallery ${where} ORDER BY updated_at DESC`).all();
}

function cleanPage(input, existing = null) {
  const title = textField(input.title, 120);
  if (!title) throw new HttpError(400, 'Judul halaman wajib diisi.');
  return { id: existing?.id || randomUUID(), title, slug: slugify(input.slug || title), category: textField(input.category, 50), content: textField(input.content, 20000), status: validateStatus(input.status || existing?.status || 'draft'), updatedAt: nowIso() };
}

function savePage(item) {
  db.prepare(`INSERT INTO pages (id,title,slug,category,content,status,updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,slug=excluded.slug,category=excluded.category,content=excluded.content,status=excluded.status,updated_at=excluded.updated_at`)
    .run(item.id,item.title,item.slug,item.category,item.content,item.status,item.updatedAt);
  return db.prepare('SELECT id,title,slug,category,content,status,updated_at AS updatedAt FROM pages WHERE id=?').get(item.id);
}

function cleanGallery(input, existing = null) {
  const title = textField(input.title, 120);
  if (!title) throw new HttpError(400, 'Judul media wajib diisi.');
  const mediaUrl = textField(input.mediaUrl, 300, existing?.media_url || '');
  if (!mediaUrl || (!mediaUrl.startsWith('/assets/') && !mediaUrl.startsWith('/uploads/') && !mediaUrl.startsWith('https://'))) throw new HttpError(400, 'Media harus berasal dari aset lokal atau URL HTTPS.');
  const mediaType = input.mediaType || existing?.media_type || 'image';
  if (!['image','video'].includes(mediaType)) throw new HttpError(400, 'Jenis media galeri tidak valid.');
  return { id: existing?.id || randomUUID(), title, mediaUrl, mediaType, altText: textField(input.altText, 180), status: validateStatus(input.status || existing?.status || 'draft'), updatedAt: nowIso() };
}

function saveGallery(item) {
  db.prepare(`INSERT INTO gallery (id,title,media_url,media_type,alt_text,status,updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,media_url=excluded.media_url,media_type=excluded.media_type,alt_text=excluded.alt_text,status=excluded.status,updated_at=excluded.updated_at`)
    .run(item.id,item.title,item.mediaUrl,item.mediaType,item.altText,item.status,item.updatedAt);
  return db.prepare('SELECT id,title,media_url AS mediaUrl,media_type AS mediaType,alt_text AS altText,status,updated_at AS updatedAt FROM gallery WHERE id=?').get(item.id);
}

function mediaExtension(mime, bytes) {
  if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return '.png';
  if (mime === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (mime === 'video/mp4' && bytes.toString('ascii', 4, 8) === 'ftyp') return '.mp4';
  if (mime === 'video/webm' && bytes.subarray(0, 4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))) return '.webm';
  return '';
}

function mimeForExtension(extension) {
  return ({ '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.mp4':'video/mp4','.webm':'video/webm','.md':'text/markdown; charset=utf-8','.ico':'image/x-icon' })[extension.toLowerCase()] || 'application/octet-stream';
}

function setSettings(patch, userId) {
  const allowed = ['villageName', 'location', 'heroTitle', 'heroDescription', 'heroImage', 'heroVideo', 'address', 'officeHours', 'phone', 'email', 'mapUrl', 'instagramUrl', 'facebookUrl', 'youtubeUrl', 'whatsappUrl'];
  const current = settingMap();
  const next = { ...current };
  for (const key of allowed) {
    if (!(key in patch)) continue;
    const value = textField(patch[key], key === 'heroDescription' ? 220 : key === 'heroTitle' ? 100 : 120);
    if (key === 'heroVideo' && value) {
      if (!value.startsWith('/uploads/')) {
        let url;
        try { url = new URL(value); } catch { throw new HttpError(400, 'URL video tidak valid.'); }
        if (url.protocol !== 'https:') throw new HttpError(400, 'URL video harus menggunakan HTTPS atau media yang diunggah ke website.');
      }
    }
    if (key === 'heroImage' && value && !(value.startsWith('/assets/') || value.startsWith('/uploads/'))) throw new HttpError(400, 'Gambar hero harus berasal dari media website.');
    if (key === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new HttpError(400, 'Alamat email tidak valid.');
    if (['mapUrl', 'instagramUrl', 'facebookUrl', 'youtubeUrl', 'whatsappUrl'].includes(key) && value) {
      let url;
      try { url = new URL(value); } catch { throw new HttpError(400, 'URL kanal resmi tidak valid.'); }
      if (url.protocol !== 'https:') throw new HttpError(400, 'URL kanal resmi harus menggunakan HTTPS.');
    }
    next[key] = value;
  }
  const update = db.prepare('INSERT INTO site_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at');
  Object.entries(next).forEach(([key, value]) => update.run(key, value, nowIso()));
  audit(userId, 'settings.updated', 'site_settings', '');
  return settingMap();
}

function cleanPost(input, userId, existing = null) {
  const title = textField(input.title, 120);
  if (!title) throw new HttpError(400, 'Judul berita wajib diisi.');
  const category = textField(input.category, 40, 'Berita');
  if (!['Berita', 'Pengumuman'].includes(category)) throw new HttpError(400, 'Kategori berita tidak valid.');
  const status = validateStatus(input.status || existing?.status || 'draft');
  const image = textField(input.image, 300, existing?.image || '/assets/berita-warga.jpg');
  if (image && !image.startsWith('/assets/') && !image.startsWith('/uploads/') && !image.startsWith('https://')) throw new HttpError(400, 'Gambar harus memakai URL HTTPS atau media website.');
  return {
    id: existing?.id || randomUUID(), title,
    slug: slugify(input.slug || title), category,
    date: validateDate(input.date || existing?.date || nowIso().slice(0, 10)),
    excerpt: textField(input.excerpt, 300), body: textField(input.body, 20000), image, status,
    authorId: existing?.author_id || userId, updatedAt: nowIso()
  };
}

function savePost(post) {
  db.prepare(`INSERT INTO posts (id,title,slug,category,date,excerpt,body,image,status,author_id,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,slug=excluded.slug,category=excluded.category,date=excluded.date,excerpt=excluded.excerpt,body=excluded.body,image=excluded.image,status=excluded.status,updated_at=excluded.updated_at`)
    .run(post.id,post.title,post.slug,post.category,post.date,post.excerpt,post.body,post.image,post.status,post.authorId,post.updatedAt);
  return db.prepare('SELECT id,title,slug,category,date,excerpt,body,image,status,updated_at AS updatedAt FROM posts WHERE id=?').get(post.id);
}

function cleanEvent(input, existing = null) {
  const name = textField(input.name, 100);
  if (!name) throw new HttpError(400, 'Nama agenda wajib diisi.');
  return {
    id: existing?.id || randomUUID(), name,
    date: validateDate(input.date || existing?.date),
    type: textField(input.type, 100), location: textField(input.location, 160),
    description: textField(input.description, 3000),
    status: validateStatus(input.status || existing?.status || 'published'), updatedAt: nowIso()
  };
}

function saveEvent(event) {
  db.prepare(`INSERT INTO events (id,name,date,type,location,description,status,updated_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,date=excluded.date,type=excluded.type,location=excluded.location,description=excluded.description,status=excluded.status,updated_at=excluded.updated_at`)
    .run(event.id,event.name,event.date,event.type,event.location,event.description,event.status,event.updatedAt);
  return db.prepare('SELECT id,name,date,type,location,description,status,updated_at AS updatedAt FROM events WHERE id=?').get(event.id);
}

function cleanService(input, existing = null) {
  const name = textField(input.name, 100);
  if (!name) throw new HttpError(400, 'Nama layanan wajib diisi.');
  return {
    id: existing?.id || randomUUID(), name, description: textField(input.description, 2000),
    requirements: textField(input.requirements, 5000), procedure: textField(input.procedure, 5000),
    serviceHours: textField(input.serviceHours, 180), contact: textField(input.contact, 180),
    status: validateStatus(input.status || existing?.status || 'published'), updatedAt: nowIso()
  };
}

function saveService(item) {
  db.prepare(`INSERT INTO services (id,name,description,requirements,procedure,service_hours,contact,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,requirements=excluded.requirements,procedure=excluded.procedure,service_hours=excluded.service_hours,contact=excluded.contact,status=excluded.status,updated_at=excluded.updated_at`)
    .run(item.id,item.name,item.description,item.requirements,item.procedure,item.serviceHours,item.contact,item.status,item.updatedAt);
  return db.prepare('SELECT id,name,description,requirements,procedure,service_hours AS serviceHours,contact,status,updated_at AS updatedAt FROM services WHERE id=?').get(item.id);
}

function cleanPotential(input, existing = null) {
  const title = textField(input.title, 100);
  if (!title) throw new HttpError(400, 'Nama potensi wajib diisi.');
  const image = textField(input.image, 300, existing?.image || '/assets/potensi-alam.jpg');
  if (image && !image.startsWith('/assets/') && !image.startsWith('/uploads/') && !image.startsWith('https://')) throw new HttpError(400, 'Gambar harus memakai URL HTTPS atau media website.');
  return { id: existing?.id || randomUUID(), title, category: textField(input.category, 50), description: textField(input.description, 3000), location: textField(input.location, 180), contact: textField(input.contact, 180), image, status: validateStatus(input.status || existing?.status || 'published'), updatedAt: nowIso() };
}

function savePotential(item) {
  db.prepare(`INSERT INTO potentials (id,title,category,description,location,contact,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,description=excluded.description,location=excluded.location,contact=excluded.contact,image=excluded.image,status=excluded.status,updated_at=excluded.updated_at`)
    .run(item.id,item.title,item.category,item.description,item.location,item.contact,item.image,item.status,item.updatedAt);
  return db.prepare('SELECT id,title,category,description,location,contact,image,status,updated_at AS updatedAt FROM potentials WHERE id=?').get(item.id);
}

async function uploadMedia(req, session) {
  const mime = String(req.headers['content-type'] || '').toLowerCase();
  const isImage = ['image/jpeg','image/png','image/webp'].includes(mime);
  const isVideo = ['video/mp4','video/webm'].includes(mime);
  if (!isImage && !isVideo) throw new HttpError(415, 'Format media tidak diizinkan.');
  const bytes = await readBody(req, isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES);
  const extension = mediaExtension(mime, bytes);
  if (!extension) throw new HttpError(415, 'Isi file tidak sesuai dengan format media yang dikirim.');
  const id = randomUUID();
  const name = `${id}${extension}`;
  const filePath = path.join(UPLOAD_DIR, name);
  await writeFile(filePath, bytes, { flag: 'wx' });
  const url = `/uploads/${name}`;
  const altText = textField(req.headers['x-media-alt'], 180);
  db.prepare('INSERT INTO media (id,file_name,file_url,mime_type,size,alt_text,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, name, url, mime, bytes.length, altText, session.user.id, nowIso());
  audit(session.user.id, 'media.uploaded', 'media', id);
  return { id, fileName: name, url, mimeType: mime, size: bytes.length, altText };
}

function setupSession(req, res, user) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  sessions.set(token, { userId: user.id, csrf, expiresAt: Date.now() + SESSION_MAX_AGE });
  res.setHeader('Set-Cookie', makeCookie(req, token));
  return { authenticated: true, user: userView(user), csrf };
}

function tooManyLogins(ip) {
  const record = loginAttempts.get(ip);
  return record && record.count >= 6 && record.until > Date.now();
}

function recordFailedLogin(ip) {
  const record = loginAttempts.get(ip);
  if (!record || record.until < Date.now()) loginAttempts.set(ip, { count: 1, until: Date.now() + 15 * 60 * 1000 });
  else record.count += 1;
}

function clearFailedLogin(ip) { loginAttempts.delete(ip); }

function apiPath(pathname) { return pathname.startsWith('/api/'); }

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/health') return json(res, 200, { status: 'ok' });
  if (req.method === 'GET' && pathname === '/api/site') {
    return json(res, 200, {
      settings: settingMap(), posts: listPosts({ publicOnly: true }),
      events: listEvents({ publicOnly: true }), services: listServices({ publicOnly: true }),
      potentials: listPotentials({ publicOnly: true }), pages: listPages({ publicOnly: true }),
      gallery: listGallery({ publicOnly: true })
    });
  }

  if (req.method === 'GET' && pathname === '/api/admin/session') {
    const session = currentSession(req);
    return json(res, 200, { authenticated: Boolean(session), setupRequired: countUsers() === 0, user: session ? userView(session.user) : null, csrf: session?.csrf || '' });
  }

  if (req.method === 'POST' && pathname === '/api/admin/setup') {
    if (!isLoopback(req) && process.env.ALLOW_REMOTE_SETUP !== '1') throw new HttpError(403, 'Pembuatan admin awal hanya dapat dilakukan dari perangkat server.');
    if (countUsers() !== 0) throw new HttpError(409, 'Admin sudah dibuat. Silakan masuk.');
    const input = await readJson(req);
    let user;
    try { user = createUser({ name: input.name, username: input.username, password: input.password, role: 'super_admin' }); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Nama pengguna sudah digunakan.'); }
    audit(user.id, 'user.bootstrap', 'users', user.id);
    return json(res, 201, setupSession(req, res, user));
  }

  if (req.method === 'POST' && pathname === '/api/admin/login') {
    const ip = requestIp(req);
    if (tooManyLogins(ip)) throw new HttpError(429, 'Terlalu banyak percobaan masuk. Coba lagi setelah 15 menit.');
    const input = await readJson(req);
    const username = textField(input.username, 40).toLowerCase();
    if (String(input.password || '').length > 256) throw new HttpError(401, 'Nama pengguna atau kata sandi tidak cocok.');
    const user = db.prepare('SELECT id,name,username,role,active,password_hash FROM users WHERE username=?').get(username);
    const passwordMatches = verifyPassword(String(input.password || ''), user?.password_hash || DUMMY_PASSWORD_HASH);
    const valid = Boolean(user && user.active && passwordMatches);
    if (!valid) {
      recordFailedLogin(ip);
      throw new HttpError(401, 'Nama pengguna atau kata sandi tidak cocok.');
    }
    clearFailedLogin(ip);
    audit(user.id, 'auth.login', 'users', user.id);
    return json(res, 200, setupSession(req, res, user));
  }

  const session = requireAuth(req);
  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    requireCsrf(req, session);
    sessions.delete(session.token);
    audit(session.user.id, 'auth.logout', 'users', session.user.id);
    return json(res, 200, { authenticated: false }, { 'Set-Cookie': makeCookie(req, '', 0) });
  }
  if (req.method !== 'GET') requireCsrf(req, session);

  if (req.method === 'GET' && pathname === '/api/admin/posts') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: listPosts() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/posts') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if (input.status === 'published') requireRole(session, ['super_admin','editor']);
    let post;
    try { post = savePost(cleanPost(input, session.user.id)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug berita sudah digunakan.'); }
    audit(session.user.id, 'post.created', 'posts', post.id);
    return json(res, 201, { item: post });
  }
  const postRoute = pathname.match(/^\/api\/admin\/posts\/([^/]+)$/);
  if (postRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(postRoute[1]);
    const existing = db.prepare('SELECT * FROM posts WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Berita tidak ditemukan.');
    if (req.method === 'PUT') {
      requireRole(session, ['super_admin','content_admin','editor']);
      const input = await readJson(req);
      if (input.status === 'published') requireRole(session, ['super_admin','editor']);
      let item;
      try { item = savePost(cleanPost(input, session.user.id, existing)); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug berita sudah digunakan.'); }
      audit(session.user.id, 'post.updated', 'posts', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      db.prepare('DELETE FROM posts WHERE id=?').run(id);
      audit(session.user.id, 'post.deleted', 'posts', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/events') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: listEvents() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/events') {
    requireRole(session, ['super_admin','content_admin']);
    const input = await readJson(req);
    const event = saveEvent(cleanEvent(input));
    audit(session.user.id, 'event.created', 'events', event.id);
    return json(res, 201, { item: event });
  }
  const eventRoute = pathname.match(/^\/api\/admin\/events\/([^/]+)$/);
  if (eventRoute) {
    requireRole(session, ['super_admin','content_admin']);
    const id = decodeURIComponent(eventRoute[1]);
    const existing = db.prepare('SELECT * FROM events WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Agenda tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = saveEvent(cleanEvent(await readJson(req), existing));
      audit(session.user.id, 'event.updated', 'events', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      db.prepare('DELETE FROM events WHERE id=?').run(id);
      audit(session.user.id, 'event.deleted', 'events', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/services') {
    requireRole(session, ['super_admin','content_admin','service_officer']);
    return json(res, 200, { items: listServices() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/services') {
    requireRole(session, ['super_admin','service_officer']);
    const item = saveService(cleanService(await readJson(req)));
    audit(session.user.id, 'service.created', 'services', item.id);
    return json(res, 201, { item });
  }
  const serviceRoute = pathname.match(/^\/api\/admin\/services\/([^/]+)$/);
  if (serviceRoute) {
    requireRole(session, ['super_admin','service_officer']);
    const id = decodeURIComponent(serviceRoute[1]);
    const existing = db.prepare('SELECT * FROM services WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Layanan tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = saveService(cleanService(await readJson(req), existing));
      audit(session.user.id, 'service.updated', 'services', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      db.prepare('DELETE FROM services WHERE id=?').run(id);
      audit(session.user.id, 'service.deleted', 'services', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/potentials') {
    requireRole(session, ['super_admin','content_admin']);
    return json(res, 200, { items: listPotentials() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/potentials') {
    requireRole(session, ['super_admin','content_admin']);
    const item = savePotential(cleanPotential(await readJson(req)));
    audit(session.user.id, 'potential.created', 'potentials', item.id);
    return json(res, 201, { item });
  }
  const potentialRoute = pathname.match(/^\/api\/admin\/potentials\/([^/]+)$/);
  if (potentialRoute) {
    requireRole(session, ['super_admin','content_admin']);
    const id = decodeURIComponent(potentialRoute[1]);
    const existing = db.prepare('SELECT * FROM potentials WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Potensi desa tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = savePotential(cleanPotential(await readJson(req), existing));
      audit(session.user.id, 'potential.updated', 'potentials', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      db.prepare('DELETE FROM potentials WHERE id=?').run(id);
      audit(session.user.id, 'potential.deleted', 'potentials', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/pages') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: listPages() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/pages') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if (input.status === 'published') requireRole(session, ['super_admin','editor']);
    let item;
    try { item = savePage(cleanPage(input)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug halaman sudah digunakan.'); }
    audit(session.user.id, 'page.created', 'pages', item.id);
    return json(res, 201, { item });
  }
  const pageRoute = pathname.match(/^\/api\/admin\/pages\/([^/]+)$/);
  if (pageRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(pageRoute[1]);
    const existing = db.prepare('SELECT * FROM pages WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Halaman tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if (input.status === 'published') requireRole(session, ['super_admin','editor']);
      let item;
      try { item = savePage(cleanPage(input, existing)); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug halaman sudah digunakan.'); }
      audit(session.user.id, 'page.updated', 'pages', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      db.prepare('DELETE FROM pages WHERE id=?').run(id);
      audit(session.user.id, 'page.deleted', 'pages', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/gallery') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: listGallery() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/gallery') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if (input.status === 'published') requireRole(session, ['super_admin','editor']);
    const item = saveGallery(cleanGallery(input));
    audit(session.user.id, 'gallery.created', 'gallery', item.id);
    return json(res, 201, { item });
  }
  const galleryRoute = pathname.match(/^\/api\/admin\/gallery\/([^/]+)$/);
  if (galleryRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(galleryRoute[1]);
    const existing = db.prepare('SELECT * FROM gallery WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Media galeri tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if (input.status === 'published') requireRole(session, ['super_admin','editor']);
      const item = saveGallery(cleanGallery(input, existing));
      audit(session.user.id, 'gallery.updated', 'gallery', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      db.prepare('DELETE FROM gallery WHERE id=?').run(id);
      audit(session.user.id, 'gallery.deleted', 'gallery', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/settings') {
    requireRole(session, ['super_admin']);
    return json(res, 200, { settings: settingMap() });
  }
  if (req.method === 'PUT' && pathname === '/api/admin/settings') {
    requireRole(session, ['super_admin']);
    const settings = setSettings(await readJson(req), session.user.id);
    return json(res, 200, { settings });
  }

  if (req.method === 'POST' && pathname === '/api/admin/media') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const item = await uploadMedia(req, session);
    return json(res, 201, { item });
  }
  if (req.method === 'GET' && pathname === '/api/admin/media') {
    requireRole(session, ['super_admin','content_admin']);
    const items = db.prepare('SELECT id,file_name AS fileName,file_url AS url,mime_type AS mimeType,size,alt_text AS altText,created_at AS createdAt FROM media ORDER BY created_at DESC').all();
    return json(res, 200, { items });
  }

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    requireRole(session, ['super_admin']);
    const items = db.prepare('SELECT id,name,username,role,active,created_at AS createdAt FROM users ORDER BY created_at').all();
    return json(res, 200, { items });
  }
  if (req.method === 'POST' && pathname === '/api/admin/users') {
    requireRole(session, ['super_admin']);
    const input = await readJson(req);
    let user;
    try { user = createUser(input); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Nama pengguna sudah digunakan.'); }
    audit(session.user.id, 'user.created', 'users', user.id);
    return json(res, 201, { item: user });
  }
  const userRoute = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userRoute) {
    requireRole(session, ['super_admin']);
    const id = decodeURIComponent(userRoute[1]);
    const existing = db.prepare('SELECT id,name,username,role,active FROM users WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Pengguna tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if (input.role && !roles.has(input.role)) throw new HttpError(400, 'Peran pengguna tidak dikenal.');
      if (id === session.user.id && input.role && input.role !== existing.role) throw new HttpError(400, 'Ubah peran akun dari akun super admin lain.');
      const active = input.active === undefined ? existing.active : Number(Boolean(input.active));
      if (id === session.user.id && active === 0) throw new HttpError(400, 'Akun yang sedang digunakan tidak dapat dinonaktifkan.');
      if (existing.role === 'super_admin' && active === 0 && db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_admin' AND active=1").get().count <= 1) throw new HttpError(400, 'Setidaknya satu super admin harus tetap aktif.');
      if (existing.role === 'super_admin' && input.role && input.role !== 'super_admin' && existing.active && db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_admin' AND active=1").get().count <= 1) throw new HttpError(400, 'Buat super admin lain yang aktif sebelum mengubah peran akun ini.');
      if (input.password) {
        if (String(input.password).length < 14 || String(input.password).length > 256) throw new HttpError(400, 'Kata sandi harus memiliki 14–256 karakter.');
      }
      db.prepare('UPDATE users SET name=?,role=?,active=? WHERE id=?').run(textField(input.name, 80, existing.name) || existing.name, input.role || existing.role, active, id);
      if (input.password) {
        db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(input.password), id);
      }
      const item = db.prepare('SELECT id,name,username,role,active,created_at AS createdAt FROM users WHERE id=?').get(id);
      audit(session.user.id, 'user.updated', 'users', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      if (id === session.user.id) throw new HttpError(400, 'Akun yang sedang digunakan tidak dapat dihapus.');
      if (existing.role === 'super_admin' && db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_admin' AND active=1").get().count <= 1) throw new HttpError(400, 'Setidaknya satu super admin harus tetap aktif.');
      db.prepare('DELETE FROM users WHERE id=?').run(id);
      audit(session.user.id, 'user.deleted', 'users', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    requireRole(session, ['super_admin']);
    const items = db.prepare(`SELECT audit_logs.id,audit_logs.action,audit_logs.entity_type AS entityType,audit_logs.entity_id AS entityId,audit_logs.created_at AS createdAt,users.username
      FROM audit_logs LEFT JOIN users ON users.id=audit_logs.user_id ORDER BY audit_logs.created_at DESC LIMIT 100`).all();
    return json(res, 200, { items });
  }

  throw new HttpError(404, 'Endpoint tidak ditemukan.');
}

const blockedStatic = new Set(['server.mjs', 'package.json', 'package-lock.json']);
async function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'Alamat halaman tidak valid.'); }
  if (decoded.includes('\0') || decoded.includes('\\')) throw new HttpError(400, 'Alamat halaman tidak valid.');
  const requested = decoded === '/' ? '/index.html' : decoded;
  const segments = requested.split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.') || segment === 'data' || segment === 'node_modules')) throw new HttpError(404, 'Halaman tidak ditemukan.');
  if (segments.length === 1 && blockedStatic.has(segments[0])) throw new HttpError(404, 'Halaman tidak ditemukan.');
  const base = requested.startsWith('/uploads/') ? UPLOAD_DIR : ROOT;
  const relative = requested.startsWith('/uploads/') ? requested.slice('/uploads/'.length) : requested.replace(/^\//, '');
  const filePath = path.resolve(base, relative);
  if (filePath !== base && !filePath.startsWith(`${base}${path.sep}`)) throw new HttpError(404, 'Halaman tidak ditemukan.');
  if (blockedStatic.has(path.basename(filePath))) throw new HttpError(404, 'Halaman tidak ditemukan.');
  let info;
  try { info = await stat(filePath); } catch { throw new HttpError(404, 'Halaman tidak ditemukan.'); }
  if (!info.isFile()) throw new HttpError(404, 'Halaman tidak ditemukan.');
  const extension = path.extname(filePath);
  const isVideo = ['.mp4','.webm'].includes(extension.toLowerCase());
  if (isVideo && req.headers.range) {
    const match = String(req.headers.range).match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
      res.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    const suffixLength = match[1] ? null : Number(match[2]);
    const start = match[1] ? Number(match[1]) : Math.max(0, info.size - suffixLength);
    const end = match[2] && match[1] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= info.size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': mimeForExtension(extension), 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Accept-Ranges': 'bytes',
      'Cache-Control': requested.startsWith('/uploads/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': mimeForExtension(extension),
    'Content-Length': info.size,
    ...(isVideo ? { 'Accept-Ranges': 'bytes' } : {}),
    'Cache-Control': requested.startsWith('/uploads/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  createReadStream(filePath).pipe(res);
}

function securityHeaders(res, req) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secureCookie(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; media-src 'self' https:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res, req);
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (apiPath(url.pathname)) await handleApi(req, res, url);
    else await serveStatic(req, res, url.pathname);
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    if (!(error instanceof HttpError)) {
      if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') error = new HttpError(409, 'Data dengan nama atau slug tersebut sudah ada.');
      else {
        console.error(error);
        error = new HttpError(500, 'Terjadi kesalahan pada server.');
      }
    }
    if (apiPath(new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname)) json(res, error.status, { error: error.message });
    else {
      const body = `${error.status} ${error.message}`;
      res.writeHead(error.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Website Desa berjalan pada http://${HOST}:${PORT}`);
  if (countUsers() === 0) console.log('Belum ada admin. Buat akun dari halaman admin pada perangkat server (localhost) atau set ADMIN_USERNAME dan ADMIN_PASSWORD.');
  console.log(`Database: ${DB_PATH}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
