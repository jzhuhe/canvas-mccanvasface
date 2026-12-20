import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLibrary } from '../lib/library.mjs';

const key = 'pretend+/' + randomUUID() + '=';
const claudeKey = 'pretend+/' + randomUUID() + '=';
function encodings(value) {
  const bytes = Buffer.from(value);
  return [value, encodeURIComponent(value), encodeURIComponent(encodeURIComponent(value)),
    bytes.toString('base64'), bytes.toString('base64url'), bytes.toString('hex')];
}
const forms = [...encodings(key), ...encodings(claudeKey)];
const echo = forms.join(' ');
const board = '/api/boards/board';
const ai = '/api/ai';
const keyPath = ai + '/openrouter/key';
const pick = { ai: 'openrouter', model: 'test/model' };

function check(text, where) {
  assert.ok(!forms.some(value => text.includes(value)), 'Fake key leaked in ' + where);
}

async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    check(entry.name, 'file name');
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await inspect(path);
    else check(await readFile(path, 'utf8'), entry.name);
  }
}

async function setup(t) {
  const temp = await mkdtemp(join(tmpdir(), 'studio-paid-'));
  const library = join(temp, 'library');
  const seen = { calls: 0, lists: 0, mode: 'answer' };
  const provider = createServer(async (req, res) => {
    if (req.url === '/models') {
      seen.lists++;
      return res.end(JSON.stringify({ data: [{ id: pick.model, pricing: { prompt: '0.000001', completion: '0.000002' } }] }));
    }
    seen.calls++;
    let body = '';
    for await (const chunk of req) body += chunk;
    check(body, 'outgoing prompt');
    const files = [{ name: 'answer.txt', text: 'Answer ' + echo }];
    const content = JSON.stringify({ results: [{ title: 'Answer ' + echo, files }] });
    if (req.url === '/messages') {
      assert.ok(req.headers['x-api-key'] === claudeKey);
      assert.equal(JSON.parse(body).model, 'claude-sonnet-5-5');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const event of [
        { type: 'message_start', message: { usage: { input_tokens: 50 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: content } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 40 } },
        { type: 'message_stop' },
      ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
      return res.end();
    }
    assert.equal(req.url, '/chat/completions');
    assert.ok(req.headers.authorization === 'Bearer ' + key);
    assert.equal(JSON.parse(body).model, pick.model);
    if (seen.mode === 'error') {
      res.writeHead(401);
      return res.end(JSON.stringify({ error: { message: echo } }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (seen.mode === 'lost') return res.destroy();
    if (seen.mode === 'hold') {
      res.write(': waiting\n\n');
      return provider.emit('holding', res);
    }
    const answer = { choices: [{ delta: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 30, completion_tokens: 40, cost: 0.001 } };
    res.end('data: ' + JSON.stringify(answer) + '\n\ndata: [DONE]\n\n');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const testBaseURL = 'http://127.0.0.1:' + provider.address().port;
  let child, base, log;
  async function start() {
    const source = `import { startServer } from './server.mjs';
      const server = await startServer(${JSON.stringify({ library, port: 0, testBaseURL })});
      console.log('Port', server.address().port);`;
    log = join(temp, randomUUID() + '.log');
    const file = await open(log, 'wx');
    try {
      child = spawn(process.execPath, ['--input-type=module', '-e', source], {
        stdio: ['ignore', file.fd, file.fd], env: { ...process.env, STUDIO_AI_FAKE: '1' },
      });
    } finally { await file.close(); }
    const deadline = Date.now() + 10000;
    while (child.exitCode === null && Date.now() < deadline) {
      const port = (await readFile(log, 'utf8')).match(/^Port (\d+)\r?$/m)?.[1];
      if (port) {
        base = 'http://127.0.0.1:' + port;
        return;
      }
      await delay(25);
    }
    assert.fail('The server did not start. Check ' + log);
  }
  async function crash() {
    if (child && child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    }
    check(await readFile(log, 'utf8'), 'standard output or error');
  }
  t.after(async () => {
    provider.closeAllConnections();
    provider.close();
    await crash();
    await inspect(temp);
  });
  async function api(path, method = 'GET', data, status = 200, headers = { Origin: base }) {
    const streaming = !!data?.[Symbol.asyncIterator];
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: streaming ? data : JSON.stringify(data), duplex: streaming ? 'half' : undefined,
      signal: AbortSignal.timeout(10000) });
    const text = await response.text();
    check(text + JSON.stringify([...response.headers]), method + ' response');
    assert.equal(response.status, status, path + ' ' + text.slice(0, 150));
    if (path.startsWith('/files/') && path.endsWith('.html')) {
      assert.match(response.headers.get('content-security-policy'), /^sandbox allow-scripts;.*connect-src data: blob:;/);
    }
    return path.startsWith('/files/') ? text : JSON.parse(text);
  }
  async function save() {
    await api(keyPath, 'PUT', { key });
    await api(ai + '/claude/key', 'PUT', { key: claudeKey });
  }
  const act = (op, args) => api(board + '/act', 'POST', { op, args });
  async function ask(id) {
    await act('request.add', { id, type: 'branch', from: ['initial'], instructions: 'Rewrite ' + echo });
    return board + '/requests/' + id;
  }
  const run = (path, status) => api(path + '/run', 'POST', pick, status);
  function hold() {
    seen.mode = 'hold';
    return once(provider, 'holding', { signal: AbortSignal.timeout(5000) });
  }
  await start();
  await save();
  await api('/api/boards/new/act', 'POST', { op: 'board.create', args: { id: 'board', title: 'Board' } });
  await act('version.add', { id: 'initial', items: [{ kind: 'text', text: 'Hello ' + echo }] });
  return { api, act, ask, run, hold, crash, start, save, seen, library };
}

test('preview prices the same input without adding a request or sending it', async t => {
  const { api, act, seen } = await setup(t);
  await act('version.add', { id: 'web', items: [{ kind: 'text', name: 'index.html', text: '<p>Hi</p>' }] });
  const draft = { type: 'branch', from: ['web'], instructions: 'Try blue', count: 3 };
  const before = await api(board);
  const { usual, estimate } = await api(board + '/requests/estimate', 'POST', { ...pick, draft });
  assert.ok(usual > 0.06 && Math.abs(estimate - usual - 3 * 6000 * 0.000002) < 1e-9);
  assert.deepEqual(await api(board), before);
  const { made } = await act('request.add', draft);
  const path = board + '/requests/' + made;
  assert.equal((await api(path + '/estimate?' + new URLSearchParams(pick))).estimate, estimate);
  assert.match((await api(path + '/run', 'POST', { ...pick, maximum: usual })).error, /price went up/);
  assert.equal(seen.calls, 0);
});

test('one charge survives two run presses and undo. Only retry sends again', async t => {
  const { api, ask, run, seen, act } = await setup(t);
  const path = await ask('once');
  const info = await api(ai);
  assert.equal(info.limit, 5);
  assert.equal(info.spend, 0);
  const router = info.ais.find(a => a.id === pick.ai);
  assert.equal(router.saved, true);
  assert.equal(router.last4, key.slice(-4));
  assert.ok(router.where && router.models.includes(pick.model));
  assert.equal(seen.lists, 1);
  assert.ok((await api(path + '/estimate?' + new URLSearchParams(pick))).estimate > 0);
  assert.equal(seen.calls, 0);
  const job = await run(path);
  assert.equal(job.state, 'done', job.error);
  await run(path, 409);
  assert.equal((await api(ai)).spend, 0.001);
  const result = await api(board);
  await api(board + '/history');
  const file = result.board.versions.at(-1).items[0].file;
  assert.match(await api('/files/board/' + file), /Answer/);
  assert.equal((await act('undo', { revision: result.revision })).board.versions.length, 1);
  await run(path, 409);
  assert.equal(seen.calls, 1);
  assert.equal((await api(path + '/retry', 'POST', pick)).attempt, 2);
  assert.equal(seen.calls, 2);
  assert.equal(seen.lists, 1);
  const next = await ask('default');
  const claude = await api(next + '/run', 'POST', { ai: 'claude' });
  assert.equal(claude.state, 'done', claude.error);
  assert.equal(claude.cost, 0.0005);
  assert.equal((await api(ai)).spend, 0.0025);
  assert.equal(seen.calls, 3);
  await api(keyPath, 'DELETE');
  assert.equal((await api(ai)).ais.find(a => a.id === pick.ai).saved, false);
});

test('the limit refuses before send. Provider errors and broken streams never retry', async t => {
  const { api, ask, run, seen } = await setup(t);
  await api(ai + '/limit', 'PUT', { limit: 0 });
  assert.match((await run(await ask('blocked'))).error, /left|remaining/i);
  assert.equal(seen.calls, 0);
  await api(ai + '/limit', 'PUT', { limit: 5 });
  seen.mode = 'error';
  assert.equal((await run(await ask('denied'))).state, 'failed');
  const before = (await api(ai)).spend;
  seen.mode = 'lost';
  const path = await ask('lost');
  const lost = await run(path);
  assert.equal(lost.state, 'failed');
  assert.match(lost.error, /It may have been charged\.$/);
  await run(path, 409);
  assert.equal(seen.calls, 2);
  assert.ok((await api(ai)).spend > before);
  assert.equal((await api(ai)).held, 0);
});

test('a second press during streaming is refused and stop closes the provider connection', async t => {
  const { api, ask, run, hold, seen } = await setup(t);
  const path = await ask('stop');
  const sent = hold();
  const pending = run(path);
  const [response] = await sent;
  const closed = once(response, 'close', { signal: AbortSignal.timeout(5000) });
  await run(path, 409);
  assert.equal((await api(path + '/stop', 'POST', {})).state, 'stopped');
  await closed;
  assert.equal((await pending).state, 'stopped');
  assert.equal((await api(ai)).held, 0);
  assert.equal(seen.calls, 1);
});

test('stopping from another process also closes the provider connection', async t => {
  const { ask, run, hold, seen, library } = await setup(t);
  const path = await ask('remote');
  const sent = hold();
  const pending = run(path);
  const [response] = await sent;
  const closed = once(response, 'close', { signal: AbortSignal.timeout(5000) });
  await createLibrary(library).stop('board', 'remote');
  await closed;
  assert.equal((await pending).state, 'stopped');
  assert.equal(seen.calls, 1);
});

test('a hard restart after sending keeps the reservation and blocks a second run', async t => {
  const { api, ask, run, hold, crash, start, save, seen } = await setup(t);
  const path = await ask('interrupted');
  const sent = hold();
  const disconnected = assert.rejects(run(path), /fetch failed|terminated/);
  await sent;
  const reserved = (await api(ai)).spend;
  assert.ok(reserved > 0);
  await crash();
  await disconnected;
  seen.mode = 'answer';
  await start();
  await save();
  await run(path, 409);
  const job = (await api(board)).jobs.interrupted;
  assert.equal(job.state, 'failed');
  assert.match(job.error, /It may have been charged\.$/);
  assert.equal((await api(ai)).spend, reserved);
  assert.equal((await api(ai)).held, 0);
  assert.equal(seen.calls, 1);
});

test('saved pages and other origins cannot read settings or operate either AI', async t => {
  const { api, ask, seen } = await setup(t);
  const path = await ask('private');
  async function* chunks() {
    yield '<script>fetch("/api/ai")</script>' + echo.slice(0, 12);
    await delay(30);
    yield echo.slice(12) + '<p>End</p>';
  }
  const page = await api(board + '/files?name=page.html', 'POST', chunks());
  const saved = await api('/files/board/' + page.file);
  assert.match(saved, /fetch\("\/api\/ai"\)/);
  assert.ok(saved.endsWith('<p>End</p>'));
  for (const headers of [{ Origin: 'null' }, { Origin: 'http://127.0.0.1:1' },
    { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' }]) {
    await api(ai, 'GET', undefined, 403, headers);
    for (const name of ['claude', 'openrouter']) {
      await api(ai + '/' + name + '/key', 'PUT', { key }, 403, headers);
      await api(ai + '/' + name + '/key', 'DELETE', undefined, 403, headers);
    }
    await api(ai + '/limit', 'PUT', { limit: 0 }, 403, headers);
    await api(path + '/estimate', 'GET', undefined, 403, headers);
    for (const action of ['run', 'retry', 'stop']) await api(path + '/' + action, 'POST', pick, 403, headers);
  }
  assert.equal(seen.calls, 0);
  assert.equal(seen.lists, 1);
});

test('complete versions reach the board before the next byte, then a cutoff settles the actual price', async t => {
  const { api, act, run, hold } = await setup(t);
  const draft = { type: 'branch', from: ['initial'], instructions: 'Three alternatives', count: 3 };
  const { estimate } = await api(board + '/requests/estimate', 'POST', { ...pick, draft });
  const { made } = await act('request.add', draft);
  const holding = hold();
  const pending = run(board + '/requests/' + made);
  const [response] = await holding;
  assert.ok(Math.abs((await api(ai)).held - estimate) < 1e-8);
  const text = 'Café "}]}, {\\\r\n🌱';
  const file = { name: 'answer.txt', text };
  for (const [i, title] of ['First', 'Second'].entries()) {
    const piece = (i ? ',' : '{"results":[') + JSON.stringify({ title, files: [file] });
    for (const char of piece) {
      const bytes = Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: char } }] }) + '\r\n\r\n');
      const split = char === 'é' ? bytes.indexOf(char) + 1 : bytes.length - 3;
      response.write(bytes.subarray(0, split));
      if (char === 'é' || char === '}') await delay(3);
      response.write(bytes.subarray(split));
    }
    const deadline = Date.now() + 3000;
    let data;
    do {
      await delay(25);
      data = await api(board);
    } while (data.jobs[made].versionIds.length <= i && Date.now() < deadline);
    assert.equal(data.jobs[made].state, 'working');
    assert.equal(data.board.versions.at(-1).title, title);
    assert.equal(await api('/files/board/' + data.board.versions.at(-1).items[0].file), text);
  }
  response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: ',{"tit' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 20, completion_tokens: 100, cost: 0.0123 } }) + '\n\ndata: [DONE]\n\n');
  const failed = await pending;
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /cut off/);
  assert.doesNotMatch(failed.error, /may have been charged/);
  assert.equal(failed.versionIds.length, 2);
  assert.equal(failed.cost, 0.0123);
  assert.equal((await api(ai)).held, 0);
  assert.equal((await api(ai)).spend, failed.cost);
  assert.equal((await api(board)).board.versions.length, 3);
});
