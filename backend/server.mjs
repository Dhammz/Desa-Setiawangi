import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { put as putBlob } from '@vercel/blob';
import { handleUpload as handleBlobUpload } from '@vercel/blob/client';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SERVER_DIR, '..');
const WEB_DIR = path.join(ROOT, 'web');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads'));
const DB_PATH = path.join(DATA_DIR, 'desa.sqlite');
const HOST = process.env.HOST || (process.env.VERCEL ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(process.env.PORT || 8000);
const SESSION_MAX_AGE = 12 * 60 * 60 * 1000;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const SESSION_COOKIE = 'desa_session';
const BCRYPT_COST = 12;
const BCRYPT_PREFIX = 'bcrypt-sha256$';
const roles = new Set(['super_admin', 'content_admin', 'editor', 'service_officer']);
const apiRateLimits = new Map();
let apiRequestCount = 0;
const usePostgres = Boolean(process.env.DATABASE_URL);

if (process.env.VERCEL === '1' && !usePostgres) throw new Error('DATABASE_URL wajib diatur untuk deploy Vercel.');
if (process.env.VERCEL === '1' && !process.env.BLOB_READ_WRITE_TOKEN) throw new Error('BLOB_READ_WRITE_TOKEN wajib diatur untuk deploy Vercel.');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

if (!usePostgres) {
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(UPLOAD_DIR, { recursive: true });
}

const pgPool = usePostgres ? new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }) : null;
const sqliteDb = usePostgres ? null : new DatabaseSync(DB_PATH, { timeout: 5000 });

function postgresSql(sql) {
  let index = 0;
  let result = sql.replace(/\?/g, () => `$${++index}`);
  if (/^\s*INSERT OR IGNORE INTO/i.test(result)) result = result.replace(/^\s*INSERT OR IGNORE INTO/i, 'INSERT INTO').trimEnd() + ' ON CONFLICT DO NOTHING';
  return result;
}

const db = {
  prepare(sql) {
    return {
      all: async (...params) => usePostgres ? (await pgPool.query(postgresSql(sql), params)).rows : sqliteDb.prepare(sql).all(...params),
      get: async (...params) => usePostgres ? (await pgPool.query(postgresSql(sql), params)).rows[0] : sqliteDb.prepare(sql).get(...params),
      run: async (...params) => usePostgres ? pgPool.query(postgresSql(sql), params) : sqliteDb.prepare(sql).run(...params)
    };
  },
  async exec(sql) {
    if (usePostgres) return pgPool.query(sql.replace(/^\s*PRAGMA[^;]*;/gim, ''));
    return sqliteDb.exec(sql);
  },
  async close() {
    if (usePostgres) return pgPool.end();
    return sqliteDb.close();
  }
};

await db.exec(`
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
    alt_text TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Lainnya',
    description TEXT NOT NULL DEFAULT '', date TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK(status IN ('draft','published','archived')), updated_at TEXT NOT NULL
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
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    ip TEXT PRIMARY KEY, count INTEGER NOT NULL, until_at BIGINT NOT NULL
  );
`);

const galleryColumns = [
  ['category', "TEXT NOT NULL DEFAULT 'Lainnya'"],
  ['description', "TEXT NOT NULL DEFAULT ''"],
  ['date', "TEXT NOT NULL DEFAULT ''"],
  ['sort_order', 'INTEGER NOT NULL DEFAULT 0']
];
if (usePostgres) {
  for (const [column, definition] of galleryColumns) {
    await db.exec(`ALTER TABLE gallery ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
  }
} else {
  const existingColumns = new Set((await db.prepare('PRAGMA table_info(gallery)').all()).map((column) => column.name));
  for (const [column, definition] of galleryColumns) {
    if (!existingColumns.has(column)) await db.exec(`ALTER TABLE gallery ADD COLUMN ${column} ${definition}`);
  }
}
await db.prepare("UPDATE gallery SET status='draft' WHERE alt_text LIKE ?").run('%foto contoh%');

const nowIso = () => new Date().toISOString();
const countUsers = async () => Number((await db.prepare('SELECT COUNT(*) AS count FROM users').get()).count);

function bcryptInput(password) {
  // Hash first so bcrypt's 72-byte input limit never truncates long passphrases.
  return `desa-password:${createHash('sha256').update(String(password), 'utf8').digest('base64')}`;
}

async function hashPassword(password) {
  return `${BCRYPT_PREFIX}${await bcrypt.hash(bcryptInput(password), BCRYPT_COST)}`;
}

function isBcryptHash(stored) {
  return String(stored || '').startsWith(BCRYPT_PREFIX) || /^\$2[aby]\$\d\d\$/.test(String(stored || ''));
}

async function verifyPassword(password, stored) {
  const value = String(stored || '');
  let bcryptHash = DUMMY_PASSWORD_HASH.slice(BCRYPT_PREFIX.length);
  let bcryptValue = bcryptInput(password);
  let legacySalt = DUMMY_SCRYPT_SALT;
  let legacyHash = DUMMY_SCRYPT_HASH;

  if (value.startsWith(BCRYPT_PREFIX)) {
    bcryptHash = value.slice(BCRYPT_PREFIX.length);
  } else if (/^\$2[aby]\$\d\d\$/.test(value)) {
    bcryptHash = value;
    bcryptValue = String(password);
  } else {
    // Accept the original scrypt format for existing accounts; successful logins
    // are upgraded to bcrypt below. Always perform both hash checks so a legacy
    // account does not make username enumeration easier through timing.
    const [saltHex, hashHex] = value.split('.');
    if (/^[0-9a-f]{32}$/i.test(saltHex || '') && /^[0-9a-f]{128}$/i.test(hashHex || '')) {
      legacySalt = Buffer.from(saltHex, 'hex');
      legacyHash = Buffer.from(hashHex, 'hex');
    }
  }

  try {
    const [bcryptMatches, legacyMatches] = await Promise.all([
      bcrypt.compare(bcryptValue, bcryptHash),
      Promise.resolve().then(() => {
        const actual = scryptSync(password, legacySalt, legacyHash.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
        return legacyHash.length === actual.length && timingSafeEqual(legacyHash, actual);
      })
    ]);
    return bcryptMatches || legacyMatches;
  } catch {
    return false;
  }
}

const DUMMY_PASSWORD_HASH = `${BCRYPT_PREFIX}${await bcrypt.hash(bcryptInput(randomBytes(24).toString('hex')), BCRYPT_COST)}`;
const DUMMY_SCRYPT_SALT = randomBytes(16);
const DUMMY_SCRYPT_HASH = scryptSync(randomBytes(24).toString('hex'), DUMMY_SCRYPT_SALT, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

async function createUser({ name, username, password, role = 'super_admin' }) {
  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(normalizedUsername)) throw new HttpError(400, 'Nama pengguna harus 3–40 karakter (huruf, angka, titik, garis bawah, atau tanda hubung).');
  if (String(password || '').length < 14 || String(password).length > 256) throw new HttpError(400, 'Kata sandi harus memiliki 14–256 karakter.');
  if (!roles.has(role)) throw new HttpError(400, 'Peran pengguna tidak dikenal.');
  const user = {
    id: randomUUID(), name: String(name || '').trim().slice(0, 80) || normalizedUsername,
    username: normalizedUsername, role, created_at: nowIso()
  };
  await db.prepare('INSERT INTO users (id,name,username,password_hash,role,active,created_at) VALUES (?,?,?,?,?,1,?)')
    .run(user.id, user.name, user.username, await hashPassword(password), role, user.created_at);
  return user;
}

async function seedData() {
  if (Number((await db.prepare('SELECT COUNT(*) AS count FROM posts').get()).count) === 0) {
    const seedPosts = [
      ['sambut-musim-tanam', 'Gotong royong, cara sederhana menjaga kebersamaan', 'Berita', '2026-11-18', 'Warga berkumpul merawat lingkungan dan mempererat tali silaturahmi di sekitar desa.', 'Kebersamaan tumbuh dari hal-hal yang dilakukan bersama. Kegiatan warga seperti kerja bakti, musyawarah, dan saling membantu menjadi bagian penting dari kehidupan desa.\n\nCatatan ini merupakan contoh konten. Ganti dengan berita desa yang telah diverifikasi.', '/assets/berita-warga.jpg'],
      ['layanan-desa', 'Informasi persyaratan layanan kini lebih mudah ditemukan', 'Pengumuman', '2026-11-12', 'Kenali alur dan dokumen yang perlu disiapkan sebelum mengunjungi kantor desa.', 'Warga dapat membaca informasi persyaratan dan prosedur layanan melalui halaman Layanan. Hubungi kantor desa untuk memastikan persyaratan terbaru sebelum berkunjung.\n\nInformasi ini contoh dan harus disesuaikan dengan SOP resmi desa.', '/assets/potensi-alam.jpg'],
      ['potensi-lokal', 'Mengenal potensi lokal yang tumbuh dari desa', 'Berita', '2026-11-04', 'Alam, hasil bumi, dan karya warga menyimpan banyak cerita untuk dikenalkan.', 'Potensi desa hadir dalam berbagai bentuk: bentang alam, pertanian, budaya, hingga usaha warga. Artikel ini hanya contoh konten untuk template.', '/assets/potensi-pertanian.jpg']
    ];
    const insert = db.prepare('INSERT OR IGNORE INTO posts (id,title,slug,category,date,excerpt,body,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const [id, title, category, date, excerpt, body, image] of seedPosts) await insert.run(id, title, id, category, date, excerpt, body, image, 'published', nowIso());
  }
  if (Number((await db.prepare('SELECT COUNT(*) AS count FROM events').get()).count) === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO events (id,name,date,type,location,description,status,updated_at) VALUES (?,?,?,?,?,?,?,?)');
    const events = [
      ['warga-1', 'Musyawarah warga', '2026-12-18', 'Pertemuan warga · contoh agenda', '', '', 'published'],
      ['warga-2', 'Pasar karya lokal', '2026-12-22', 'Kegiatan masyarakat · contoh agenda', '', '', 'published'],
      ['warga-3', 'Kegiatan bersih lingkungan', '2027-01-05', 'Gotong royong · contoh agenda', '', '', 'published']
    ];
    for (const event of events) await insert.run(...event, nowIso());
  }
  if (Number((await db.prepare('SELECT COUNT(*) AS count FROM services').get()).count) === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO services (id,name,description,requirements,procedure,service_hours,contact,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    const services = [
      ['surat-pengantar', 'Surat pengantar', 'Informasi layanan surat pengantar desa.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published'],
      ['surat-keterangan', 'Surat keterangan', 'Informasi layanan surat keterangan.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published'],
      ['administrasi-warga', 'Administrasi warga', 'Informasi administrasi warga.', 'Syarat mengikuti ketentuan resmi desa.', 'Hubungi kantor desa untuk alur layanan.', '[Jam pelayanan resmi]', '[Kontak petugas]', 'published']
    ];
    for (const service of services) await insert.run(...service, nowIso());
  }
  if (Number((await db.prepare('SELECT COUNT(*) AS count FROM potentials').get()).count) === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO potentials (id,title,category,description,location,contact,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    const potentials = [
      ['wisata-alam', 'Wisata alam', 'Wisata', 'Tambahkan informasi lokasi, fasilitas, dan akses wisata desa.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/potensi-wisata.jpg', 'published'],
      ['pertanian', 'Pertanian', 'Pertanian', 'Tambahkan cerita hasil bumi dan kelompok tani setempat.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/potensi-pertanian.jpg', 'published'],
      ['umkm', 'Karya warga & UMKM', 'UMKM', 'Tambahkan informasi produk dan kontak pelaku usaha.', '[Lokasi potensi]', '[Kontak pengelola]', '/assets/berita-warga.jpg', 'published']
    ];
    for (const item of potentials) await insert.run(...item, nowIso());
  }
  if (Number((await db.prepare('SELECT COUNT(*) AS count FROM pages').get()).count) === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO pages (id,title,slug,category,content,status,updated_at) VALUES (?,?,?,?,?,?,?)');
    const pages = [
      ['sejarah', 'Sejarah desa', 'sejarah-desa', 'Profil', 'Tambahkan sejarah desa yang telah diverifikasi oleh pemerintah desa.', 'published'],
      ['visi-misi', 'Visi dan misi', 'visi-misi', 'Profil', 'Tambahkan visi dan misi resmi desa.', 'published'],
      ['geografi', 'Kondisi geografis', 'kondisi-geografis', 'Profil', 'Tambahkan kondisi dan batas wilayah yang telah diverifikasi.', 'published'],
      ['demografi', 'Demografi', 'demografi', 'Profil', 'Tambahkan ringkasan data demografi yang boleh dipublikasikan.', 'draft'],
      ['struktur-pemerintahan', 'Struktur pemerintahan', 'struktur-pemerintahan', 'Pemerintahan', 'Tambahkan nama, jabatan, dan lembaga pemerintahan desa yang telah disetujui untuk dipublikasikan.', 'published']
    ];
    for (const page of pages) await insert.run(...page, nowIso());
  }
  const defaults = {
    villageName: 'Desa Setiawangi', location: 'DESA SETIAWANGI - KABUPATEN TASIKMALAYA',
    heroTitle: 'Kenali desa,\ntemukan ceritanya.',
    heroDescription: 'Ruang untuk mengenal kehidupan, layanan, dan potensi yang tumbuh bersama masyarakat desa.',
    heroImage: '/assets/hero-sawah.jpg', heroVideo: '',
    address: '[Alamat Kantor Desa], [Kabupaten/Kota]', officeHours: 'Senin–Jumat · [Jam pelayanan resmi]',
    phone: '[Nomor telepon resmi]', email: 'info@desa.id', mapUrl: '',
    instagramUrl: '', facebookUrl: '', youtubeUrl: '', whatsappUrl: ''
  };
  const putSetting = db.prepare('INSERT OR IGNORE INTO site_settings (key,value,updated_at) VALUES (?,?,?)');
  for (const [key, value] of Object.entries(defaults)) await putSetting.run(key, value, nowIso());
  const migrateLegacySetting = db.prepare('UPDATE site_settings SET value=?, updated_at=? WHERE key=? AND value=?');
  await migrateLegacySetting.run('Desa Setiawangi', nowIso(), 'villageName', 'Desa Wanasari');
  await migrateLegacySetting.run('DESA SETIAWANGI - KABUPATEN TASIKMALAYA', nowIso(), 'location', 'DESA WANASARI · INDONESIA');
}

await seedData();

if (await countUsers() === 0 && process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  try {
    const admin = await createUser({ name: process.env.ADMIN_NAME || 'Administrator', username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD, role: 'super_admin' });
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
  const candidate = process.env.VERCEL ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const forwarded = isIP(candidate) ? candidate : '';
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function sessionTokenHash(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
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
    if (item.slice(0, separator).trim() === name) {
      try { return decodeURIComponent(item.slice(separator + 1).trim()); }
      catch { return ''; }
    }
  }
  return '';
}

function secureCookie(req) {
  return Boolean(req.socket.encrypted || ((process.env.TRUST_PROXY === '1' || process.env.VERCEL === '1') && req.headers['x-forwarded-proto'] === 'https'));
}

function makeCookie(req, token, ageSeconds = SESSION_MAX_AGE / 1000) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${ageSeconds}${secureCookie(req) ? '; Secure' : ''}`;
}

async function currentSession(req) {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = sessionTokenHash(token);
  let record = await db.prepare('SELECT user_id AS userId,csrf,expires_at AS expiresAt FROM sessions WHERE token=?').get(tokenHash);
  if (!record) {
    // Upgrade sessions created before tokens were hashed at rest.
    record = await db.prepare('SELECT user_id AS userId,csrf,expires_at AS expiresAt FROM sessions WHERE token=?').get(token);
    if (record) {
      await db.prepare('UPDATE sessions SET token=? WHERE token=?').run(tokenHash, token);
    }
  }
  if (!record || Date.parse(record.expiresAt) < Date.now()) {
    if (record) await db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash);
    return null;
  }
  const user = await db.prepare('SELECT id,name,username,role,active FROM users WHERE id = ?').get(record.userId);
  if (!user || !user.active) {
    await db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash);
    return null;
  }
  return { tokenHash, csrf: record.csrf, user };
}

async function requireAuth(req) {
  const session = await currentSession(req);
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

async function audit(userId, action, entityType, entityId = '') {
  await db.prepare('INSERT INTO audit_logs (id,user_id,action,entity_type,entity_id,created_at) VALUES (?,?,?,?,?,?)')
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

async function settingMap() {
  return Object.fromEntries((await db.prepare('SELECT key,value FROM site_settings').all()).map((row) => [row.key, row.value]));
}

async function listPosts({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,slug,category,date,excerpt,body,image,status,updated_at AS updatedAt FROM posts ${where} ORDER BY date DESC, updated_at DESC`).all();
}

async function listEvents({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,name,date,type,location,description,status,updated_at AS updatedAt FROM events ${where} ORDER BY date ASC`).all();
}

async function listServices({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,name,description,requirements,procedure,service_hours AS serviceHours,contact,status,updated_at AS updatedAt FROM services ${where} ORDER BY name`).all();
}

async function listPotentials({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,category,description,location,contact,image,status,updated_at AS updatedAt FROM potentials ${where} ORDER BY title`).all();
}

async function listPages({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,slug,category,content,status,updated_at AS updatedAt FROM pages ${where} ORDER BY category,title`).all();
}

async function listGallery({ publicOnly = false } = {}) {
  const where = publicOnly ? "WHERE status = 'published'" : '';
  return db.prepare(`SELECT id,title,category,description,date,sort_order AS sortOrder,media_url AS mediaUrl,media_type AS mediaType,alt_text AS altText,status,updated_at AS updatedAt FROM gallery ${where} ORDER BY sort_order,date DESC,updated_at DESC`).all();
}

function cleanPage(input, existing = null) {
  const title = textField(input.title, 120);
  if (!title) throw new HttpError(400, 'Judul halaman wajib diisi.');
  return { id: existing?.id || randomUUID(), title, slug: slugify(input.slug || title), category: textField(input.category, 50), content: textField(input.content, 20000), status: validateStatus(input.status || existing?.status || 'draft'), updatedAt: nowIso() };
}

async function savePage(item) {
  await db.prepare(`INSERT INTO pages (id,title,slug,category,content,status,updated_at) VALUES (?,?,?,?,?,?,?)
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
  const category = textField(input.category, 40, existing?.category || 'Lainnya') || 'Lainnya';
  if (!['Kegiatan Desa','Pembangunan Desa','Lingkungan dan Alam','Kegiatan Masyarakat','Infrastruktur Desa','Lainnya'].includes(category)) throw new HttpError(400, 'Kategori galeri tidak valid.');
  const date = textField(input.date, 10, existing?.date || '');
  if (date) validateDate(date);
  const sortOrder = Number(input.sortOrder ?? existing?.sort_order ?? 0);
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) throw new HttpError(400, 'Urutan galeri harus berupa angka 0 sampai 10000.');
  const altText = textField(input.altText, 180);
  const status = validateStatus(input.status || existing?.status || 'draft');
  if (mediaType === 'image' && status === 'published' && !altText) throw new HttpError(400, 'Teks alternatif wajib diisi sebelum foto diterbitkan.');
  return { id: existing?.id || randomUUID(), title, category, description: textField(input.description, 1000), date, sortOrder, mediaUrl, mediaType, altText, status, updatedAt: nowIso() };
}

async function saveGallery(item) {
  await db.prepare(`INSERT INTO gallery (id,title,media_url,media_type,alt_text,category,description,date,sort_order,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,media_url=excluded.media_url,media_type=excluded.media_type,alt_text=excluded.alt_text,category=excluded.category,description=excluded.description,date=excluded.date,sort_order=excluded.sort_order,status=excluded.status,updated_at=excluded.updated_at`)
    .run(item.id,item.title,item.mediaUrl,item.mediaType,item.altText,item.category,item.description,item.date,item.sortOrder,item.status,item.updatedAt);
  return db.prepare('SELECT id,title,category,description,date,sort_order AS sortOrder,media_url AS mediaUrl,media_type AS mediaType,alt_text AS altText,status,updated_at AS updatedAt FROM gallery WHERE id=?').get(item.id);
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

async function setSettings(patch, userId) {
  const allowed = ['villageName', 'location', 'heroTitle', 'heroDescription', 'heroImage', 'heroVideo', 'address', 'officeHours', 'phone', 'email', 'mapUrl', 'instagramUrl', 'facebookUrl', 'youtubeUrl', 'whatsappUrl'];
  const current = await settingMap();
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
    if (key === 'heroImage' && value && !(value.startsWith('/assets/') || value.startsWith('/uploads/') || value.startsWith('https://'))) throw new HttpError(400, 'Gambar hero harus berasal dari media website atau URL HTTPS.');
    if (key === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new HttpError(400, 'Alamat email tidak valid.');
    if (['mapUrl', 'instagramUrl', 'facebookUrl', 'youtubeUrl', 'whatsappUrl'].includes(key) && value) {
      let url;
      try { url = new URL(value); } catch { throw new HttpError(400, 'URL kanal resmi tidak valid.'); }
      if (url.protocol !== 'https:') throw new HttpError(400, 'URL kanal resmi harus menggunakan HTTPS.');
    }
    next[key] = value;
  }
  const update = db.prepare('INSERT INTO site_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at');
  for (const [key, value] of Object.entries(next)) await update.run(key, value, nowIso());
  await audit(userId, 'settings.updated', 'site_settings', '');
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

async function savePost(post) {
  await db.prepare(`INSERT INTO posts (id,title,slug,category,date,excerpt,body,image,status,author_id,updated_at)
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

async function saveEvent(event) {
  await db.prepare(`INSERT INTO events (id,name,date,type,location,description,status,updated_at) VALUES (?,?,?,?,?,?,?,?)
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

async function saveService(item) {
  await db.prepare(`INSERT INTO services (id,name,description,requirements,procedure,service_hours,contact,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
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

async function savePotential(item) {
  await db.prepare(`INSERT INTO potentials (id,title,category,description,location,contact,image,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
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
  const url = process.env.BLOB_READ_WRITE_TOKEN
    ? (await putBlob(name, bytes, { access: 'public', contentType: mime, token: process.env.BLOB_READ_WRITE_TOKEN, addRandomSuffix: false })).url
    : `/uploads/${name}`;
  if (!process.env.BLOB_READ_WRITE_TOKEN) await writeFile(path.join(UPLOAD_DIR, name), bytes, { flag: 'wx' });
  const altText = textField(req.headers['x-media-alt'], 180);
  await db.prepare('INSERT INTO media (id,file_name,file_url,mime_type,size,alt_text,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, name, url, mime, bytes.length, altText, session.user.id, nowIso());
  await audit(session.user.id, 'media.uploaded', 'media', id);
  return { id, fileName: name, url, mimeType: mime, size: bytes.length, altText };
}

async function setupSession(req, res, user) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE).toISOString();
  await db.prepare('INSERT INTO sessions (token,user_id,csrf,expires_at) VALUES (?,?,?,?)').run(sessionTokenHash(token), user.id, csrf, expiresAt);
  res.setHeader('Set-Cookie', makeCookie(req, token));
  return { authenticated: true, user: userView(user), csrf, clientUploads: process.env.VERCEL === '1' };
}

async function tooManyLogins(ip) {
  const record = await db.prepare('SELECT count,until_at AS untilAt FROM login_attempts WHERE ip=?').get(ip);
  return Boolean(record && Number(record.count) >= 6 && Number(record.untilAt) > Date.now());
}

async function recordFailedLogin(ip) {
  const now = Date.now();
  const until = now + 15 * 60 * 1000;
  await db.prepare('DELETE FROM login_attempts WHERE until_at < ?').run(now);
  await db.prepare(`INSERT INTO login_attempts (ip,count,until_at) VALUES (?,1,?)
    ON CONFLICT(ip) DO UPDATE SET
      count=CASE WHEN login_attempts.until_at < ? THEN 1 ELSE login_attempts.count+1 END,
      until_at=CASE WHEN login_attempts.until_at < ? THEN ? ELSE login_attempts.until_at END`)
    .run(ip, until, now, now, until);
}

async function clearFailedLogin(ip) {
  await db.prepare('DELETE FROM login_attempts WHERE ip=?').run(ip);
}

function apiPath(pathname) { return pathname.startsWith('/api/'); }

function allowApiRequest(req, res) {
  const now = Date.now();
  const ip = requestIp(req);
  const limit = 180;
  const windowMs = 60 * 1000;
  let record = apiRateLimits.get(ip);

  if (!record || record.until <= now) {
    if (apiRateLimits.size >= 20_000) {
      const oldestIp = apiRateLimits.keys().next().value;
      if (oldestIp) apiRateLimits.delete(oldestIp);
    }
    record = { count: 1, until: now + windowMs };
    apiRateLimits.set(ip, record);
  } else if (record.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((record.until - now) / 1000));
    json(res, 429, { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' }, { 'Retry-After': String(retryAfter) });
    return false;
  } else {
    record.count += 1;
  }

  if (++apiRequestCount % 256 === 0) {
    for (const [key, value] of apiRateLimits) if (value.until <= now) apiRateLimits.delete(key);
  }
  return true;
}

async function handleBlobClientUpload(req, res) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new HttpError(503, 'Vercel Blob belum terhubung ke service API.');
  const body = await readJson(req);
  try {
    const result = await handleBlobUpload({
      body,
      request: req,
      token: process.env.BLOB_READ_WRITE_TOKEN,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const session = await requireAuth(req);
        requireRole(session, ['super_admin','content_admin','editor']);
        requireCsrf(req, session);

        let metadata;
        try { metadata = JSON.parse(clientPayload || '{}'); }
        catch { throw new HttpError(400, 'Metadata unggahan tidak valid.'); }
        const mime = String(metadata.mimeType || '').toLowerCase();
        const extension = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm' })[mime];
        const id = String(metadata.id || '');
        const size = Number(metadata.size);
        const maxSize = mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
        if (!extension || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new HttpError(415, 'Format media tidak diizinkan.');
        if (!Number.isSafeInteger(size) || size < 1 || size > maxSize) throw new HttpError(413, 'Ukuran file melewati batas unggahan.');
        if (pathname !== `media/${id}${extension}`) throw new HttpError(400, 'Nama media unggahan tidak valid.');

        return {
          allowedContentTypes: [mime],
          maximumSizeInBytes: maxSize,
          addRandomSuffix: false,
          tokenPayload: JSON.stringify({
            id, userId: session.user.id, mime, size,
            altText: textField(metadata.altText, 180)
          })
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const metadata = JSON.parse(tokenPayload);
        const filename = path.basename(blob.pathname);
        const expectedExtension = path.extname(filename).toLowerCase();
        if (filename !== `${metadata.id}${expectedExtension}` || blob.contentType !== metadata.mime) throw new Error('Metadata Blob tidak sesuai dengan izin unggah.');

        const head = await fetch(blob.url, { method: 'HEAD' });
        const actualSize = Number(head.headers.get('content-length'));
        const maxSize = metadata.mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
        if (!head.ok || !Number.isSafeInteger(actualSize) || actualSize < 1 || actualSize > maxSize) throw new Error('Ukuran media Blob tidak valid.');
        const preview = await fetch(blob.url, { headers: { Range: 'bytes=0-15' } });
        if (preview.status !== 206 || mediaExtension(metadata.mime, Buffer.from(await preview.arrayBuffer())) !== expectedExtension) throw new Error('Isi file tidak sesuai dengan format media yang dikirim.');

        const exists = await db.prepare('SELECT id FROM media WHERE id=?').get(metadata.id);
        await db.prepare('INSERT OR IGNORE INTO media (id,file_name,file_url,mime_type,size,alt_text,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(metadata.id, filename, blob.url, metadata.mime, actualSize, metadata.altText, metadata.userId, nowIso());
        if (!exists) await audit(metadata.userId, 'media.uploaded', 'media', metadata.id);
      }
    });
    return json(res, 200, result);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Vercel Blob client upload failed:', error);
    throw new HttpError(body?.type === 'blob.upload-completed' ? 500 : 400, 'Unggahan Blob gagal diproses.');
  }
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'POST' && pathname === '/api/admin/media/client-upload') return handleBlobClientUpload(req, res);
  if (req.method === 'GET' && pathname === '/api/health') return json(res, 200, { status: 'ok' });
  if (req.method === 'GET' && pathname === '/api/site') {
    const [settings, posts, events, services, potentials, pages, gallery] = await Promise.all([
      settingMap(), listPosts({ publicOnly: true }), listEvents({ publicOnly: true }),
      listServices({ publicOnly: true }), listPotentials({ publicOnly: true }),
      listPages({ publicOnly: true }), listGallery({ publicOnly: true })
    ]);
    return json(res, 200, {
      settings, posts, events, services, potentials, pages, gallery
    });
  }

  if (req.method === 'GET' && pathname === '/api/admin/session') {
    const [session, users] = await Promise.all([currentSession(req), countUsers()]);
    const setupBlocked = users === 0 && process.env.VERCEL === '1';
    return json(res, 200, {
      authenticated: Boolean(session), setupRequired: users === 0 && !setupBlocked, setupBlocked,
      setupMessage: setupBlocked ? 'Admin belum tersedia. Atur ADMIN_USERNAME dan ADMIN_PASSWORD pada environment Vercel, atau migrasikan akun lokal terlebih dahulu.' : '',
      clientUploads: process.env.VERCEL === '1',
      user: session ? userView(session.user) : null, csrf: session?.csrf || ''
    });
  }

  if (req.method === 'POST' && pathname === '/api/admin/setup') {
    if (process.env.VERCEL === '1' || (!isLoopback(req) && process.env.ALLOW_REMOTE_SETUP !== '1')) throw new HttpError(403, 'Buat admin melalui environment Vercel atau migrasikan akun lokal.');
    if (await countUsers() !== 0) throw new HttpError(409, 'Admin sudah dibuat. Silakan masuk.');
    const input = await readJson(req);
    let user;
    try { user = await createUser({ name: input.name, username: input.username, password: input.password, role: 'super_admin' }); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Nama pengguna sudah digunakan.'); }
    await audit(user.id, 'user.bootstrap', 'users', user.id);
    return json(res, 201, await setupSession(req, res, user));
  }

  if (req.method === 'POST' && pathname === '/api/admin/login') {
    const ip = requestIp(req);
    if (await tooManyLogins(ip)) throw new HttpError(429, 'Terlalu banyak percobaan masuk. Coba lagi setelah 15 menit.');
    const input = await readJson(req);
    const username = textField(input.username, 40).toLowerCase();
    if (String(input.password || '').length > 256) {
      await recordFailedLogin(ip);
      await audit(null, 'auth.login_failed', 'auth');
      throw new HttpError(401, 'Nama pengguna atau kata sandi tidak cocok.');
    }
    const user = await db.prepare('SELECT id,name,username,role,active,password_hash FROM users WHERE username=?').get(username);
    const passwordMatches = await verifyPassword(String(input.password || ''), user?.password_hash || DUMMY_PASSWORD_HASH);
    const valid = Boolean(user && user.active && passwordMatches);
    if (!valid) {
      await recordFailedLogin(ip);
      await audit(null, 'auth.login_failed', 'auth');
      throw new HttpError(401, 'Nama pengguna atau kata sandi tidak cocok.');
    }
    await clearFailedLogin(ip);
    if (!isBcryptHash(user.password_hash)) {
      await db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await hashPassword(String(input.password || '')), user.id);
    }
    await audit(user.id, 'auth.login', 'users', user.id);
    return json(res, 200, await setupSession(req, res, user));
  }

  const session = await requireAuth(req);
  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    requireCsrf(req, session);
    await db.prepare('DELETE FROM sessions WHERE token=?').run(session.tokenHash);
    await audit(session.user.id, 'auth.logout', 'users', session.user.id);
    return json(res, 200, { authenticated: false }, { 'Set-Cookie': makeCookie(req, '', 0) });
  }
  if (req.method !== 'GET') requireCsrf(req, session);

  if (req.method === 'GET' && pathname === '/api/admin/posts') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: await listPosts() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/posts') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if (input.status === 'published') requireRole(session, ['super_admin','editor']);
    let post;
    try { post = await savePost(cleanPost(input, session.user.id)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug berita sudah digunakan.'); }
    await audit(session.user.id, 'post.created', 'posts', post.id);
    return json(res, 201, { item: post });
  }
  const postRoute = pathname.match(/^\/api\/admin\/posts\/([^/]+)$/);
  if (postRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(postRoute[1]);
    const existing = await db.prepare('SELECT * FROM posts WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Berita tidak ditemukan.');
    if (req.method === 'PUT') {
      requireRole(session, ['super_admin','content_admin','editor']);
      const input = await readJson(req);
      if (input.status === 'published') requireRole(session, ['super_admin','editor']);
      let item;
      try { item = await savePost(cleanPost(input, session.user.id, existing)); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug berita sudah digunakan.'); }
      await audit(session.user.id, 'post.updated', 'posts', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      await db.prepare('DELETE FROM posts WHERE id=?').run(id);
      await audit(session.user.id, 'post.deleted', 'posts', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/events') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: await listEvents() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/events') {
    requireRole(session, ['super_admin','content_admin']);
    const input = await readJson(req);
    const event = await saveEvent(cleanEvent(input));
    await audit(session.user.id, 'event.created', 'events', event.id);
    return json(res, 201, { item: event });
  }
  const eventRoute = pathname.match(/^\/api\/admin\/events\/([^/]+)$/);
  if (eventRoute) {
    requireRole(session, ['super_admin','content_admin']);
    const id = decodeURIComponent(eventRoute[1]);
    const existing = await db.prepare('SELECT * FROM events WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Agenda tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = await saveEvent(cleanEvent(await readJson(req), existing));
      await audit(session.user.id, 'event.updated', 'events', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      await db.prepare('DELETE FROM events WHERE id=?').run(id);
      await audit(session.user.id, 'event.deleted', 'events', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/services') {
    requireRole(session, ['super_admin','content_admin','service_officer']);
    return json(res, 200, { items: await listServices() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/services') {
    requireRole(session, ['super_admin','service_officer']);
    const item = await saveService(cleanService(await readJson(req)));
    await audit(session.user.id, 'service.created', 'services', item.id);
    return json(res, 201, { item });
  }
  const serviceRoute = pathname.match(/^\/api\/admin\/services\/([^/]+)$/);
  if (serviceRoute) {
    requireRole(session, ['super_admin','service_officer']);
    const id = decodeURIComponent(serviceRoute[1]);
    const existing = await db.prepare('SELECT * FROM services WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Layanan tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = await saveService(cleanService(await readJson(req), existing));
      await audit(session.user.id, 'service.updated', 'services', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      await db.prepare('DELETE FROM services WHERE id=?').run(id);
      await audit(session.user.id, 'service.deleted', 'services', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/potentials') {
    requireRole(session, ['super_admin','content_admin']);
    return json(res, 200, { items: await listPotentials() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/potentials') {
    requireRole(session, ['super_admin','content_admin']);
    const item = await savePotential(cleanPotential(await readJson(req)));
    await audit(session.user.id, 'potential.created', 'potentials', item.id);
    return json(res, 201, { item });
  }
  const potentialRoute = pathname.match(/^\/api\/admin\/potentials\/([^/]+)$/);
  if (potentialRoute) {
    requireRole(session, ['super_admin','content_admin']);
    const id = decodeURIComponent(potentialRoute[1]);
    const existing = await db.prepare('SELECT * FROM potentials WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Potensi desa tidak ditemukan.');
    if (req.method === 'PUT') {
      const item = await savePotential(cleanPotential(await readJson(req), existing));
      await audit(session.user.id, 'potential.updated', 'potentials', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      await db.prepare('DELETE FROM potentials WHERE id=?').run(id);
      await audit(session.user.id, 'potential.deleted', 'potentials', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/pages') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: await listPages() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/pages') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if (input.status === 'published') requireRole(session, ['super_admin','editor']);
    let item;
    try { item = await savePage(cleanPage(input)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug halaman sudah digunakan.'); }
    await audit(session.user.id, 'page.created', 'pages', item.id);
    return json(res, 201, { item });
  }
  const pageRoute = pathname.match(/^\/api\/admin\/pages\/([^/]+)$/);
  if (pageRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(pageRoute[1]);
    const existing = await db.prepare('SELECT * FROM pages WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Halaman tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if (input.status === 'published') requireRole(session, ['super_admin','editor']);
      let item;
      try { item = await savePage(cleanPage(input, existing)); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Slug halaman sudah digunakan.'); }
      await audit(session.user.id, 'page.updated', 'pages', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      await db.prepare('DELETE FROM pages WHERE id=?').run(id);
      await audit(session.user.id, 'page.deleted', 'pages', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/gallery') {
    requireRole(session, ['super_admin','content_admin','editor']);
    return json(res, 200, { items: await listGallery() });
  }
  if (req.method === 'POST' && pathname === '/api/admin/gallery') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const input = await readJson(req);
    if ((input.status || 'draft') === 'published') requireRole(session, ['super_admin','editor']);
    const item = await saveGallery(cleanGallery(input));
    await audit(session.user.id, 'gallery.created', 'gallery', item.id);
    return json(res, 201, { item });
  }
  const galleryRoute = pathname.match(/^\/api\/admin\/gallery\/([^/]+)$/);
  if (galleryRoute) {
    requireRole(session, ['super_admin','content_admin','editor']);
    const id = decodeURIComponent(galleryRoute[1]);
    const existing = await db.prepare('SELECT * FROM gallery WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Media galeri tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if ((input.status || existing.status) === 'published') requireRole(session, ['super_admin','editor']);
      const item = await saveGallery(cleanGallery(input, existing));
      await audit(session.user.id, 'gallery.updated', 'gallery', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      requireRole(session, ['super_admin','content_admin']);
      await db.prepare('DELETE FROM gallery WHERE id=?').run(id);
      await audit(session.user.id, 'gallery.deleted', 'gallery', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/settings') {
    requireRole(session, ['super_admin']);
    return json(res, 200, { settings: await settingMap() });
  }
  if (req.method === 'PUT' && pathname === '/api/admin/settings') {
    requireRole(session, ['super_admin']);
    const settings = await setSettings(await readJson(req), session.user.id);
    return json(res, 200, { settings });
  }

  if (req.method === 'POST' && pathname === '/api/admin/media') {
    requireRole(session, ['super_admin','content_admin','editor']);
    const item = await uploadMedia(req, session);
    return json(res, 201, { item });
  }
  if (req.method === 'GET' && pathname === '/api/admin/media') {
    requireRole(session, ['super_admin','content_admin']);
    const items = await db.prepare('SELECT id,file_name AS fileName,file_url AS url,mime_type AS mimeType,size,alt_text AS altText,created_at AS createdAt FROM media ORDER BY created_at DESC').all();
    return json(res, 200, { items });
  }

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    requireRole(session, ['super_admin']);
    const items = await db.prepare('SELECT id,name,username,role,active,created_at AS createdAt FROM users ORDER BY created_at').all();
    return json(res, 200, { items });
  }
  if (req.method === 'POST' && pathname === '/api/admin/users') {
    requireRole(session, ['super_admin']);
    const input = await readJson(req);
    let user;
    try { user = await createUser(input); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(409, 'Nama pengguna sudah digunakan.'); }
    await audit(session.user.id, 'user.created', 'users', user.id);
    return json(res, 201, { item: user });
  }
  const userRoute = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userRoute) {
    requireRole(session, ['super_admin']);
    const id = decodeURIComponent(userRoute[1]);
    const existing = await db.prepare('SELECT id,name,username,role,active FROM users WHERE id=?').get(id);
    if (!existing) throw new HttpError(404, 'Pengguna tidak ditemukan.');
    if (req.method === 'PUT') {
      const input = await readJson(req);
      if (input.role && !roles.has(input.role)) throw new HttpError(400, 'Peran pengguna tidak dikenal.');
      if (id === session.user.id && input.role && input.role !== existing.role) throw new HttpError(400, 'Ubah peran akun dari akun super admin lain.');
      const active = input.active === undefined ? existing.active : Number(Boolean(input.active));
      if (id === session.user.id && active === 0) throw new HttpError(400, 'Akun yang sedang digunakan tidak dapat dinonaktifkan.');
      const activeSuperAdmins = Number((await db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_admin' AND active=1").get()).count);
      if (existing.role === 'super_admin' && active === 0 && activeSuperAdmins <= 1) throw new HttpError(400, 'Setidaknya satu super admin harus tetap aktif.');
      if (existing.role === 'super_admin' && input.role && input.role !== 'super_admin' && existing.active && activeSuperAdmins <= 1) throw new HttpError(400, 'Buat super admin lain yang aktif sebelum mengubah peran akun ini.');
      if (input.password) {
        if (String(input.password).length < 14 || String(input.password).length > 256) throw new HttpError(400, 'Kata sandi harus memiliki 14–256 karakter.');
      }
      await db.prepare('UPDATE users SET name=?,role=?,active=? WHERE id=?').run(textField(input.name, 80, existing.name) || existing.name, input.role || existing.role, active, id);
      if (input.password) {
        await db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await hashPassword(input.password), id);
      }
      if (input.password || active !== Number(existing.active) || (input.role && input.role !== existing.role)) {
        await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      }
      const item = await db.prepare('SELECT id,name,username,role,active,created_at AS createdAt FROM users WHERE id=?').get(id);
      await audit(session.user.id, 'user.updated', 'users', id);
      return json(res, 200, { item });
    }
    if (req.method === 'DELETE') {
      if (id === session.user.id) throw new HttpError(400, 'Akun yang sedang digunakan tidak dapat dihapus.');
      if (existing.role === 'super_admin' && Number((await db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_admin' AND active=1").get()).count) <= 1) throw new HttpError(400, 'Setidaknya satu super admin harus tetap aktif.');
      await db.prepare('DELETE FROM users WHERE id=?').run(id);
      await audit(session.user.id, 'user.deleted', 'users', id);
      return json(res, 200, { deleted: id });
    }
  }

  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    requireRole(session, ['super_admin']);
    const items = await db.prepare(`SELECT audit_logs.id,audit_logs.action,audit_logs.entity_type AS entityType,audit_logs.entity_id AS entityId,audit_logs.created_at AS createdAt,users.username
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
  if (requested.startsWith('/uploads/') && usePostgres) {
    const media = await db.prepare('SELECT file_url FROM media WHERE file_name=?').get(path.basename(requested));
    if (!media) throw new HttpError(404, 'Media tidak ditemukan.');
    if (media.file_url.startsWith('https://')) {
      res.writeHead(302, { Location: media.file_url, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
  }
  const segments = requested.split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.') || segment === 'data' || segment === 'node_modules')) throw new HttpError(404, 'Halaman tidak ditemukan.');
  if (segments.length === 1 && blockedStatic.has(segments[0])) throw new HttpError(404, 'Halaman tidak ditemukan.');
  const base = requested.startsWith('/uploads/') ? UPLOAD_DIR : WEB_DIR;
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
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; media-src 'self' https:; style-src 'self'; script-src 'self'; connect-src 'self' https://*.blob.vercel-storage.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res, req);
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (apiPath(url.pathname)) {
      if (!allowApiRequest(req, res)) return;
      await handleApi(req, res, url);
    }
    else await serveStatic(req, res, url.pathname);
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    if (!(error instanceof HttpError)) {
      if (['SQLITE_CONSTRAINT_UNIQUE','23505'].includes(error?.code)) error = new HttpError(409, 'Data dengan nama atau slug tersebut sudah ada.');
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

server.listen(PORT, HOST, async () => {
  console.log(`Website Desa berjalan pada http://${HOST}:${PORT}`);
  if (await countUsers() === 0) console.log('Belum ada admin. Buat akun dari halaman admin pada perangkat server (localhost) atau set ADMIN_USERNAME dan ADMIN_PASSWORD.');
  console.log(`Database: ${DB_PATH}`);
});

function shutdown() {
  server.close(async () => {
    await db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
