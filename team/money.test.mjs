import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { startTeam } from './server.mjs';
import { ledger } from './ledger.mjs';

// The pretend AI company keeps its own bill. The ledger agreeing with itself proves nothing.
test('the demo never counts less than the AI company bills', { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-money-')), data = join(root, 'data');
  const before = process.env.STUDIO_DEMO_KEY_FILE, file = process.env.STUDIO_DEMO_KEY_FILE = join(root, 'mock-key');
  await writeFile(file, ['sk', 'or', crypto.randomUUID()].join('-'), { flag: 'wx' });
  t.after(() => { if (before === undefined) delete process.env.STUDIO_DEMO_KEY_FILE; else process.env.STUDIO_DEMO_KEY_FILE = before; });
  const price = 0.00001, real = 0.1;
  let billed = 0, calls = 0, behave;
  const usage = cost => ({ prompt_tokens: 10, completion_tokens: 10, ...(cost !== undefined && { cost }) });
  const results = JSON.stringify({ results: [{ title: 'One', files: [{ name: 'a.txt', text: 'x'.repeat(3000) }] }] });
  const mock = createServer(async (req, res) => {
    if (req.url === '/models') return res.end(JSON.stringify({ data: [
      { id: 'm', max_completion_tokens: 16000, pricing: { prompt: String(price), completion: String(price) } },
      { id: 'm:online', max_completion_tokens: 16000, pricing: { prompt: String(price), completion: String(price) } }] }));
    for await (const chunk of req) void chunk;
    calls++;
    const send = value => res.write('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n');
    const reply = { head: () => res.writeHead(200, { 'content-type': 'text/event-stream' }), send, res, bill: n => { billed += n; },
      text: (finish = 'stop', more = {}) => send({ choices: [{ delta: { content: results }, finish_reason: finish }], ...more }),
      end: () => { send('[DONE]'); res.end(); } };
    await behave(reply);
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => { mock.closeAllConnections(); mock.close(); });
  const server = await startTeam({ data, demo: { models: ['m', 'm:online'], timeout: 1500, proxyHeader: 'x-visitor', baseURL: 'http://127.0.0.1:' + mock.address().port } });
  t.after(() => server.close());
  const db = new DatabaseSync(join(data, 'team.sqlite'));
  t.after(() => db.close());
  const admin = ledger(db), url = server.baseURL;
  admin.setLimit(200);
  let n = 0;
  async function person() {
    const p = { ip: '10.1.0.' + ++n, email: 'money' + n + '@example.org' };
    p.call = async (path, body, expected = 200) => {
      const r = await fetch(url + '/api/' + path, { method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
        headers: { origin: url, cookie: p.cookie || '', 'x-visitor': p.ip, 'content-type': 'application/json' } });
      const answer = await r.json();
      if (expected) assert.equal(r.status, expected, path + ' ' + JSON.stringify(answer).slice(0, 160));
      if (path.endsWith('sign-in/email-otp')) p.cookie = r.headers.get('set-cookie').split(';')[0];
      return answer;
    };
    await p.call('auth/email-otp/send-verification-otp', { email: p.email, name: 'M', terms: true });
    const out = join(data, 'outbox');
    for (const f of await readdir(out)) {
      const mail = JSON.parse(await readFile(join(out, f)));
      if (mail.email === p.email) await p.call('auth/sign-in/email-otp', mail);
    }
    const info = await p.call('ai');
    assert.equal(info.left, 1);
    p.board = 'boards/' + (await p.call('boards/new/act', { op: 'board.create', args: { title: 'B' } })).id;
    p.version = (await p.call(p.board + '/act', { op: 'version.add', args: { items: [{ kind: 'text', text: 'Hi', part: 'A' }] } })).made;
    return p;
  }
  async function ask(how, { stop } = {}) {
    const p = await person();
    admin.switch(true);
    behave = how;
    const from = { ...admin.status() }, owed = billed, sent = calls;
    const id = (await p.call(p.board + '/act', { op: 'request.add', args: { type: 'branch', from: [p.version], count: 1, instructions: 'Go' } })).made;
    const run = p.call(p.board + '/requests/' + id + '/run', { model: 'm' }, 0);
    if (stop) {
      while (calls === sent) await delay(5);
      await delay(150);
      await p.call(p.board + '/requests/' + id + '/stop', {}, 0);
    }
    await run;
    const now = admin.status();
    return { bill: billed - owed, counted: now.spend - from.spend, held: now.held - from.held, on: now.enabled, sent: calls - sent };
  }

  await t.test('a complete, sensible bill is recorded and the rest given back', async () => {
    const r = await ask(a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage(real) }); a.end(); });
    assert.ok(Math.abs(r.counted - real) < 1e-9 && r.held === 0 && r.on && r.sent === 1, JSON.stringify(r));
  });

  // [what the AI company does, whether the demo must switch itself off, whether the person presses Stop]
  const cases = {
    'a small cost first, then Stop': [a => { a.head(); a.bill(real); a.send({ choices: [{ delta: {} }], usage: usage(0.0001) }); }, false, true],
    'a small cost first, then a cut': [a => { a.head(); a.bill(real); a.send({ choices: [{ delta: {} }], usage: usage(0.0001) }); a.res.end(); }],
    'a small cost first, then silence': [a => { a.head(); a.bill(real); a.send({ choices: [{ delta: {} }], usage: usage(0.0001) }); }],
    'a small cost first, then an error': [a => { a.head(); a.bill(real); a.send({ choices: [{ delta: {} }], usage: usage(0.0001) }); a.send({ error: { code: 500 } }); a.res.end(); }],
    'an error page that says it cost nothing': [a => { a.bill(real); a.res.writeHead(503).end(JSON.stringify({ usage: { cost: 0 } })); }],
    'a finished answer that says it cost nothing': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage(0) }); a.end(); }],
    'a finished answer without a cost': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage() }); a.end(); }],
    'a cost too small for the text': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage(0.000001) }); a.end(); }],
    'two costs, the smaller one last': [a => { a.head(); a.bill(real); a.text('stop', { usage: usage(real) }); a.send({ choices: [], usage: usage(0.003) }); a.end(); }],
    'the operator’s own provider key': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: { ...usage(0), is_byok: true, cost_details: { upstream_inference_cost: real } } }); a.end(); }],
    'more than was set aside': [a => { a.head(); a.bill(7); a.text(); a.send({ choices: [], usage: usage(7) }); a.end(); }, true],
    'more than was set aside, then a cut': [a => { a.head(); a.bill(7); a.send({ choices: [{ delta: {} }], usage: usage(7) }); a.res.end(); }, true],
    'more than was set aside, in an error page': [a => { a.bill(7); a.res.writeHead(500).end(JSON.stringify({ usage: { cost: 7 } })); }, true],
    'more than was set aside, then a garbled cost': [a => { a.head(); a.bill(7); a.text('stop', { usage: usage(7) }); a.send({ choices: [], usage: usage('oops') }); a.end(); }, true],
    'a cost as text': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage('2.41') }); a.end(); }, true],
    'a negative cost': [a => { a.head(); a.bill(real); a.text(); a.send({ choices: [], usage: usage(-5) }); a.end(); }, true],
  };
  for (const [name, [how, off = false, stop]] of Object.entries(cases)) await t.test(name, async () => {
    const r = await ask(how, { stop });
    assert.equal(r.sent, 1);
    assert.ok(r.counted >= r.bill - 1e-9, 'billed ' + r.bill + ', counted ' + r.counted);
    assert.equal(r.on, !off);
  });

  await t.test('twenty million dollars', async () => {
    const r = await ask(a => { a.head(); a.text(); a.send({ choices: [], usage: usage(2e7) }); a.end(); });
    assert.ok(r.counted >= 8e6 && !r.on);
    db.exec('UPDATE ledger SET cost=0 WHERE cost>1e15');
  });

  await t.test('a cost that arrives while the database is busy is still recorded', async () => {
    const r = await ask(async a => {
      a.head(); a.bill(7); a.text();
      const kept = () => db.prepare('SELECT sum(versions) n FROM usage').get().n;
      for (const had = kept(), end = Date.now() + 8000; kept() === had && Date.now() < end;) await delay(10);
      await delay(60); // the answer is saved: only the bill meets a busy database
      db.exec('BEGIN IMMEDIATE');
      setTimeout(() => db.exec('ROLLBACK'), 900);
      a.send({ choices: [], usage: usage(7) }); a.end();
    });
    assert.ok(r.counted >= 7 - 1e-9 && !r.on, JSON.stringify(r));
  });

  await t.test('a bill is still read when the answer cannot be saved', async () => {
    const page = JSON.stringify({ results: [{ title: 'One', files: [{ name: 'folder/a.txt', text: 'x'.repeat(3000) }] }] });
    for (const [cost, on] of [[real, true], [7, false]]) {
      const r = await ask(a => { a.head(); a.bill(cost); a.send({ choices: [{ delta: { content: page }, finish_reason: 'stop' }] }); a.send({ choices: [], usage: usage(cost) }); a.end(); });
      assert.ok(r.counted >= cost - 1e-9 && r.on === on, JSON.stringify(r));
    }
  });

  await t.test('a model that searches the web by itself is not offered a price', async () => {
    const p = await person(), sent = calls;
    admin.switch(true);
    const id = (await p.call(p.board + '/act', { op: 'request.add', args: { type: 'branch', from: [p.version], count: 1, instructions: 'Go' } })).made;
    await p.call(p.board + '/requests/' + id + '/run', { model: 'm:online' }, 0);
    assert.equal(calls, sent);
  });

  assert.ok(admin.status().spend >= billed - 1e-6, 'billed ' + billed + ', counted ' + admin.status().spend);
});
