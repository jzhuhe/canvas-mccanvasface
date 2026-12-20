import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as old from './old/core-format-1.js';
import { replay } from '../app/core.js';
import { createLibrary } from '../lib/library.mjs';
import { createMemoryStore } from '../app/store-memory.js';

const temp = () => mkdtemp(join(tmpdir(), 'studio-format-'));
const items = [{ kind: 'text', text: 'One' }];
const parse = bytes => bytes.toString().split('\n').filter(Boolean).map(line => JSON.parse(line));

async function legacy(damaged = false) {
  const root = await temp(), dir = join(root, 'board');
  await mkdir(dir);
  let events = [];
  function add(op, args) { events = old.append(events, old.makeEvent(op, args)); }
  add('board.create', { id: 'board', title: 'Original' });
  add('version.add', { items, id: 'a' });
  add('request.add', { id: 'r', type: 'branch', from: ['a'], count: 2 });
  add('version.add', { items, requestId: 'r' });
  add('request.add', { id: 'other', type: 'branch', from: ['a'] });
  const bytes = Buffer.from(events.map(e => JSON.stringify(e)).join('\r\n') + (damaged ? '\r\n{"bad":' : ''));
  const file = join(dir, 'events.jsonl');
  await writeFile(file, bytes);
  return { lib: createLibrary(root), dir, file, bytes, events };
}

async function verifyUpgrade(lib, id) {
  const file = await lib.logPath(id), bytes = await readFile(file);
  const before = parse(bytes), expected = old.replay(before);
  const { events } = await lib.load(id);
  assert.equal(events[0].args.format, 2);
  assert.deepEqual(replay(events), expected);
  await lib.act(id, 'board.rename', { title: 'Test on copy' });
  assert.deepEqual(await readFile(join(await lib.boardDir(id), 'events-format-1.jsonl')), bytes);
  const saved = parse(await readFile(file));
  assert.deepEqual(saved.slice(0, -1), events);
  assert.deepEqual(old.replay(saved), replay(saved));
  for (const e of saved.slice(0, -1)) {
    assert.deepEqual(replay(saved, e.id), old.replay(before, e.id));
    if (e.op === 'version.add') assert.equal(e.args.label, replay(saved, e.id).versions.at(-1).label);
    if (['request.add', 'version.add'].includes(e.op)) assert.ok(e.args.round);
  }
}

test('format 1 reads write nothing and old requests with even one result count as done', async () => {
  const { lib, dir, file, bytes } = await legacy();
  const modified = (await stat(file)).mtimeMs;
  const { jobs } = await lib.load('board');
  assert.equal(jobs.r.state, 'done');
  assert.equal(jobs.other.state, 'waiting');
  assert.deepEqual(await readdir(dir), ['events.jsonl']);
  assert.equal((await stat(file)).mtimeMs, modified);
  assert.deepEqual(await readFile(file), bytes);
});

test('first write preserves the bytes and both cores replay the same upgraded board', async () => {
  await verifyUpgrade((await legacy()).lib, 'board');
});

test('damaged lines stay in the backup and are still reported after a job upgrades the board', async () => {
  const { lib, dir, bytes } = await legacy(true);
  const before = await lib.load('board');
  assert.equal(before.damaged, 1);
  await lib.claim('board', 'other', 'Codex');
  const after = await lib.load('board');
  assert.deepEqual(after.lost, before.lost);
  assert.deepEqual(after.events, before.events);
  assert.deepEqual(await readFile(join(dir, 'events-format-1.jsonl')), bytes);
});

test('a newer format opens but rejects changes and job claims', async () => {
  const { lib, events, file } = await legacy();
  events[0].args.format = 3;
  const text = events.map(e => JSON.stringify(e)).join('\n');
  await writeFile(file, text);
  assert.equal(replay((await lib.load('board')).events).title, 'Original');
  const message = /This board was saved by a newer version. Update the app to change it./;
  await assert.rejects(lib.act('board', 'board.rename', { title: 'No' }), message);
  await assert.rejects(lib.claim('board', 'other', 'Codex'), message);
  await assert.rejects(lib.importPath('board', file), message);
  await assert.rejects(lib.upload('board', 'test.txt'), message);
  assert.deepEqual(await readdir(await lib.boardDir('board')), ['events.jsonl']);
  assert.equal(await readFile(file, 'utf8'), text);
});

test('labels survive undo, reload and restore and cannot be reused in either store', async () => {
  const { lib, events } = await legacy();
  for (const store of [lib, createMemoryStore({ events, files: {} })]) {
    const add = () => store.act('board', 'version.add', { items, round: 1, label: '1A' });
    const latest = result => (result.board || replay(result.events)).versions.at(-1).label;
    const first = await add();
    const point = first.events?.at(-1).id ?? (await store.history('board')).at(-1).id;
    assert.equal(latest(first), '1B');
    await store.act('board', 'undo', { revision: first.revision });
    const next = await add();
    assert.equal(latest(next), '1C');
    assert.equal(latest(await store.load('board')), '1C');
    await store.act('board', 'restore', { to: point, revision: next.revision });
    assert.equal(latest(await add()), '1D');
  }
});

test('upgrade a temporary copy of a real library', async t => {
  // Point STUDIO_UPGRADE_LIBRARY at a backup of your own library to check it upgrades. Skipped otherwise.
  const source = process.env.STUDIO_UPGRADE_LIBRARY;
  if (!source) return t.skip('Set STUDIO_UPGRADE_LIBRARY to test your own library');
  try { await stat(source); }
  catch (err) { if (err.code === 'ENOENT') return t.skip('No backup here'); throw err; }
  const copy = join(await temp(), 'library');
  await cp(source, copy, { recursive: true });
  const lib = createLibrary(copy);
  const boards = await lib.revisions();
  assert.ok(boards.length);
  for (const { id } of boards) await verifyUpgrade(lib, id);
});

test('an older writer on a format 2 board also reserves its label', async () => {
  const { lib, file } = await legacy();
  const { events } = await lib.act('board', 'version.add', { items });
  const mixed = old.append(events, old.makeEvent('version.add', { items }));
  await writeFile(file, mixed.map(e => JSON.stringify(e)).join('\n'));
  const saved = await lib.act('board', 'version.add', { items });
  assert.deepEqual(replay(saved.events).versions.map(v => v.label), ['1A', '2A', '2B', '2C', '2D']);
});

test('a waiting job answered by the old writer stays closed until retry', async () => {
  const { lib, file } = await legacy();
  const { events } = await lib.act('board', 'request.add', { id: 'new', type: 'branch', from: ['a'] });
  const mixed = old.append(events, old.makeEvent('version.add', { items, requestId: 'new' }));
  await writeFile(file, mixed.map(e => JSON.stringify(e)).join('\n'));
  assert.equal((await lib.load('board')).jobs.new.state, 'done');
  await assert.rejects(lib.claim('board', 'new', 'Codex'), /retry/);
  await lib.retry('board', 'new');
  assert.equal((await lib.claim('board', 'new', 'Codex')).attempt, 2);
});

test('a conflicting backup prevents a write without replacing either file', async () => {
  const { lib, dir, file, bytes } = await legacy();
  const backup = join(dir, 'events-format-1.jsonl');
  await writeFile(backup, 'A different original');
  await assert.rejects(lib.act('board', 'board.rename', { title: 'Blocked' }), /different backup/);
  assert.deepEqual(await readFile(file), bytes);
  assert.equal(await readFile(backup, 'utf8'), 'A different original');
});
