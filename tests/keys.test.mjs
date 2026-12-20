import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKeys, hasKeys, hide, hideObject, hideStream, hold, windowsTestEntry } from '../lib/keys.mjs';

process.env.STUDIO_AI_FAKE = '1';
const sample = () => 'fake-' + randomUUID() + '/+?&=%';

test('store operations never return a full key to settings or expose helper errors', async () => {
  const entries = new Map();
  const store = {
    where: () => 'Pretend store',
    read: name => entries.get(name),
    save(name, key) { entries.set(name, key); },
    forget(name) { entries.delete(name); },
  };
  const keys = createKeys(store);
  const value = sample();
  assert.equal(await keys.save('claude', value), undefined);
  assert.ok((await keys.read('claude')) === value);
  assert.equal(await keys.last4('claude'), value.slice(-4));
  assert.equal(keys.where(), 'Pretend store');
  assert.equal(await keys.read('openrouter'), null);
  const restored = createKeys(store);
  assert.ok((await restored.read('claude')) === value);
  await keys.forget('claude');
  assert.equal(await restored.read('claude'), null);
  assert.equal(hasKeys(), false);
  assert.throws(() => keys.save('other', value), /Choose/);
  assert.throws(() => keys.save('claude', '1234'), /key/);
  assert.throws(() => keys.save('claude', value + '\n'), /key/);
});

test('failed store keeps only that provider in memory', async () => {
  const value = sample();
  const fail = () => { throw new Error(value); };
  const keys = createKeys({ save: fail, read: fail, forget() {}, where: () => 'Pretend store' });
  await keys.save('openrouter', value);
  assert.ok((await keys.read('openrouter')) === value);
  assert.match(keys.where('openrouter'), /memory/i);
  assert.equal(keys.where('claude'), 'Pretend store');
  await keys.forget('openrouter');
  assert.equal(await keys.read('openrouter'), null);
  assert.equal(hasKeys(), false);
});

test('failed removal reports a possible system copy without keeping a memory key', async () => {
  const value = sample();
  const fail = () => { throw new Error(value); };
  const keys = createKeys({ save: fail, read: fail, forget: fail });
  await keys.save('claude', value);
  await assert.rejects(keys.forget('claude'), error =>
    error.message.includes('system password store') && !error.message.includes(value));
  assert.equal(hasKeys(), false);
  assert.equal(await keys.read('claude'), null);
});

test('redact whole and encoded keys, including nested labels, downloads and in-flight work', async () => {
  const value = sample();
  const keys = createKeys();
  await keys.save('claude', value);
  const release = hold(value);
  await keys.forget('claude');
  const variants = [value, encodeURIComponent(value), encodeURIComponent(encodeURIComponent(value)),
    Buffer.from(value).toString('base64'), Buffer.from(value).toString('base64url'),
    Buffer.from(value).toString('hex'), encodeURIComponent(Buffer.from(value).toString('base64')),
    encodeURIComponent(value).replace(/%../g, m => m.toLowerCase())];
  for (const variant of variants) {
    assert.ok(!hide('secret ' + variant).includes(variant));
    assert.ok(!JSON.stringify(hideObject([{ [variant]: variant }])).includes(variant));
    const result = hide(Buffer.from('secret ' + variant));
    assert.ok(Buffer.isBuffer(result) && !result.includes(variant));
  }
  const image = Buffer.from([255, 251, 0, 98, 97, 0]);
  assert.deepEqual(hide(image), image);
  const wide = Buffer.from(value, 'utf16le');
  assert.ok(!hide(wide).includes(wide));
  release();
  assert.equal(hasKeys(), false);
});

test('a key forgotten halfway through a download stays masked across chunks', async () => {
  const value = sample(), release = hold(value);
  const prefix = Buffer.alloc(65535, 255);
  async function* source() {
    yield Buffer.concat([prefix, Buffer.from(value.slice(0, 10))]);
    release();
    yield Buffer.from(value.slice(10));
  }
  const chunks = [];
  for await (const chunk of hideStream(source())) chunks.push(chunk);
  const result = Buffer.concat(chunks);
  assert.ok(!result.includes(value) && result.subarray(0, prefix.length).equals(prefix));
  assert.equal(hasKeys(), false);
});

test('Windows Credential Manager round trip uses only the test entry', { skip: process.platform !== 'win32' }, async t => {
  let entry;
  try { entry = await windowsTestEntry(); }
  catch (err) {
    if (err.code !== 'EPERM' || err.syscall !== 'spawn') throw err;
    t.diagnostic('Child pipes unavailable. Checking the Windows functions directly inside PowerShell.');
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const file = fileURLToPath(new URL('../lib/credentials.ps1', import.meta.url));
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', file, 'test', 'Studio test'], { stdio: 'inherit', windowsHide: true, timeout: 15000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
    return;
  }
  const value = sample();
  await entry.save(value);
  try {
    assert.ok((await entry.read()) === value);
  } finally {
    await entry.forget();
  }
  assert.ok((await entry.read()) === null);
});
