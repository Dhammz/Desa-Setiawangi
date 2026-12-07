import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQLITE_PATH = path.resolve(process.env.SQLITE_PATH || path.join(ROOT, 'data', 'desa.sqlite'));
const args = process.argv.slice(2);
let index = 0;
const remote = args[index] === '--remote';
if (remote) index += 1;
const generatePassword = args[index] === '--generate';
if (generatePassword) index += 1;
const username = String(args[index] || '').trim().toLowerCase();

if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
  console.error('Pemakaian: npm run admin:reset -- [--remote] [--generate] NAMA_PENGGUNA');
  process.exit(1);
}
if (remote && !process.env.DATABASE_URL) throw new Error('Set DATABASE_URL ke database PostgreSQL yang akan dipulihkan.');
if (!remote && !existsSync(SQLITE_PATH)) throw new Error(`Database lokal tidak ditemukan: ${SQLITE_PATH}`);

function readSecret(prompt) {
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') throw new Error('Jalankan perintah ini dari terminal interaktif.');

  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\u0003') return finish(new Error('Reset dibatalkan.'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') {
          value = Array.from(value).slice(0, -1).join('');
          process.stdout.write('\b \b');
          continue;
        }
        value += character;
        process.stdout.write('*');
      }
    };

    process.stdout.write(prompt);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function hashPassword(password) {
  const bcryptInput = `desa-password:${createHash('sha256').update(password, 'utf8').digest('base64')}`;
  return `bcrypt-sha256$${await bcrypt.hash(bcryptInput, 12)}`;
}

const password = generatePassword
  ? randomBytes(24).toString('base64url')
  : await readSecret('Password baru (14–256 karakter): ');
if (password.length < 14 || password.length > 256) throw new Error('Password harus memiliki 14–256 karakter.');
if (!generatePassword) {
  const confirmation = await readSecret('Ulangi password baru: ');
  if (password !== confirmation) throw new Error('Password tidak cocok; tidak ada perubahan yang disimpan.');
}

const passwordHash = await hashPassword(password);
const now = new Date().toISOString();
if (remote) {
  const pg = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const client = await pg.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query("SELECT id FROM users WHERE username=$1 AND role='super_admin' AND active=1", [username]);
      const account = result.rows[0];
      if (!account) throw new Error(`Admin super aktif dengan nama pengguna "${username}" tidak ditemukan di PostgreSQL.`);

      await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, account.id]);
      await client.query('DELETE FROM sessions WHERE user_id=$1', [account.id]);
      await client.query('INSERT INTO audit_logs (id,user_id,action,entity_type,entity_id,created_at) VALUES ($1,$2,$3,$4,$5,$6)', [
        randomUUID(), account.id, 'user.password_reset', 'users', account.id, now
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    console.log(`Password akun admin "${username}" di PostgreSQL berhasil diganti. Semua sesi telah diakhiri.`);
  } finally {
    await pg.end();
  }
} else {
  const db = new DatabaseSync(SQLITE_PATH, { timeout: 5000 });
  try {
    const account = db.prepare("SELECT id FROM users WHERE username=? AND role='super_admin' AND active=1").get(username);
    if (!account) throw new Error(`Admin super aktif dengan nama pengguna "${username}" tidak ditemukan di database lokal.`);

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash, account.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id);
      db.prepare('INSERT INTO audit_logs (id,user_id,action,entity_type,entity_id,created_at) VALUES (?,?,?,?,?,?)')
        .run(randomUUID(), account.id, 'user.password_reset', 'users', account.id, now);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    console.log(`Password akun admin "${username}" di database lokal berhasil diganti. Semua sesi telah diakhiri.`);
  } finally {
    db.close();
  }
}

if (generatePassword) console.log(`Password baru: ${password}`);
