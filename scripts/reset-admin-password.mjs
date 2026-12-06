import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQLITE_PATH = path.resolve(process.env.SQLITE_PATH || path.join(ROOT, 'data', 'desa.sqlite'));
const args = process.argv.slice(2);
const generatePassword = args[0] === '--generate';
const username = String(args[generatePassword ? 1 : 0] || '').trim().toLowerCase();

if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
  console.error('Pemakaian: npm run admin:reset -- [--generate] NAMA_PENGGUNA');
  process.exit(1);
}
if (!existsSync(SQLITE_PATH)) throw new Error(`Database lokal tidak ditemukan: ${SQLITE_PATH}`);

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

function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}.${derived.toString('hex')}`;
}

const password = generatePassword
  ? randomBytes(24).toString('base64url')
  : await readSecret('Password baru (14–256 karakter): ');
if (password.length < 14 || password.length > 256) throw new Error('Password harus memiliki 14–256 karakter.');
if (!generatePassword) {
  const confirmation = await readSecret('Ulangi password baru: ');
  if (password !== confirmation) throw new Error('Password tidak cocok; tidak ada perubahan yang disimpan.');
}

const db = new DatabaseSync(SQLITE_PATH, { timeout: 5000 });
try {
  const account = db.prepare("SELECT id FROM users WHERE username=? AND role='super_admin' AND active=1").get(username);
  if (!account) throw new Error(`Admin super aktif dengan nama pengguna "${username}" tidak ditemukan di database lokal.`);

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), account.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  console.log(`Password akun admin "${username}" di database lokal berhasil diganti. Silakan masuk kembali.`);
  if (generatePassword) console.log(`Password baru: ${password}`);
} finally {
  db.close();
}
