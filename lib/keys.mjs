import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) {
  throw Object.assign(new Error(message), { user: true, status: 400 });
}

const held = new Map();
export const hasKeys = () => held.size > 0;

function forms(key) {
  const bytes = Buffer.from(key);
  const b64 = bytes.toString('base64');
  const variants = new Set([
    key, encodeURI(key), encodeURIComponent(key), new URLSearchParams({ k: key }).toString().slice(2),
    JSON.stringify(key).slice(1, -1), b64, b64.replace(/=+$/, ''), bytes.toString('base64url'),
    b64.replaceAll('+', '-').replaceAll('/', '_'),
    Buffer.from(key, 'utf16le').toString('latin1'),
    Buffer.from(key, 'utf16le').swap16().toString('latin1'),
    bytes.toString('hex'), bytes.toString('hex').toUpperCase(),
    [...bytes].map(b => '%' + b.toString(16)).join(''),
    [...bytes].map(b => '\\u00' + b.toString(16)).join(''),
    [...bytes].map(b => '&#' + b + ';').join(''),
    key.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;'),
  ]);
  for (const variant of [...variants]) {
    variants.add(encodeURIComponent(variant));
    variants.add(variant.replace(/%[\da-f]{2}/gi, m => m.toUpperCase()));
    variants.add(variant.replace(/%[\da-f]{2}/gi, m => m.toLowerCase()));
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

// An in-flight call can still receive its old key after replacement or removal.
export function hold(key) {
  if (!key) return () => {};
  if (!held.has(key)) held.set(key, { count: 0, forms: forms(key) });
  const entry = held.get(key);
  entry.count++;
  let released = false;
  return () => {
    if (!released && !--entry.count) held.delete(key);
    released = true;
  };
}

export function hide(value) {
  if (!held.size) return value;
  const binary = Buffer.isBuffer(value);
  let text = value;
  if (!binary && typeof text !== 'string') return value;
  for (const entry of held.values()) {
    for (const form of entry.forms) {
      if (!text.includes(form)) continue;
      if (Buffer.isBuffer(text)) text = text.toString('latin1');
      text = text.replaceAll(form, '[x]');
    }
  }
  return binary && typeof text === 'string' ? Buffer.from(text, 'latin1') : text;
}

export function hideObject(value) {
  if (!held.size) return value;
  if (Array.isArray(value)) return value.map(hideObject);
  if (!value || typeof value !== 'object' || Buffer.isBuffer(value)) return hide(value);
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [hide(name), hideObject(item)]));
}

// Keep enough bytes between chunks for a key that straddles a read boundary.
export async function* hideStream(source) {
  const releases = [...held.keys()].map(hold);
  let tail = Buffer.alloc(0);
  try {
    for await (const chunk of source) {
      if (!hasKeys() && !tail.length) { yield chunk; continue; }
      const clean = hide(tail.length ? Buffer.concat([tail, chunk]) : chunk);
      let overlap = 0;
      for (const entry of held.values()) overlap = Math.max(overlap, entry.forms[0].length);
      const end = Math.max(0, clean.length - overlap);
      if (end) yield clean.subarray(0, end);
      tail = clean.subarray(end);
    }
    if (tail.length) yield hide(tail);
  } finally {
    releases.forEach(release => release());
  }
}

function helper(command, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { windowsHide: true, timeout: 15000, maxBuffer: 16384 },
      (error, stdout, stderr) => {
        if (error) {
          if (command === '/usr/bin/secret-tool' && error.code === 1 && !stderr && args[0] !== 'store')
            return resolve(null);
          return reject(new Error('The password store is unavailable.'));
        }
        resolve(stdout.replace(/\r?\n$/, '') || null);
      });
    child.stdin.on('error', () => reject(new Error('The password store could not read the key.')));
    child.stdin.end(input);
  });
}

function windows(action, name, key) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return helper(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('./credentials.ps1', import.meta.url)), action, 'Studio ' + name], key);
}

function system(action, name, key) {
  if (process.platform === 'win32') return windows(action, name, key);
  if (process.platform === 'darwin')
    return helper('/usr/bin/osascript', ['-l', 'JavaScript',
      fileURLToPath(new URL('./keychain.js', import.meta.url)), action, name], key);
  const commands = { read: ['lookup'], save: ['store', '--label=Studio ' + name], forget: ['clear'] };
  return helper('/usr/bin/secret-tool', [...commands[action], 'application', 'Studio', 'provider', name], key);
}

const native = {
  where: () => ({ win32: 'Windows Credential Manager', darwin: 'Keychain' })[process.platform] || 'secret-tool',
  save: (name, key) => system('save', name, key),
  read: name => system('read', name),
  forget: name => system('forget', name),
};

export function createKeys(store = process.env.STUDIO_AI_FAKE === '1' ? null : native) {
  const memory = new Map(), unavailable = new Set(), releases = new Map();
  let pending = Promise.resolve();
  function queue(name, work) {
    if (!['claude', 'openrouter'].includes(name)) fail('Choose Claude or OpenRouter.');
    const next = pending.then(work);
    pending = next.catch(() => {});
    return next;
  }
  function remember(name, key) {
    releases.get(name)?.();
    releases.delete(name);
    if (key) releases.set(name, hold(key));
  }
  function save(name, key) {
    if (typeof key !== 'string' || !/^[!-~]{5,2048}$/.test(key)) fail('Check the key and paste it again.');
    return queue(name, async () => {
      remember(name, key);
      if (store) {
        try {
          await store.save(name, key);
          unavailable.delete(name);
          memory.delete(name);
          return;
        } catch { unavailable.add(name); }
      }
      memory.set(name, key);
    });
  }
  function read(name) {
    return queue(name, async () => {
      if (!store || memory.has(name)) return memory.get(name) || null;
      try {
        const key = await store.read(name);
        unavailable.delete(name);
        remember(name, key);
        return key || null;
      } catch {
        unavailable.add(name);
        return null;
      }
    });
  }
  function forget(name) {
    return queue(name, async () => {
      memory.delete(name);
      remember(name, null);
      if (store) {
        try { await store.forget(name); }
        catch {
          unavailable.add(name);
          fail('The key was cleared from memory. Check the system password store for a saved copy.');
        }
      }
    });
  }
  function where(name) {
    if (!store || (name ? unavailable.has(name) : unavailable.size)) return 'Memory until the app closes';
    return store.where();
  }
  return { save, read, forget, where, last4: async name => (await read(name))?.slice(-4) || null };
}

let active;
function keys() {
  return active ||= createKeys();
}
export const save = (name, key) => keys().save(name, key);
export const read = name => keys().read(name);
export const last4 = name => keys().last4(name);
export const forget = name => keys().forget(name);
export const where = name => keys().where(name);

export async function windowsTestEntry() {
  if (process.platform !== 'win32' || process.env.STUDIO_AI_FAKE !== '1') fail('Run the Windows test only.');
  if (await windows('exists', 'test')) fail('The test entry already exists. It was left alone.');
  return {
    save: key => windows('save', 'test', key),
    read: () => windows('read', 'test'),
    forget: () => windows('forget', 'test'),
  };
}
