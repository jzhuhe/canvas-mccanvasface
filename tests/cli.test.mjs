import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createLibrary } from '../lib/library.mjs';
process.env.STUDIO_AI_FAKE = '1';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'DNU studio cli '));
  const path = join(dir, 'local library');
  const env = { ...process.env, STUDIO_LIBRARY: path };
  const library = createLibrary(path);
  let sequence = 0;
  // File descriptors also work in Windows environments that block child-process pipes.
  function start(...args) {
    const out = join(dir, String(++sequence));
    const err = out + '.err';
    const stdout = openSync(out, 'wx'), stderr = openSync(err, 'wx');
    try {
      const child = spawn(process.execPath, ['studio.mjs', ...args], {
        env, stdio: ['ignore', stdout, stderr], timeout: 15_000,
      });
      return { child, exit: once(child, 'exit'), out, err };
    } finally {
      closeSync(stdout);
      closeSync(stderr);
    }
  }
  async function cli(...args) {
    const { exit, out, err } = start(...args);
    const [code] = await exit;
    const stderr = await readFile(err, 'utf8');
    if (code !== 0) throw new Error(stderr || 'Command stopped unexpectedly.');
    return { stdout: await readFile(out, 'utf8'), stderr };
  }
  const run = async (...args) => (await cli(...args)).stdout.trim();
  const title = 'Le café "鳥" d’été';
  const id = await run('new', title);
  const show = async () => JSON.parse(await run('show', id, '--json'));
  return { dir, path, library, cli, run, title, id, show, start };
}

test('new, boards, add, note and show preserve quotes, spaces, non-English names and files', async () => {
  const { dir, run, title, id, show } = await setup();
  const help = await run('--help');
  assert.equal(await run(), help);
  assert.match(help, /show <board>/);
  assert.match(help, /watch /);
  assert.match(await run('show', id), /Main: none yet/);
  const boards = await run('boards');
  assert.ok(boards.includes(id) && boards.includes(title));
  assert.ok(!(await run('--library', join(dir, 'other'), 'boards')).includes(title));
  const inputs = [
    ['page 你好.html', '<p>Bonjour</p>'],
    ["photo d'été.png", Buffer.from([137, 80, 78, 71])],
    ['notes.md', 'Une idée'],
    ['Another.url', '[InternetShortcut]\r\nURL=https://example.invalid/test'],
    ['misc.bin', 'example'],
  ];
  for (const [file, data] of inputs) await writeFile(join(dir, file), data);
  const label = '第一 "Try"';
  const note = '“Keep this” — 你好';
  await run('add', title, ...inputs.map(([file]) => join(dir, file)), 'http://example.invalid',
    '--part', 'Home=page 你好.html', '--part', 'Words=notes.md', '--title', label, '--by', 'Claude Code', '--summary', note);
  await run('note', id, '1A', note);
  const board = await show();
  assert.equal(board.title, title);
  const [v] = board.versions;
  assert.equal(v.title, label);
  assert.equal(v.by, 'Claude Code');
  assert.equal(v.summary, note);
  assert.equal(v.notes[0].text, note);
  assert.deepEqual(v.items.map(i => i.kind), ['page', 'image', 'text', 'link', 'file', 'link']);
  assert.equal(v.items[0].part, 'Home');
  assert.equal(v.items[2].part, 'Words');
  assert.equal(v.items[2].text, 'Une idée');
  assert.equal(v.items[3].url, 'https://example.invalid/test');
  assert.match(v.items[5].url, /^http:\/\/example\.invalid/);
  const plain = await run('show', title);
  assert.ok(plain.includes(label) && plain.includes(note) && plain.includes('open'));
  await assert.rejects(run('note', id, '7X', note), /not on this board/);
  await assert.rejects(run('add', id, 'file'), /--title/);
  await run('new', title);
  await assert.rejects(run('show', title), /Several boards/);
  assert.equal((await show()).id, id);
});

test('requests names the chosen parts, instructions, paths and notes, then add answers it', async () => {
  const { dir, path, library, run, title, id, show } = await setup();
  const file = join(dir, 'summer.txt');
  await writeFile(file, 'Keep this.');
  for (const t of ['Orange', 'Rose']) await run('add', id, file, '--title', t);
  const [a, b] = (await show()).versions;
  await run('note', title, '1B', 'Softer pink');
  await library.act(id, 'main.set', { id: b.id });
  await library.act(id, 'version.status', { id: a.id, status: 'picked' });
  const { events } = await library.act(id, 'request.add', {
    type: 'combine', from: [a.id, b.id], instructions: 'Larger type',
    keep: [{ part: 'Header', picks: [{ versionId: a.id, itemId: a.items[0].id }] }],
  });
  const request = events.at(-1).args.id;
  const plain = await run('show', id);
  assert.match(plain, /Main.*1B/);
  assert.match(plain, /picked/);
  assert.match(plain, /Waiting.*Larger type/);
  assert.equal((await library.info()).aiSeen.all, null);
  const output = await run('requests');
  assert.ok(Object.values((await library.info()).aiSeen.boards)[0] || (await library.info()).aiSeen.all);
  assert.equal(await run('requests', title), output);
  for (const expected of [request, '1A', '1B', 'Header from 1A', 'Larger type', 'Softer pink',
    ...[a, b].map(v => join(path, id, 'files', v.items[0].file))]) assert.ok(output.includes(expected), expected);
  await run('add', id, '--part', 'Header=' + file, '--request', request, '--title', 'Combined');
  const board = await show();
  assert.deepEqual(board.versions[2].parents, [a.id, b.id]);
  assert.equal(board.versions[2].items[0].part, 'Header');
  assert.equal(board.requests[0].status, 'done');
  assert.doesNotMatch(await run('requests'), /Larger type/);
  await run('add', id, file, '--parent', '1B', '--parent', '2A', '--title', 'Third');
  assert.deepEqual((await show()).versions[3].parents, [b.id, board.versions[2].id]);
});

test('two processes add at once, keeping separate files and versions', async () => {
  const { dir, path, run, id, show } = await setup();
  const file = join(dir, 'sample.txt');
  await writeFile(file, 'First');
  await Promise.all(['East', 'West'].map(name => run('add', id, file, '--title', name)));
  await writeFile(file, 'Changed');
  const { versions } = await show();
  assert.deepEqual(versions.map(v => v.title).sort(), ['East', 'West']);
  assert.deepEqual(versions.map(v => v.label), ['1A', '1B']);
  const files = versions.map(v => v.items[0].file);
  assert.notEqual(files[0], files[1]);
  for (const f of files) assert.equal(await readFile(join(path, id, 'files', f), 'utf8'), 'First');
});

async function damagedHistory(line) {
  const { path, cli, run, id, show } = await setup();
  await run('add', id, 'https://example.invalid', '--title', 'First');
  const history = join(path, id, 'events.jsonl');
  await appendFile(history, line);
  const before = await readFile(history, 'utf8');
  const { stderr, stdout } = await cli('show', id);
  assert.match(stderr, /warn|ignor|damag|skip/i);
  assert.match(stdout, /First/);
  await run('note', id, '1A', 'Still here');
  assert.ok((await readFile(history, 'utf8')).startsWith(before));
  assert.equal((await show()).versions[0].notes[0].text, 'Still here');
}

test('truncated last line warns, preserves history and allows another change',
  () => damagedHistory('{"op":'));

test('unplayable last event warns, preserves history and allows another change',
  () => damagedHistory(JSON.stringify({
    id: 'e-broken', at: new Date().toISOString(), by: 'You', op: 'main.set', args: { id: 'missing-version' },
  }) + '\n'));

test('watch reports one line per new request, even when two arrive together', async t => {
  const { start, library, run, id, show } = await setup();
  await run('add', id, 'https://example.invalid', '--title', 'First');
  const from = [(await show()).versions[0].id];
  const ask = instructions => library.act(id, 'request.add', { type: 'branch', from, instructions });
  await ask('Existing');
  const { child, exit, out, err } = start('watch', id);
  t.after(async () => {
    child.kill();
    await exit;
  });
  const signal = AbortSignal.timeout(10_000);
  while (!(await readFile(err, 'utf8')).includes('Watching')) await wait(25, null, { signal });
  assert.ok(Object.values((await library.info()).aiSeen.boards)[0] || (await library.info()).aiSeen.all);
  await ask('First\nchange');
  await ask('Second change');
  let output;
  while (!(output = await readFile(out, 'utf8')).includes('Second change')) await wait(25, null, { signal });
  assert.match(output.trim(), /^[^\n]*First change\r?\n[^\n]*Second change$/);
});

test('a missing file is named and the other requests still come through', async () => {
  const { dir, path, library, run, show } = await setup();
  const boards = [];
  for (const title of ['One', 'Two']) {
    const { id } = await library.act(null, 'board.create', { title });
    const file = join(dir, title + '.txt');
    await writeFile(file, title);
    await run('add', id, file, '--title', title);
    const { events } = await library.load(id);
    const version = events.at(-1).args;
    await library.act(id, 'request.add', { type: 'branch', from: [version.id], instructions: 'Change ' + title });
    boards.push({ id, file: version.items[0].file });
  }
  const gone = join(path, boards[0].id, 'files', boards[0].file);
  await rename(gone, join(path, boards[0].id, 'files', boards[0].file.split('/')[0], 'DNU-moved.txt'));
  const out = await run('requests');
  assert.match(out, /Change One/);
  assert.match(out, /Change Two/);
  assert.match(out, /missing or cannot be used.*One\.txt/);
});

async function withRequest(count = 1) {
  const context = await setup();
  const { id, library, run, show } = context;
  await run('add', id, 'https://example.invalid', '--title', 'First');
  const from = [(await show()).versions[0].id];
  const { events } = await library.act(id, 'request.add', { type: 'branch', from, count, instructions: 'More colour' });
  const request = events.at(-1).args.id;
  const job = async () => (await library.load(id)).jobs[request];
  const add = by => run('add', id, 'https://example.invalid', '--title', 'Result', '--by', by, '--request', request);
  return { ...context, request, job, add, asked: events.at(-1).id };
}

test('two processes race to take one request and only its owner can supply the two versions', async () => {
  const { run, request, job, id, add, path } = await withRequest(2);
  const tools = ['Claude Code', 'Codex'];
  const claims = await Promise.allSettled(tools.map(by => run('take', id, request, '--by', by)));
  assert.equal(claims.filter(c => c.status === 'fulfilled').length, 1);
  const winner = claims.findIndex(c => c.status === 'fulfilled');
  assert.match(claims[1 - winner].reason.message, new RegExp(tools[winner]));
  const listing = await run('requests', id);
  assert.ok(listing.includes(tools[winner]));
  assert.doesNotMatch(listing, /More colour/);
  await assert.rejects(add(tools[1 - winner]), /working/);
  await add(tools[winner]);
  assert.equal((await job()).state, 'working');
  await add(tools[winner]);
  assert.equal((await job()).state, 'done');
  assert.equal((await job()).versionIds.length, 2);
  await assert.rejects(add(tools[winner]), /retry/);
  const log = await readFile(join(path, id, 'jobs.jsonl'), 'utf8');
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).state), ['waiting', 'working', 'working', 'done']);
});

test('undo and restore leave a result closed and only retry allows another attempt', async () => {
  const { run, request, job, id, add, library, asked, show } = await withRequest();
  await add('Codex');
  const seen = (await library.load(id)).events.at(-1).id;
  await library.act(id, 'undo', { seen });
  assert.equal((await job()).state, 'done');
  await assert.rejects(run('take', id, request, '--by', 'Codex'), /retry/);
  await library.act(id, 'restore', { to: asked });
  assert.doesNotMatch(await run('requests', id), /More colour/);
  await run('retry', id, request);
  assert.equal((await job()).attempt, 2);
  assert.match(await run('requests', id), /More colour/);
  await add('Claude Code');
  assert.equal((await job()).state, 'done');
  assert.equal((await show()).versions.at(-1).label, '2B');
  await run('retry', id, request);
  await add('Codex');
  assert.equal((await job()).attempt, 3);
  assert.equal((await show()).versions.at(-1).label, '2C');
});

test('cancel, stop and uncertain failure stay closed until explicitly retried', async () => {
  const { library, id, request, job, add } = await withRequest();
  const { events } = await library.act(id, 'request.cancel', { id: request });
  await library.act(id, 'undo', { seen: events.at(-1).id });
  assert.equal((await job()).state, 'stopped');
  await assert.rejects(library.claim(id, request, 'Codex'), /retry/);
  await library.retry(id, request);
  await library.claim(id, request, 'Codex');
  await assert.rejects(library.finish(id, request, 'Codex'), /versions first/);
  const parent = events.find(e => e.op === 'version.add').args.id;
  await assert.rejects(library.finish(id, request, { by: 'Codex', versionIds: [parent] }), /versions first/);
  await library.fail(id, request, { by: 'Codex', sent: true, error: 'Connection lost.' });
  assert.equal((await job()).state, 'failed');
  assert.match((await job()).error, /It may have been charged/);
  await assert.rejects(add('Codex'), /retry/);
  await library.retry(id, request);
  await library.claim(id, request, 'Codex');
  await assert.rejects(library.fail(id, request, { by: 'Codex', attempt: 2 }), /ended/);
  await library.stop(id, request);
  assert.equal((await job()).state, 'stopped');
});

test('requests leaves out boards that need a newer version', async () => {
  const { library, id, run } = await withRequest();
  const log = await library.logPath(id);
  const { events } = await library.load(id);
  events[0].args.format = 3;
  await writeFile(log, events.map(e => JSON.stringify(e)).join('\n'));
  assert.doesNotMatch(await run('requests'), /More colour/);
  await assert.rejects(run('requests', id), /newer version/);
});

test('watch reports a request taken between polls once, then its explicit retry once', async t => {
  const { start, library, id, show } = await withRequest();
  const { child, exit, out, err } = start('watch', id);
  t.after(async () => { child.kill(); await exit; });
  const signal = AbortSignal.timeout(10_000);
  while (!(await readFile(err, 'utf8')).includes('Watching')) await wait(25, null, { signal });
  const from = [(await show()).versions[0].id];
  const { events } = await library.act(id, 'request.add', { type: 'branch', from, instructions: 'Only once' });
  const request = events.at(-1).args.id;
  await library.claim(id, request, 'Codex');
  await library.stop(id, request);
  while (!(await readFile(out, 'utf8')).includes('Only once')) await wait(25, null, { signal });
  await library.retry(id, request);
  await library.act(id, 'board.rename', { title: 'Next' });
  while ((await readFile(out, 'utf8')).trim().split('\n').length < 2) await wait(25, null, { signal });
  await wait(450);
  const lines = (await readFile(out, 'utf8')).trim().split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines.every(line => line.includes('Only once')));
});
