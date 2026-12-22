import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replay } from '../app/core.js';
import { createLibrary } from '../lib/library.mjs';
import * as fake from '../lib/ai/fake.mjs';
import { runRequest } from '../lib/ai/runner.mjs';

process.env.STUDIO_AI_FAKE = '1';

async function setup(instructions, count = 1, items = [{ kind: 'text', text: 'Hello' }]) {
  const lib = createLibrary(await mkdtemp(join(tmpdir(), 'studio-ai-')));
  await lib.act(null, 'board.create', { id: 'board', title: 'Private board' });
  await lib.act('board', 'version.add', { id: 'first', items });
  await lib.act('board', 'request.add', { id: 'ask', type: 'branch', from: ['first'], instructions, count });
  return lib;
}

const run = (lib, options) => runRequest(lib, 'board', 'ask', options);
const board = async lib => replay((await lib.load('board')).events);

test('a retry confirmed in another window cannot buy a third attempt', async () => {
  const lib = await setup('disconnect once');
  assert.match((await run(lib)).error, /may have been charged/);
  const retry = { retry: true, expectedAttempt: 1 };
  assert.equal((await run(lib, retry)).state, 'done');
  await assert.rejects(run(lib, retry), /has changed/);
  assert.equal((await board(lib)).versions.length, 2);
});

test('combined results with the same generated title stay distinct', async () => {
  const lib = await setup('First');
  await lib.act('board', 'version.add', { id:'second', items:[{kind:'text',text:'Second'}] });
  await lib.act('board', 'request.add', { id:'blend', type:'combine', count:3,
    from:['first','second'], instructions:'Blend' });
  const plug = { ...fake, async run() {
    const result = { title:'Blend', files:[{name:'draft.txt',text:'Test'}] };
    return { results:[result,result,result], usage:{}, cost:0 };
  } };
  const done = await runRequest(lib, 'board', 'blend', { plug });
  assert.equal(done.state, 'done', done.error);
  const names = (await board(lib)).versions.slice(-3).map(v => v.title);
  assert.equal(new Set(names).size, 3);
  assert.ok(names.every(name => !name.includes('(3)')));
});

test('the runner saves each arrival once and finishes after the plug returns', async () => {
  const lib = await setup('Change colour', 3);
  const plug = { ...fake, async run(job, options) {
    return fake.run(job, { ...options, async onPart(part) {
      await options.onPart(part);
      const { jobs, events } = await lib.load('board');
      assert.equal(jobs.ask.state, 'working');
      assert.equal(replay(events).versions.at(-1).title, part.title);
      assert.equal(jobs.ask.versionIds.length, replay(events).versions.length - 1);
    } });
  } };
  const saved = await run(lib, { plug });
  assert.equal(saved.state, 'done', saved.error);
  assert.equal(saved.estimate, 0);
  assert.equal(saved.cost, 0);
  const versions = (await board(lib)).versions.slice(1);
  assert.equal(versions.length, 3);
  assert.deepEqual(saved.versionIds, versions.map(v => v.id));
  for (const v of versions) {
    assert.deepEqual(v.parents, ['first']);
    assert.equal(v.by, fake.name);
    const file = await lib.openFile('board', v.items[0].file);
    assert.match((await file.read()).toString(), /html/i);
  }
});

test('only the chosen parts and their visible notes reach the plug, with an exact record before the call', async () => {
  const lib = await setup('Private request', 1, [{ kind: 'text', text: 'Private version' }]);
  const folder = await mkdtemp(join(tmpdir(), 'studio-private-'));
  const site = join(folder, 'site');
  await mkdir(site);
  const text = '<a href="/home/">Café</a>';
  await writeFile(join(site, 'index.html'), text);
  await writeFile(join(site, 'private.txt'), 'Private disk file');
  const item = await lib.importPath('board', site);
  const act = (op, args) => lib.act('board', op, args);
  await act('version.add', { id: 'a', parents: ['first'], items: [
    { ...item, id: 'one', path: site, from: { versionId: 'first', itemId: 'private' } },
    { id: 'omit', kind: 'text', text: 'Private part' },
  ] });
  await act('version.add', { id: 'b', items: [{ kind: 'text', id: 'two', text: 'Open early', part: 'Hours' }] });
  await act('note.add', { id: 'a', itemId: 'omit', text: 'Private comment' });
  await act('note.add', { id: 'a', noteId: 'hidden', text: 'Private hidden note' });
  await act('note.hide', { id: 'a', noteId: 'hidden' });
  await act('note.add', { id: 'a', itemId: 'one', text: 'Keep the title' });
  await act('note.add', { id: 'b', text: 'Show the hours' });
  await act('request.add', { id: 'blend', type: 'combine', from: ['a', 'b'], instructions: 'Blend', keep: [
    { part: 'Home', picks: [{ versionId: 'a', itemId: 'one', path: folder }] },
    { part: 'Hours', picks: [{ versionId: 'b', itemId: 'two' }] },
  ] });
  const seen = [];
  const plug = { ...fake,
    estimate(job) { seen.push(structuredClone(job)); return fake.estimate(job); },
    async run(job, options) {
      seen.push(structuredClone(job));
      seen.push((await lib.load('board')).jobs.blend.sent);
      return fake.run(job, options);
    },
  };
  const done = await runRequest(lib, 'board', 'blend', { plug });
  assert.equal(done.state, 'done', done.error);
  const [estimate, input, sent] = seen;
  assert.deepEqual(estimate, input);
  assert.deepEqual(sent, done.sent);
  assert.deepEqual(sent.versionIds, ['a', 'b']);
  assert.equal(sent.instructions, 'Blend');
  assert.deepEqual(sent.notes, [
    { versionId: 'a', itemId: 'one', text: 'Keep the title' },
    { versionId: 'b', itemId: null, text: 'Show the hours' },
  ]);
  assert.deepEqual(input.files.map(f => [f.name, f.text]), [['index.html', text], ['text.txt', 'Open early']]);
  assert.deepEqual(sent, { ...input, files: input.files.map(({ text, ...file }) => ({
    ...file, size: Buffer.byteLength(text), hash: createHash('sha256').update(text).digest('hex'),
  })) });
  assert.doesNotMatch(JSON.stringify(seen), /private|first|[A-Z]:[\\/]|\/Users\/|\/tmp\//i);
  assert.ok(!JSON.stringify(seen).includes(item.file));
});

for (const [words, message] of [
  ['fail', /failed/i], ['lost connection', /It may have been charged/], ['bad file name', /name/],
  ['too big', /2 MB/], ['unsupported', /SVG/],
]) test(words + ' ends this attempt without retrying', async () => {
  const lib = await setup(words);
  const job = await run(lib);
  assert.equal(job.state, 'failed');
  assert.match(job.error, message);
  assert.deepEqual(job.versionIds, []);
  assert.equal((await board(lib)).versions.length, 1);
  await assert.rejects(run(lib), /retry/);
  assert.equal((await lib.load('board')).jobs.ask.attempt, 1);
});

test('stopping during a slow call preserves its first version', async () => {
  const lib = await setup('slow', 3);
  const controller = new AbortController();
  const plug = { ...fake, run(job, options) {
    return fake.run(job, { ...options, async onPart(part) {
      await options.onPart(part);
      controller.abort();
    } });
  } };
  const stopped = await run(lib, { signal: controller.signal, plug });
  assert.equal(stopped.state, 'stopped');
  assert.deepEqual(stopped.versionIds, [(await board(lib)).versions[1].id]);
  await assert.rejects(run(lib), /retry/);
});

test('two runners racing for one request call the AI once', async () => {
  const lib = await setup('slow');
  let calls = 0;
  const plug = { ...fake, run(...args) { calls++; return fake.run(...args); } };
  const both = await Promise.allSettled([lib, createLibrary(lib.libraryPath)].map(l => run(l, { plug })));
  assert.equal(calls, 1);
  assert.equal(both.find(r => r.status === 'fulfilled').value.state, 'done');
  assert.match(both.find(r => r.status === 'rejected').reason.message, /working|retry/);
  assert.equal((await board(lib)).versions.length, 2);
});

test('a plug may return all four allowed types together without streaming', async () => {
  const lib = await setup('instant');
  const files = ['page.htm', 'picture.svg', 'words.md', 'more.txt'].map(name => ({ name, text: 'hello' }));
  const plug = { ...fake, async run() { return { results: [{ title: 'All four', files }], usage: {}, cost: 0 }; } };
  const saved = await run(lib, { plug });
  assert.equal(saved.state, 'done', saved.error);
  assert.deepEqual((await board(lib)).versions.at(-1).items.map(i => i.kind), ['page', 'image', 'text', 'text']);
});

test('unsupported input and oversized UTF-8 text never reach the plug', async () => {
  for (const item of [{ kind: 'link', url: 'https://example.org' }, { kind: 'text', text: '€'.repeat(700000) }]) {
    const lib = await setup('instant', 1, [item]);
    const result = await run(lib);
    assert.equal(result.state, 'failed');
    assert.equal(result.sent, undefined);
  }
});

test('user words pass through, but the app adds no disk paths or skipped parts to the input', async () => {
  const text = 'See C:\\Users\\someone\\plan.txt and /home/';
  const lib = await setup('Link to /home/', 1, [
    { id: 'page', kind: 'text', part: '/home/', text, path: '/tmp/private' },
    { id: 'photo', kind: 'image', name: 'portrait.jpg', part: 'Portrait' },
  ]);
  await lib.act('board', 'note.add', { id: 'first', itemId: 'photo', text: 'Private note' });
  await lib.act('board', 'note.add', { id: 'first', itemId: 'page', text });
  let input;
  const plug = { ...fake, run(job, options) { input = job; return fake.run(job, options); } };
  const job = await run(lib, { plug });
  assert.equal(job.state, 'done', job.error);
  assert.equal(input.instructions, 'Link to /home/');
  assert.deepEqual(input.files, [{ versionId: 'first', itemId: 'page', part: '/home/', name: 'text.txt', text }]);
  assert.deepEqual(input.notes, [{ versionId: 'first', itemId: 'page', text }]);
  assert.equal(input.leftOut, undefined);
  assert.deepEqual(job.sent.leftOut, [{ part: 'Portrait', why: 'Choose a web page, SVG, Markdown, CSV, code or plain text file.' }]);
  assert.ok(!JSON.stringify(job.sent).includes('/tmp/private'));
});

test('a blend keeps the saved HTML beside a photo and records the omission locally', async () => {
  const lib = await setup('Start');
  const folder = await mkdtemp(join(tmpdir(), 'studio-mixed-'));
  const html = '<a href="/home/">Home</a>';
  await writeFile(join(folder, 'home.html'), html);
  await writeFile(join(folder, 'photo.jpg'), Buffer.from([255, 216, 255, 217]));
  const page = await lib.importPath('board', join(folder, 'home.html'));
  const photo = await lib.importPath('board', join(folder, 'photo.jpg'));
  await lib.act('board', 'version.add', { id: 'mixed', items: [photo, page] });
  const keep = [photo, page].map(item => ({ part: item.part, picks: [{ versionId: 'mixed', itemId: item.id }] }));
  await lib.act('board', 'request.add', { id: 'blend', type: 'combine', from: ['first', 'mixed'], keep });
  let input;
  const plug = { ...fake, estimate(job) { input = job; return fake.estimate(job); } };
  const result = await runRequest(lib, 'board', 'blend', { plug });
  assert.equal(result.state, 'done', result.error);
  assert.deepEqual(input.files.map(f => [f.name, f.text]), [['home.html', html]]);
  assert.deepEqual((await lib.load('board')).jobs.blend.sent.leftOut,
    [{ part: photo.part, why: 'Choose a web page, SVG, Markdown, CSV, code or plain text file.' }]);
});

test('a saved stop blocks later arrivals until an explicit new attempt', async () => {
  const lib = await setup('instant', 2);
  const plug = { ...fake, run(job, options) {
    return fake.run(job, { ...options, async onPart(part) {
      await options.onPart(part);
      await lib.stop('board', 'ask');
    } });
  } };
  const stopped = await run(lib, { plug });
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.versionIds.length, 1);
  assert.equal((await board(lib)).versions.length, 2);
  await lib.retry('board', 'ask');
  const next = await run(lib);
  assert.equal(next.attempt, 2);
  assert.equal(next.state, 'done', next.error);
  assert.equal(next.versionIds.length, 2);
  assert.equal((await board(lib)).versions.length, 4);
});

test('the sample requires explicit opt-in and its stop instruction ends the job', async () => {
  const lib = await setup('stop');
  process.env.STUDIO_AI_FAKE = '0';
  try {
    await assert.rejects(run(lib), /STUDIO_AI_FAKE=1/);
    assert.equal((await lib.load('board')).jobs.ask.state, 'waiting');
  } finally {
    process.env.STUDIO_AI_FAKE = '1';
  }
  const stopped = await run(lib);
  assert.equal(stopped.state, 'stopped');
  assert.deepEqual(stopped.versionIds, []);
});

test('CSV and code go as text, media stays out, and all five new result types save as files', async () => {
  const lib = await setup('Start');
  const folder = await mkdtemp(join(tmpdir(), 'studio-material-'));
  const items = [];
  for (const ext of ['csv','tsx','yaml','pdf','wav','mp4','jpg','sql']) {
    const path = join(folder, ext + '.' + ext);
    await writeFile(path, ext === 'sql' ? 'x'.repeat(2 * 1024 ** 2 + 1) : ext);
    items.push(await lib.importPath('board',path));
  }
  await lib.act('board','version.add',{id:'source',items});
  await lib.act('board','request.add',{id:'media',type:'branch',from:['source']});
  const files = ['csv','js','css','json','py'].map(ext => ({ name:'output.'+ext, text:'1' }));
  let sent;
  const plug = { ...fake, async run(job) {
    sent = job;
    return { results:[{title:'Output',files}], usage:{}, cost:0 };
  }};
  const result = await runRequest(lib,'board','media',{plug});
  assert.equal(result.state,'done',result.error);
  assert.deepEqual(sent.files.map(f=>f.text),['csv','tsx','yaml']);
  assert.deepEqual(result.sent.leftOut.map(f=>f.part),['pdf','wav','mp4','jpg','sql']);
  assert.deepEqual((await board(lib)).versions.at(-1).items.map(i=>[i.name,i.kind]),files.map(f=>[f.name,'file']));
});
