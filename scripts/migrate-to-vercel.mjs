import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { put as putBlob } from '@vercel/blob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQLITE_PATH = path.resolve(process.env.SQLITE_PATH || path.join(ROOT, 'data', 'desa.sqlite'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(ROOT, 'data', 'uploads'));
const DATABASE_URL = process.env.DATABASE_URL;
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;

if (!DATABASE_URL) throw new Error('Set DATABASE_URL ke Neon PostgreSQL sebelum migrasi.');
if (!BLOB_TOKEN) throw new Error('Set BLOB_READ_WRITE_TOKEN sebelum migrasi media.');
if (!existsSync(SQLITE_PATH)) throw new Error(`Database lokal tidak ditemukan: ${SQLITE_PATH}`);

const sqlite = new DatabaseSync(SQLITE_PATH, { readOnly: true });
const pg = new Pool({ connectionString: DATABASE_URL, max: 2 });

const schema = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,name TEXT NOT NULL,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY,title TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,category TEXT NOT NULL,date TEXT NOT NULL,excerpt TEXT NOT NULL DEFAULT '',body TEXT NOT NULL DEFAULT '',image TEXT NOT NULL DEFAULT '',status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),author_id TEXT,updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY,name TEXT NOT NULL,date TEXT NOT NULL,type TEXT NOT NULL DEFAULT '',location TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'published',updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',requirements TEXT NOT NULL DEFAULT '',procedure TEXT NOT NULL DEFAULT '',service_hours TEXT NOT NULL DEFAULT '',contact TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'published',updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS potentials (id TEXT PRIMARY KEY,title TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '',location TEXT NOT NULL DEFAULT '',contact TEXT NOT NULL DEFAULT '',image TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'published',updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY,title TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,category TEXT NOT NULL DEFAULT '',content TEXT NOT NULL DEFAULT '',status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS gallery (id TEXT PRIMARY KEY,title TEXT NOT NULL,media_url TEXT NOT NULL,media_type TEXT NOT NULL CHECK(media_type IN ('image','video')),alt_text TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT 'Lainnya',description TEXT NOT NULL DEFAULT '',date TEXT NOT NULL DEFAULT '',sort_order INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY,file_name TEXT NOT NULL,file_url TEXT NOT NULL UNIQUE,mime_type TEXT NOT NULL,size INTEGER NOT NULL,alt_text TEXT NOT NULL DEFAULT '',uploaded_by TEXT,created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY,user_id TEXT,action TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT,created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,csrf TEXT NOT NULL,expires_at TEXT NOT NULL)`
];

const tables = [
  ['users', 'id'], ['posts', 'id'], ['events', 'id'], ['services', 'id'],
  ['potentials', 'id'], ['pages', 'id'], ['gallery', 'id'],
  ['site_settings', 'key'], ['media', 'id'], ['audit_logs', 'id']
];

try {
  for (const statement of schema) await pg.query(statement);
  await pg.query("ALTER TABLE gallery ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Lainnya'");
  await pg.query("ALTER TABLE gallery ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''");
  await pg.query("ALTER TABLE gallery ADD COLUMN IF NOT EXISTS date TEXT NOT NULL DEFAULT ''");
  await pg.query('ALTER TABLE gallery ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0');

  for (const [table, conflictKey] of tables) {
    const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
    const columns = rows.length ? Object.keys(rows[0]) : sqlite.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
    let migrated = 0;

    for (const sourceRow of rows) {
      const row = { ...sourceRow };
      if (table === 'media' && String(row.file_url).startsWith('/uploads/')) {
        const diskPath = path.join(UPLOAD_DIR, row.file_name);
        if (existsSync(diskPath)) {
          const result = await putBlob(row.file_name, readFileSync(diskPath), {
            access: 'public', contentType: row.mime_type, token: BLOB_TOKEN,
            addRandomSuffix: false, allowOverwrite: true
          });
          row.file_url = result.url;
        } else {
          console.warn(`Media lokal tidak ditemukan, metadata tetap disalin: ${row.file_name}`);
        }
      }

      const values = columns.map((column) => row[column]);
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(',');
      const updates = columns.filter((column) => column !== conflictKey).map((column) => `${column}=EXCLUDED.${column}`).join(',');
      const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders}) ON CONFLICT (${conflictKey}) DO UPDATE SET ${updates}`;
      await pg.query(sql, values);
      migrated += 1;
    }
    console.log(`${table}: ${migrated} baris disalin`);
  }
} finally {
  sqlite.close();
  await pg.end();
}
