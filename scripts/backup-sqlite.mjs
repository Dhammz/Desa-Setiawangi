import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const SQLITE_PATH = path.resolve(process.env.SQLITE_PATH || path.join(DATA_DIR, 'desa.sqlite'));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads'));
const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));

if (process.env.DATABASE_URL) throw new Error('Backup ini untuk SQLite lokal. Atur backup dan pemulihan PostgreSQL dari penyedia database.');
if (!existsSync(SQLITE_PATH)) throw new Error(`Database lokal tidak ditemukan: ${SQLITE_PATH}`);

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputDir = path.join(BACKUP_DIR, `desa-${timestamp}-${randomUUID().slice(0, 8)}`);
const databaseCopy = path.join(outputDir, 'desa.sqlite');
const uploadRelativePath = path.relative(UPLOAD_DIR, BACKUP_DIR);
if (uploadRelativePath === '' || (!uploadRelativePath.startsWith(`..${path.sep}`) && uploadRelativePath !== '..' && !path.isAbsolute(uploadRelativePath))) {
  throw new Error('BACKUP_DIR tidak boleh berada di dalam folder unggahan.');
}
await mkdir(outputDir, { recursive: true });

const db = new DatabaseSync(SQLITE_PATH, { timeout: 5000 });
try {
  const quotedPath = `'${databaseCopy.replace(/'/g, "''")}'`;
  db.exec(`VACUUM INTO ${quotedPath}`);
} finally {
  db.close();
}

if (existsSync(UPLOAD_DIR)) await cp(UPLOAD_DIR, path.join(outputDir, 'uploads'), { recursive: true });
console.log(`Backup SQLite dan unggahan lokal tersimpan di: ${outputDir}`);
