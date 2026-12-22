import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createMemoryStore } from '../app/store-memory.js';
import { createLibrary } from '../lib/library.mjs';
process.env.STUDIO_AI_FAKE = '1';
import { createFolder } from '../lib/saves/folder.mjs';
import { startServer } from '../server.mjs';
import { hold } from '../lib/keys.mjs';
import { guarded } from '../app/config.js';
import { createHttpStore } from '../app/store-http.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'DNU studio http '));
  const library = join(dir, 'library');
  const server = await startServer({ library, port: 0 });
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const base = 'http://127.0.0.1:' + port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const get = (path, options) => fetch(base + path, options);
  const cli = async (...args) => {
    const child = spawn(process.execPath, ['studio.mjs', '--library', library, ...args], { stdio: 'inherit' });
    assert.equal((await once(child, 'exit'))[0], 0);
  };
  const post = (path, op, args) => get(path + '/act', { method: 'POST',
    headers: { Origin: base }, body: JSON.stringify({ op, args }) });
  const { id } = await (await post('/api/boards/new', 'board.create', { title: 'Ü “two words”' })).json();
  assert.ok(id);
  return { dir, base, port, id, get, cli, post, library, server, board: '/api/boards/' + id };
}

function comparable(value) {
  return JSON.parse(JSON.stringify(value, (key, v) => {
    if (['createdAt', 'updatedAt', 'at'].includes(key)) return typeof v;
    if (key === 'id' && (v.startsWith('e-') || v.startsWith('j-') || v.length === 36)) return 'generated';
    return v;
  }));
}

test('the demo and HTTP send only prepared boards, history and previews for the same actions', async t => {
  const { base } = await setup(t);
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (path, init) => original(new URL(path, base), init));
  const http = createHttpStore(), memory = createMemoryStore({});
  const items = [{ kind: 'text', id: 'i', text: 'Hello' }];
  const keys = ['board', 'canUndo', 'jobs', 'revision', 'undoText'];
  const compare = (a, b) => {
    assert.doesNotMatch(JSON.stringify(a), /"(events|op|args|seen)":/);
    assert.deepEqual(comparable(a), comparable(b));
  };
  let revision = 0;
  for (const [op, args, made] of [
    ['board.create', { title: 'Shared', id: 'same' }, null],
    ['version.add', { id: 'v', items }, 'v'],
    ['note.add', { id: 'v', noteId: 'n', text: 'Keep this' }, 'n'],
    ['request.add', { id: 'r', from: ['v'], type: 'branch' }, 'r'],
    ['request.cancel', { id: 'r' }, null],
    ['undo', {}, null],
    ['version.add', { id: 'second', items }, 'second'],
  ]) {
    const id = revision ? 'same' : null;
    if (op === 'undo') args.revision = revision;
    const result = await http.act(id, op, args);
    compare(result, memory.act(id, op, args));
    assert.deepEqual(Object.keys(result).sort(), [...keys, 'id', 'made'].sort());
    assert.equal(result.made, made);
    assert.ok(result.revision > revision);
    revision = result.revision;
    const now = await http.load('same');
    assert.deepEqual(Object.keys(now).sort(), keys);
    compare(now, memory.load('same'));
    assert.deepEqual(now, Object.fromEntries(keys.map(k => [k, result[k]])));
  }
  const lines = await http.history('same'), demo = memory.history('same');
  compare(lines, demo);
  assert.deepEqual(Object.keys(lines[0]).sort(), ['at', 'by', 'id', 'text']);
  assert.equal(lines[0].text, 'Started the board');
  const past = await http.at('same', lines[1].id);
  compare(past, memory.at('same', demo[1].id));
  assert.equal(past.newer, 1);
  assert.equal(past.board.versions[0].notes.length, 0);
  assert.equal(past.recent.at(-1).text, 'Added 1B');
  const to = lines[1].id;
  await assert.rejects(http.act('same', 'restore', { to, revision: revision - 1 }), /changed a moment ago/);
  assert.throws(() => memory.act('same', 'undo', { revision: revision - 1 }), /changed a moment ago/);
  compare(await http.act('same', 'restore', { to, revision }),
    memory.act('same', 'restore', { to: demo[1].id, revision }));
  compare((await http.listBoards()).find(b => b.id === 'same'), memory.listBoards()[0]);
});

test('a refresh distinguishes new versions from those brought back across grouped changes', async t => {
  const { get, post, board } = await setup(t);
  const refresh = async since => (await get(board, { headers: { 'X-Studio-Since': String(since) } })).json();
  const act = async (op, args) => (await post(board, op, args)).json();
  const before = await refresh(0);
  const { made } = await act('version.add', { items: [{ kind: 'text', text: 'A' }] });
  const note = await act('note.add', { id: made, text: 'B' });
  const undone = await act('undo', { revision: note.revision });
  assert.deepEqual((await refresh(before.historyLength)).added, [made]);
  const [first] = await (await get(board + '/history')).json();
  await act('restore', { to: first.id, revision: undone.revision });
  const past = await refresh(0);
  assert.equal(past.restored, true);
  await act('undo', { revision: past.revision });
  await act('board.rename', { title: 'Updated' });
  const now = await refresh(past.historyLength);
  assert.equal(now.board.versions.length, 1);
  assert.deepEqual(now.added, []);
});

test('a page survives restart and job-only changes, with no idle log reads', { timeout: 10000 }, async t => {
  const { server, library, id, board, post } = await setup(t);
  const { made } = await (await post(board, 'version.add', { items: [{ kind: 'text', text: 'A' }] })).json();
  const old = await (await post(board, 'request.add', { type: 'branch', from: [made] })).json();
  await new Promise(resolve => server.close(resolve));
  const folder = createFolder(library), lib = createLibrary(library);
  await lib.claim(id, old.made, 'Worker');
  let reads = 0;
  const next = await startServer({ port: 0, library: { ...folder, load(...args) { reads++; return folder.load(...args); } } });
  t.after(() => { next.closeAllConnections(); next.close(); });
  const url = 'http://127.0.0.1:' + next.address().port + board;
  const live = await fetch(url + '/stream?after=' + old.revision);
  const reader = live.body.pipeThrough(new TextDecoderStream()).getReader();
  async function receive(revision) {
    let data = '';
    while (!data.includes('data:')) data += (await reader.read()).value;
    assert.equal(data.replace(': connected\n\n', ''), 'id: ' + revision + '\ndata: ' + revision + '\n\n');
  }
  await receive(old.revision + 1);
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(reads, 1);
  await lib.stop(id, old.made);
  await receive(old.revision + 2);
  await reader.cancel();
  const stale = await fetch(url + '/act', { method: 'POST', body: JSON.stringify({ op: 'undo', args: { revision: old.revision } }) });
  assert.equal(stale.status, 409);
});

test('a damaged line stays visible through save, history and preview without exposing the line', async t => {
  const { get, board, id, library, post } = await setup(t);
  await appendFile(join(library, id, 'events.jsonl'), '{"broken":"private');
  const read = async suffix => (await get(board + suffix)).json();
  const now = await read('');
  const saved = await (await post(board, 'board.rename', { title: 'Still here' })).json();
  const history = await read('/history');
  assert.equal(history.length, 2);
  const past = await read('/at/' + history[0].id);
  for (const data of [now, saved, past]) {
    assert.equal(data.damaged, 1);
    assert.deepEqual(data.lost, [{ line: 2, at: null }]);
    assert.doesNotMatch(JSON.stringify(data), /private|events/);
  }
  assert.deepEqual(now.board, past.board);
  assert.equal(past.revision, saved.revision);
  assert.ok(saved.revision > now.revision);
});

test('an old view finishing a load cannot suppress a new view’s refresh', async t => {
  const sources = [], original = globalThis.EventSource;
  globalThis.EventSource = class { constructor() { sources.push(this); } close() {} };
  t.after(() => { globalThis.EventSource = original; });
  let finish, calls = 0;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const store = createHttpStore();
  const leave = store.subscribe('b', () => {}, 1);
  const old = store.load('b');
  leave();
  const close = store.subscribe('b', () => calls++, 2);
  finish(Response.json({ revision: 3 }));
  await old;
  await sources[1].onmessage({ data: '3' });
  assert.equal(calls, 1);
  close();
});

test('Ask can price and retry a saved page offline with the model selected in settings', async t => {
  const { base, id } = await setup(t);
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (path, init) => original(new URL(path, base), {
    ...init, headers: { ...init?.headers, Origin: base },
  }));
  const store = createHttpStore();
  const settings = { ai: 'openrouter', model: 'sample-fast' };
  await store.saveKey(settings.ai, 'sample-only-9876');
  const router = (await store.ai()).ais.find(p => p.id === settings.ai);
  assert.equal(router.last4, '9876');
  assert.ok(router.models.includes(settings.model));
  const { made } = await store.act(id, 'version.add', {
    items: [{ kind: 'text', name: 'index.html', text: '<p>Hello</p>' }],
  });
  await store.act(id, 'note.add', { id: made, text: 'Original note' });
  const draft = { ...settings, type: 'branch', count: 1, from: [made],
    instructions: 'Edited note. Disconnect once', notesInInstructions: true };
  const quote = await store.estimate(id, draft);
  assert.ok(quote.usual > 0 && quote.usual < quote.estimate);
  const { made: request } = await store.act(id, 'request.add', draft);
  const failed = await store.job(id, request, 'run', { ...settings, maximum: quote.estimate });
  assert.match(failed.error, /may have been charged/);
  assert.equal((await store.retryPrice(id, request, settings)).estimate, quote.estimate);
  const retry = { ...settings, expectedAttempt: failed.attempt, maximum: quote.estimate };
  const result = await store.job(id, request, 'retry', retry);
  assert.equal(result.state, 'done');
  assert.equal(result.cost, 0);
  assert.equal(result.sent.model, settings.model);
  assert.equal(result.sent.instructions, draft.instructions);
  assert.deepEqual(result.sent.notes, []);
  await assert.rejects(store.job(id, request, 'retry', retry), /has changed/);
  await store.removeKey(settings.ai);
  assert.equal((await store.ai()).ais.find(p => p.id === settings.ai).saved, false);
});

test('the demo announces both delayed versions and keeps the job settled after undo', { timeout: 6000 }, async () => {
  const { sample } = await import('../app/sample.js');
  const store = createMemoryStore(sample);
  const arrival = () => new Promise(resolve => {
    const off = store.subscribe('coffee', () => { off(); resolve(); });
  });
  const ask = store.act('coffee', 'request.add', { from: ['v1a'], type: 'branch', count: 2 }, 0);
  await arrival();
  const first = store.load('coffee', ask.historyLength);
  assert.equal(first.added.length, 1);
  assert.equal(first.jobs[ask.made].state, 'working');
  await arrival();
  const result = store.load('coffee', ask.historyLength);
  assert.deepEqual(result.added, result.jobs[ask.made].versionIds);
  assert.deepEqual(result.board.versions.slice(-2).map(v => [v.label, v.by]), [['5A', 'Sample result'], ['5B', 'Sample result']]);
  const undone = store.act('coffee', 'undo', { revision: result.revision });
  assert.equal(undone.jobs[ask.made].state, 'done');
  assert.match(undone.undoText, /5B/);
});

test('the app loads from / without caching and a second server takes the next port', async t => {
  const { get, port } = await setup(t);
  for (const [url, file, mime] of [['/', 'index.html', 'text/html'], ['/core.js', 'core.js', 'text/javascript'],
    ['/styles.css', 'styles.css', 'text/css'], ['/app/store-http.js', 'store-http.js', 'text/javascript'],
    ['/screens/board.js', 'screens/board.js', 'text/javascript'],
    ['/app/screens/version.js', 'screens/version.js', 'text/javascript']]) {
    const res = await get(url);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.ok(res.headers.get('content-type').startsWith(mime));
    assert.equal(await res.text(), await readFile('app/' + file, 'utf8'));
  }
  const second = await startServer({ port });
  t.after(() => second.close());
  assert.ok(second.address().port > port);
});

test('store methods upload, save, load and review. A rejected rule leaves the log alone', async t => {
  const { get, id, board, base } = await setup(t);
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (path, init) => original(new URL(path, base), init));
  const store = createHttpStore();
  const name = "café #1's 日本語.md";
  const [item] = await store.addFiles(id, [new File(['Hello'], name, { type: 'text/markdown' })]);
  assert.equal(item.part, name.slice(0, -3));
  assert.equal(item.text, 'Hello');
  assert.equal(await (await get(store.fileUrl(id, item))).text(), 'Hello');
  const result = await store.act(id, 'version.add', { items: [item] });
  const { id: boardId, made, ...snapshot } = result;
  assert.equal(boardId, id);
  assert.deepEqual(await store.load(id), snapshot);
  assert.equal((await store.listBoards())[0].waiting, 1);
  await store.act(id, 'main.set', { id: made });
  assert.equal((await store.listBoards())[0].waiting, 0);
  const bad = await get(board + '/act', { method: 'POST', body: '{"op":"version.add","args":{}}' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /at least one/);
  assert.equal((await store.load(id)).revision, 3);
  assert.equal((await store.info()).mode, 'local');
  assert.ok((await store.act(null, 'board.create', { title: 'Another' })).id);
});

test('reject foreign hosts and origins, raw and encoded escapes and linked folders', async t => {
  const { base, get, post, board, id, dir } = await setup(t);
  function raw(path, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
      request(base, { method, headers, path }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
  }
  assert.equal(await raw('/', { Host: 'localhost.attacker.invalid' }), 403);
  for (const origin of ['null', 'https://example.invalid', 'http://127.0.0.1:1'])
    assert.equal(await raw(board + '/act', { Origin: origin }, 'POST'), 403);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/app/%2e%2e%5cpackage.json',
    '/files/' + id + '/f/../../events.jsonl', '/files/' + id + '/f/%2e%2e/secret',
    '/api/boards/..', '/files/' + id + '/f/C:%5Cbad', '//absolute', '/%2Fabsolute', '/%zz'])
    assert.equal(await raw(path), 400, path);
  for (const name of ['../bad', '..\\bad', '/absolute', 'C:\\windows', 'C:bad', '\\\\host\\path', '..']) {
    const res = await get(board + '/files?name=' + encodeURIComponent(name), { method: 'POST', body: 'x' });
    assert.equal(res.status, 400, name);
  }
  const files = join(dir, 'library', id, 'files');
  await mkdir(files, { recursive: true });
  await symlink(dir, join(files, 'escape'), 'junction');
  await writeFile(join(dir, 'secret'), 'private');
  assert.equal(await raw('/files/' + id + '/escape/secret'), 400);
  assert.equal((await post(board, 'version.add', { items: [{ kind: 'file', file: 'escape/secret' }] })).status, 400);
});

test('concurrent HTTP and CLI additions each see a distinct place in history', async t => {
  const { cli, id, post, get, board } = await setup(t);
  const add = async index => {
    const res = await post(board, 'version.add', {
      title: 'HTTP ' + index, items: [{ kind: 'text', text: 'Hello' }]
    });
    const result = await res.json();
    assert.equal(res.status, 200, result.error);
    return result.revision;
  };
  const count = 7;
  const indices = Array.from({ length: count }, (_, i) => i);
  const writes = indices.map(i => cli('add', id, 'README.md', '--title', 'CLI ' + i));
  const [positions] = await Promise.all([Promise.all(indices.map(add)), ...writes]);
  assert.equal(new Set(positions).size, count);
  const { board: { versions } } = await (await get(board)).json();
  assert.equal(versions.length, count * 2);
  assert.equal(new Set(versions.map(v => v.title)).size, count * 2);
});

test('a folder stays together and its sandboxed page can load its own pictures', async t => {
  const { dir, get, cli, id, board } = await setup(t);
  const site = join(dir, 'New café');
  await mkdir(join(site, 'img'), { recursive: true });
  await writeFile(join(site, 'index.html'), '<img src="img/a.png">');
  await writeFile(join(site, 'img', 'a.png'), 'picture');
  await cli('add', id, site, '--title', 'My page');
  const { board: { versions } } = await (await get(board)).json();
  const [item] = versions.at(-1).items;
  assert.equal(item.kind, 'page');
  const page = await get(createHttpStore().fileUrl(id, item));
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts; default-src 'self' data:/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /https:/);
  const src = (await page.text()).match(/src="(.*?)"/)[1];
  const image = await fetch(new URL(src, page.url));
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(await image.text(), 'picture');
});

test('a file above 100 MB is refused before the client sends its contents', async t => {
  const { board, base } = await setup(t);
  const response = await new Promise((resolve, reject) => {
    const req = request(base + board + '/files?name=oversize.bin', {
      method: 'POST', headers: { 'Content-Length': 100 * 1024 ** 2 + 1 }
    }, resolve);
    req.on('error', reject);
    req.flushHeaders();
  });
  assert.equal(response.statusCode, 413);
  response.resume();
  response.req.destroy();
});

test('30 MB upload comes back unchanged', async t => {
  const { get, id, board } = await setup(t);
  const body = Buffer.alloc(30 * 1024 ** 2, 42);
  const res = await get(board + '/files?name=large.bin', { method: 'POST', body });
  assert.equal(res.status, 200);
  const saved = await get(createHttpStore().fileUrl(id, await res.json()));
  assert.ok(body.equals(Buffer.from(await saved.arrayBuffer())));
});

test('live updates include CLI writes and requests updates aiSeen', { timeout: 15000 }, async t => {
  const { get, cli, board, id } = await setup(t);
  const info = async () => (await get('/api/info')).json();
  assert.equal((await info()).aiSeen.all, null);
  const live = await get(board + '/stream', { signal: AbortSignal.timeout(10000) });
  const reader = live.body.pipeThrough(new TextDecoderStream()).getReader();
  t.after(() => reader.cancel());
  await cli('add', id, 'https://example.invalid', '--title', 'Page');
  await cli('note', id, '1A', 'Good');
  let data = '';
  while (!data.includes('data: 3')) data += (await reader.read()).value;
  assert.equal((await (await get(board)).json()).revision, 3);
  const resumed = await get(board + '/stream', {
    headers: { 'Last-Event-ID': '2' }, signal: AbortSignal.timeout(3000)
  });
  const stream = resumed.body.pipeThrough(new TextDecoderStream()).getReader();
  let replayed = '';
  while (!replayed.includes('data:')) replayed += (await stream.read()).value;
  assert.match(replayed, /id: 3\ndata: 3/);
  assert.doesNotMatch(replayed, /id: 2/);
  await stream.cancel();
  await cli('requests', id);
  assert.ok(Date.parse(Object.values((await info()).aiSeen.boards)[0] || (await info()).aiSeen.all) > 0);
});

test('listeners share one EventSource until the last one stops', async t => {
  const sources = [];
  const original = globalThis.EventSource;
  globalThis.EventSource = class {
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.closed = true; }
  };
  t.after(() => { globalThis.EventSource = original; });
  const store = createHttpStore();
  let calls = 0;
  const first = store.subscribe('b', () => calls++);
  const second = store.subscribe('b', () => calls++);
  assert.equal(sources.length, 1);
  sources[0].onmessage({ data: '1' });
  first();
  assert.ok(!sources[0].closed);
  sources[0].onmessage({ data: '2' });
  assert.equal(calls, 3);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'b', revision: 3 }));
  const write = store.act('b', 'board.rename', { title: 'Mine' });
  await sources[0].onmessage({ data: '3' });
  await write;
  assert.equal(calls, 3);
  second();
  assert.ok(sources[0].closed);
});

test('only the app can let a saved page use the internet, and a page opened on its own stays in a frame', async t => {
  const { get, id, board } = await setup(t);
  const html = '<!doctype html><link rel="prerender" href="https://example.invalid"><iframe src="https://example.invalid"></iframe><p>Hi';
  const item = await (await get(board + '/files?name=a.html', { method: 'POST', body: html })).json();
  const url = createHttpStore().fileUrl(id, item);
  const rules = async (path, headers) => (await get(path, { headers })).headers.get('content-security-policy');
  assert.match(await rules(url + '?online=1', { 'Sec-Fetch-Site': 'same-origin' }), /https:/);
  for (const site of ['cross-site', 'none']) assert.doesNotMatch(await rules(url + '?online=1', { 'Sec-Fetch-Site': site }), /https:/);
  const shown = await (await get(url)).text();
  assert.ok(shown.startsWith('<!doctype html><script data-studio>'));
  assert.doesNotMatch(shown.split('</script>')[1], /prerender|<iframe src/);
  assert.match(shown, /<p>Hi$/);
  assert.match(await rules(url, { 'Sec-Fetch-Dest': 'document' }), /^default-src 'none'; frame-src 'self'/);
  assert.match(await rules('/'), /frame-src 'self'; frame-ancestors 'none'/);
  // Sample pages in /?demo are kept in the tab. Only that address may frame them, and still nothing from the network.
  assert.match(await rules('/?demo'), /^frame-src 'self' data: blob:; frame-ancestors 'none'$/);
  assert.match(await rules('/main.js?demo'), /^frame-src 'self'; frame-ancestors 'none'$/);
});

test('a change is asked for again when loading it failed', async t => {
  const sources = [], original = globalThis.EventSource;
  globalThis.EventSource = class { constructor() { sources.push(this); } close() {} };
  t.after(() => { globalThis.EventSource = original; });
  const store = createHttpStore();
  let calls = 0, up = true;
  t.mock.method(globalThis, 'fetch', async () => {
    if (!up) throw new TypeError('offline');
    return Response.json({ revision: 2 });
  });
  store.subscribe('b', () => { calls++; return store.load('b').catch(() => {}); });
  up = false;
  await sources[0].onmessage({ data: '2' });
  up = true;
  await sources[0].onmessage({ data: '2' });
  assert.equal(calls, 2);
  await new Promise(resolve => setImmediate(resolve));
  await sources[0].onmessage({ data: '2' });
  assert.equal(calls, 2, 'once loaded it is not asked for again');
});

test('a saved page keeps its own names and code', () => {
  const page = '<!doctype html><link rel="stylesheet" href="css/prerender.css"><script>const a="<iframe src=\\"https://x.invalid\\">"</script><p class="pre">Hi';
  const shown = guarded(new TextEncoder().encode(page));
  assert.ok(shown.endsWith(page.slice('<!doctype html>'.length)));
  assert.match(guarded(new TextEncoder().encode('<link href=/a rel=prerender>')), /<link href=\/a rel=pre\u200crender>$/);
  assert.ok(guarded(new Uint8Array([255, 254, 72, 0, 105, 0])).endsWith('Hi'), 'two-byte text is read as it was written');
});

test('export returns the saved page as an attachment without the preview script', async t => {
  const { get, board, id } = await setup(t);
  const body = '<!doctype html><h1>My page</h1>';
  const item = await (await get(board + '/files?name=index.html', { method: 'POST', body })).json();
  const path = createHttpStore().fileUrl(id, item);
  assert.match(await (await get(path)).text(), /data-studio/);
  const response = await get(path + '?download', { headers: { 'Sec-Fetch-Dest': 'empty' } });
  assert.equal(response.headers.get('content-disposition'), 'attachment');
  assert.equal(await response.text(), body);
});

test('saved media accepts byte ranges at either end or in the middle and rejects bad ranges', async t => {
  const { get, board, id } = await setup(t);
  const item = await (await get(board + '/files?name=clip.mp4', { method: 'POST', body: '0123456789' })).json();
  const path = createHttpStore().fileUrl(id, item);
  assert.equal(item.size, 10);
  for (const [range, expected, body] of [
    ['0-1','0-1','01'], ['3-5','3-5','345'], ['7-','7-9','789'], ['-2','8-9','89'], ['9-22','9-9','9']
  ]) {
    const response = await get(path, { headers: { Range: 'bytes=' + range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), 'bytes ' + expected + '/10');
    assert.equal(response.headers.get('content-length'), String(body.length));
    assert.equal(await response.text(), body);
  }
  for (const range of ['10-', '-0', '7-4', '-', 'bad', '0-1,5-6']) {
    const response = await get(path, { headers: { Range: 'bytes=' + range } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
  }
});

test('only PDF drops sandbox, media stays offline and unknown types download', async t => {
  const { get, board, id } = await setup(t);
  for (const [ext,type] of [['pdf','application/pdf'],['mp4','video/mp4'],['m4a','audio/mp4'],['bin','application/octet-stream']]) {
    const item = await (await get(board + '/files?name=file.' + ext, { method:'POST', body:'data' })).json();
    const response = await get(createHttpStore().fileUrl(id,item) + '?online=1', { headers:{'Sec-Fetch-Site':'same-origin'} });
    const policy = response.headers.get('content-security-policy');
    assert.equal(response.headers.get('content-type'),type);
    if (ext === 'bin') assert.equal(response.headers.get('content-disposition'),'attachment');
    else {
      assert.match(policy, /default-src 'none'; frame-ancestors 'self'/);
      assert.doesNotMatch(policy, /allow-scripts|https:/);
      assert.equal(policy.includes('sandbox'), ext !== 'pdf');
    }
    assert.equal(await response.text(),'data');
  }
});

test('ranges count and return the same redacted bytes as the full download', async t => {
  const { get, board, id } = await setup(t);
  const item = await (await get(board + '/files?name=sample.wav', { method:'POST', body:'abfake-test-valuecd' })).json();
  const release = hold('fake-test-value');
  try {
    const response = await get(createHttpStore().fileUrl(id,item), { headers: { Range:'bytes=1-5' } });
    assert.equal(response.headers.get('content-range'),'bytes 1-5/7');
    assert.equal(await response.text(),'b[x]c');
  } finally { release(); }
});

test('standalone code is served as inert text and extensionless PDFs use the saved type', async t => {
  const { get, board, id, post } = await setup(t);
  const items = [];
  for (const name of ['code.js','data.xml','paper']) {
    const query = new URLSearchParams({ name, type: name === 'paper' ? 'application/pdf' : '' });
    items.push(await (await get(board + '/files?' + query,{method:'POST',body:'test'})).json());
  }
  assert.equal((await post(board,'version.add',{items})).status,200);
  for (const item of items) {
    const r = await get(createHttpStore().fileUrl(id,item));
    assert.equal(r.headers.get('content-type'),item.name === 'paper' ? 'application/pdf' : 'text/plain; charset=utf-8');
    assert.equal(await r.text(),'test');
  }
});
