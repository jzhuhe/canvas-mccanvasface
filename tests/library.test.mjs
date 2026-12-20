import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { replay, story } from '../app/core.js';
import { startServer } from '../server.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLibrary } from '../lib/library.mjs';
process.env.STUDIO_AI_FAKE = '1';
import { createFolder } from '../lib/saves/folder.mjs';

const fresh = async () => createLibrary(await mkdtemp(join(tmpdir(), 'studio-')));

test('a save plug gets only checked changes, with the revision held through the write', async () => {
  const folder = createFolder(await mkdtemp(join(tmpdir(), 'studio-plug-')));
  const changes = [];
  const lib = createLibrary({ ...folder, edit: (id, work) => folder.edit(id, async data => {
    const change = await work(data);
    changes.push(change);
    return change;
  }) });
  const { id } = await lib.act(null, 'board.create', { title: 'One' });
  await assert.rejects(lib.act(id, 'version.add', { items: [] }), /at least one/);
  await lib.act(id, 'version.add', { id: 'v', items: [{ kind: 'text', text: 'One' }] });
  const asked = await lib.act(id, 'request.add', { id: 'r', type: 'branch', from: ['v'] });
  assert.equal(changes[0].event.args.label, '1A');
  assert.deepEqual(changes[1].after, [asked.jobs.r]);
  await lib.claim(id, 'r', 'Sample');
  const restarted = await createLibrary(folder.libraryPath).load(id);
  assert.ok(restarted.revision > asked.revision);
  assert.equal(restarted.jobs.r.state, 'working');
  await assert.rejects(lib.act(id, 'undo', { revision: asked.revision }), /changed a moment ago/);
  assert.equal(changes.length, 3);
  assert.deepEqual(await lib.load(id), restarted);
});

test('a damaged board does not hide the others, and lost changes are counted', async () => {
  const lib = await fresh();
  const good = (await lib.act(null, 'board.create', { title: 'Good' })).id;
  const bad = (await lib.act(null, 'board.create', { title: 'Bad' })).id;
  await writeFile(await lib.logPath(bad), 'broken\n');
  const boards = await lib.listBoards();
  assert.deepEqual(boards.map((b) => [b.id, !!b.broken]), [[good, false], [bad, true]]);
  await appendFile(await lib.logPath(good), '{"half\n');
  assert.equal((await lib.load(good)).damaged, 1);
});

test('a lock left by a program that stopped is put aside', { timeout: 10000 }, async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'Locked' });
  const locks = join(lib.libraryPath, id, 'locks');
  await mkdir(locks, { recursive: true });
  await writeFile(join(locks, 'write.lock'), '999999 ' + Date.now() + ' gone');
  await lib.act(id, 'board.rename', { title: 'Free' });
  await lib.act(id, 'board.rename', { title: 'Free again' });
  const left = await readdir(locks);
  assert.equal(left.filter((f) => f.endsWith('.lock') && f.startsWith('DNU-left-')).length, 1);
  assert.equal(left.length, 3, 'ordinary saves leave nothing behind');
});

test('long documents stay in their file and outside links are noticed', async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'Files' });
  const dir = await mkdtemp(join(tmpdir(), 'studio-src-'));
  await writeFile(join(dir, 'long.txt'), 'a'.repeat(1024 ** 2 + 1));
  await writeFile(join(dir, 'fonts.html'), '<link href="https://example.com/font.css" rel="stylesheet"><p>Hi');
  await writeFile(join(dir, 'plain.html'), '<a href="https://example.com">A link is fine</a>');
  assert.equal((await lib.importPath(id, join(dir, 'long.txt'))).kind, 'file');
  assert.equal((await lib.importPath(id, join(dir, 'fonts.html'))).online, true);
  assert.equal((await lib.importPath(id, join(dir, 'plain.html'))).online, undefined);
});

test('undo works on a saved board, and a stale undo is refused', async (t) => {
  const lib = await fresh();
  const server = await startServer({ library: lib.libraryPath, port: 4900 });
  t.after(() => server.close());
  const at = 'http://127.0.0.1:' + server.address().port + '/api/boards/';
  const act = async (id, op, args) => (await fetch(at + id + '/act', { method: 'POST', body: JSON.stringify({ op, args }) })).json();
  const { id, revision } = await act('new', 'board.create', { title: 'One' });
  const two = await act(id, 'board.rename', { title: 'Two' });
  assert.match((await act(id, 'undo', { revision })).error, /changed a moment ago/);
  const seen = (await lib.load(id)).events.at(-1).id;
  assert.match((await act(id, 'undo', { seen })).error, /changed a moment ago/);
  assert.match((await act(id, 'restore', { to: seen })).error, /changed a moment ago/);
  const undone = await act(id, 'undo', { revision: two.revision });
  assert.equal(undone.board.title, 'One');
  assert.equal(undone.undoText, 'Undid: renamed the board to Two');
  assert.equal('events' in undone, false);
});

test('an undo is skipped when the change it followed was lost', async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'One' });
  await lib.act(id, 'board.rename', { title: 'Two' });
  const { events } = await lib.act(id, 'board.rename', { title: 'Three' });
  await lib.act(id, 'undo', { seen: events.at(-1).id });
  const log = await lib.logPath(id);
  const lines = (await readFile(log, 'utf8')).split('\n');
  lines[2] = '{"half';
  await writeFile(log, lines.join('\n'));
  const { events: left, damaged } = await lib.load(id);
  assert.equal(replay(left).title, 'Two');
  assert.equal(damaged, 2);
});

test('a board whose start or whole history is lost is shown as unreadable', async () => {
  const lib = await fresh();
  const one = (await lib.act(null, 'board.create', { title: 'One' })).id;
  const two = (await lib.act(null, 'board.create', { title: 'Two' })).id;
  await lib.act(one, 'board.rename', { title: 'Still here' });
  const log = await lib.logPath(one);
  await writeFile(log, 'broken\n' + (await readFile(log, 'utf8')).split('\n').slice(1).join('\n'));
  await writeFile(await lib.logPath(two), '');
  assert.deepEqual((await lib.listBoards()).map((b) => b.broken), [true, true]);
});

test('many programs meeting one abandoned lock all save, once each', { timeout: 30000 }, async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'Busy' });
  const locks = join(lib.libraryPath, id, 'locks');
  await mkdir(locks, { recursive: true });
  await writeFile(join(locks, 'write.lock'), '999999 ' + Date.now() + ' gone');
  async function run(command, args) {
    const child = spawn(command, args, { stdio: 'inherit' });
    assert.equal((await once(child, 'exit'))[0], 0);
  }
  const cli = new URL('../studio.mjs', import.meta.url);
  const dir = await mkdtemp(join(tmpdir(), 'studio-src-'));
  await writeFile(join(dir, 'a.txt'), 'hello');
  await Promise.all(Array.from({ length: 8 }, (_, n) => run(process.execPath, [cli.pathname.slice(process.platform === 'win32' ? 1 : 0).replaceAll('%20', ' '),
    '--library', lib.libraryPath, 'add', id, join(dir, 'a.txt'), '--title', 'V' + n])));
  const { events, damaged } = await lib.load(id);
  assert.equal(damaged, undefined);
  assert.equal(replay(events).versions.length, 8);
});

test('the whole history can be told after a damaged line, and what was lost is named', async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'One' });
  const items = [{ kind: 'text', part: 'Home', text: 'x' }];
  await lib.act(id, 'version.add', { items });
  const b = (await lib.act(id, 'version.add', { items })).events.at(-1).args.id;
  const { events } = await lib.act(id, 'main.set', { id: b });
  await lib.act(id, 'undo', { seen: events.at(-1).id });
  const log = await lib.logPath(id), lines = (await readFile(log, 'utf8')).split('\n');
  lines[2] = lines[2].slice(0, 40);
  await writeFile(log, lines.join('\n'));
  const left = await lib.load(id);
  assert.deepEqual(story(left.events).map((e) => e.text), ['Started the board', 'Added 1A']);
  assert.deepEqual(left.lost.map((l) => l.line), [3, 4, 5]);
  assert.equal(left.lost[1].at, JSON.parse(lines[3]).at);
  assert.equal(await readFile(log, 'utf8'), lines.join('\n'), 'the file is left as it is');
  await lib.act(id, 'version.add', { items });
  assert.equal(replay((await lib.load(id)).events).versions.length, 2);
});

test('the round is saved with a new version', async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'One' });
  await lib.act(id, 'version.add', { items: [{ kind: 'text', part: 'Home', text: 'x' }] });
  assert.equal((await lib.load(id)).events.at(-1).args.round, 1);
});

test('an undo made on a board with a damaged change still counts after a reload', async () => {
  const lib = await fresh();
  const { id } = await lib.act(null, 'board.create', { title: 'One' });
  await lib.act(id, 'version.add', { items: [{ kind: 'text', part: 'Home', text: 'x' }] });
  await appendFile(await lib.logPath(id), JSON.stringify({ id: 'e-bad', at: new Date().toISOString(), by: 'You', op: 'main.set', args: { id: 'nowhere' } }) + '\n');
  const seen = (await lib.load(id)).events.at(-1).id;
  assert.equal(replay((await lib.act(id, 'undo', { seen })).events).versions.length, 0);
  assert.equal(replay((await lib.load(id)).events).versions.length, 0);
});
