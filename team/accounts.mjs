import { randomBytes, createCipheriv, createDecipheriv, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NAME } from '../app/config.js';
import { fail } from '../lib/files.mjs';
import { hold } from '../lib/keys.mjs';
import { initLedger } from './ledger.mjs';
import { roles, denied } from './boards.mjs';

async function sqlite() {
  const warn = process.emitWarning;
  process.emitWarning = function(message, type, ...rest) {
    if (type === 'ExperimentalWarning' && message === 'SQLite is an experimental feature and might change at any time') return;
    return warn.call(this, message, type, ...rest);
  };
  try { return await import('node:sqlite'); }
  finally { process.emitWarning = warn; }
}

// Stored keys are blanked out of everything the server says and saves, for everyone. So a key must be shaped like a
// real one: otherwise a person could save an ordinary word as their key and blank it out of other people's work.
const shapes = { openrouter: ['OpenRouter', 'sk-or-'], claude: ['Claude', 'sk-ant-'] };
const real = (provider, key) => !!shapes[provider] && key.startsWith(shapes[provider][1]) && /^[\w-]{28,512}$/.test(key);

function vault(db, master) {
  const releases = new Map();
  function remember(id, provider, key) {
    const slot = id + '/' + provider;
    releases.get(slot)?.();
    releases.set(slot, hold(key && real(provider, key) ? key : null));
  }
  function read(id, provider) {
    const row = db.prepare('SELECT * FROM vault WHERE person=? AND provider=?').get(id, provider);
    if (!row?.value) return null;
    const cipher = createDecipheriv('aes-256-gcm', master, row.iv);
    cipher.setAAD(Buffer.from(id + '/' + provider));
    cipher.setAuthTag(row.tag);
    return Buffer.concat([cipher.update(row.value), cipher.final()]).toString();
  }
  for (const { person, provider } of db.prepare('SELECT person,provider FROM vault').all())
    remember(person, provider, read(person, provider));
  return {
    close() { for (const release of releases.values()) release(); },
    forPerson(id, verify) {
      return {
        read: provider => read(id, provider),
        where: () => 'Encrypted on this computer',
        last4: provider => read(id, provider)?.slice(-4) || null,
        save(provider, key) {
          verify();
          if (typeof key !== 'string' || !real(provider, key)) {
            const [name, start] = shapes[provider] || [];
            fail(name ? 'Check the key and paste it again. ' + name + ' keys start with ' + start : 'Choose OpenRouter or Claude.');
          }
          const iv = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', master, iv);
          cipher.setAAD(Buffer.from(id + '/' + provider));
          const value = Buffer.concat([cipher.update(key), cipher.final()]);
          db.prepare('INSERT OR REPLACE INTO vault VALUES(?,?,?,?,?)').run(id, provider, iv, cipher.getAuthTag(), value);
          remember(id, provider, key);
        },
        forget(provider) {
          verify();
          db.prepare('UPDATE vault SET value=NULL, iv=NULL, tag=NULL WHERE person=? AND provider=?').run(id, provider);
          remember(id, provider, null);
        },
      };
    },
  };
}

export function emailOf(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._+-]{0,62}@example\.com$/.test(email)) fail('Use a pretend address at example.com.');
  return email;
}

export async function openStore(data, demo = false) {
  await mkdir(data, { recursive: true, mode: 0o700 });
  data = await realpath(data);
  const { DatabaseSync } = await sqlite();
  const db = new DatabaseSync(join(data, 'team.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  const mode = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('config','demo')").get();
  if (mode && demo !== (mode.name === 'demo')) {
    db.exec('ROLLBACK');
    db.close();
    fail('Use separate folders for the demo and private team.');
  }
  if (demo) {
    initLedger(db);
    db.exec(`CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, role TEXT,
      original TEXT, terms TEXT, agreed INTEGER, confirmed INTEGER)`);
  } else {
    db.exec(`
      CREATE TABLE IF NOT EXISTS config(checksum TEXT);
      CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT UNIQUE COLLATE NOCASE, role TEXT);
      CREATE TABLE IF NOT EXISTS vault(person TEXT, provider TEXT, iv BLOB, tag BLOB, value BLOB, PRIMARY KEY(person,provider));
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS access(board TEXT, person TEXT, role TEXT, PRIMARY KEY(board,person));
    CREATE TABLE IF NOT EXISTS archived(board TEXT PRIMARY KEY, person TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS prefs(board TEXT PRIMARY KEY, notes INTEGER, private INTEGER);
    CREATE TABLE IF NOT EXISTS uploads(board TEXT, person TEXT, file TEXT, name TEXT, PRIMARY KEY(board,file));
    COMMIT;
  `);
  const outbox = join(data, 'outbox');
  await mkdir(outbox, { recursive: true, mode: 0o700 });
  return { db, data, outbox };
}

export async function accounts(folder, baseURL, owner) {
  const { betterAuth } = await import('better-auth');
  const { emailOTP } = await import('better-auth/plugins');
  const { getMigrations } = await import('better-auth/db/migration');
  const { db, data, outbox } = await openStore(folder);
  const unlock = data + '.unlock';
  const initialized = db.prepare('SELECT checksum FROM config').get();
  if (!db.prepare("SELECT id FROM people WHERE role='owner'").get() && !owner) {
    db.close();
    fail('Start once with --owner owner@example.com and --name followed by your name.');
  }
  if (!initialized) await writeFile(unlock, randomBytes(32), { flag: 'wx', mode: 0o600 });
  const master = await readFile(unlock);
  const derive = purpose => createHmac('sha256', master).update(purpose).digest('hex');
  if (initialized && derive('check') !== initialized.checksum) fail('Use the original unlocking file.');
  if (!initialized) db.prepare('INSERT INTO config VALUES(?)').run(derive('check'));
  const lookup = email => db.prepare('SELECT * FROM people WHERE email=?').get(email);
  const secure = baseURL.startsWith('https:');
  const auth = betterAuth({
    appName: NAME, database: db, baseURL, secret: derive('sign in'), telemetry: { enabled: false },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 60 },
    advanced: { useSecureCookies: secure, cookiePrefix: 'team-' + derive('cookie').slice(0, 12),
      defaultCookieAttributes: { path: '/api', httpOnly: true, sameSite: 'strict', secure } },
    session: { disableSessionRefresh: true, cookieCache: { enabled: false } },
    plugins: [emailOTP({ disableSignUp: true, storeOTP: 'hashed', allowedAttempts: 3,
      rateLimit: { window: 60, max: 20 },
      async sendVerificationOTP({ email, otp, type }) {
        if (type !== 'sign-in' || !roles.includes(lookup(email)?.role)) return;
        await writeFile(join(outbox, randomUUID() + '.json'), JSON.stringify({ email, otp }), { flag: 'wx', mode: 0o600 });
      },
    })],
  });
  await (await getMigrations(auth.options)).runMigrations();
  const { internalAdapter } = await auth.$context;
  async function invite({ email, name, role }, first = false) {
    email = emailOf(email);
    if (typeof name !== 'string' || !name.trim() || name.length > 80) fail('Enter a name.');
    name = name.trim();
    if (!roles.includes(role) || !first && role === 'owner') denied();
    if (lookup(email) || db.prepare('SELECT id FROM people WHERE name=?').get(name)) fail('Choose another name or email.');
    const user = await internalAdapter.createUser({ email, name, emailVerified: true });
    db.prepare('INSERT INTO people VALUES(?,?,?,?)').run(user.id, email, name, role);
    return lookup(email);
  }
  if (owner && !db.prepare('SELECT id FROM people').get()) await invite({ ...owner, role: 'owner' }, true);

  async function login(path, body, res) {
    const email = emailOf(body.email), code = path.endsWith('/send-verification-otp');
    const response = await auth.handler(new Request(baseURL + '/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: baseURL, 'x-forwarded-for': '127.0.0.1' },
      body: JSON.stringify(code ? { email, type: 'sign-in' } : { email, otp: String(body.otp || '') }),
    }));
    if (response.status === 429) fail('Wait a minute, then try again.', 429);
    if (!code) {
      if (!response.ok || !roles.includes(lookup(email)?.role)) fail('Check the code or ask for another one.', 401);
      res.setHeader('Set-Cookie', response.headers.getSetCookie());
    }
    return { success: true };
  }
  const keys = vault(db, master);
  return { db, auth, lookup, login, invite, keys, close() { keys.close(); db.close(); } };
}
