import test from 'node:test';
import assert from 'node:assert/strict';
import { codeDiff, versionFiles } from '../app/media-view.js';
import { appendFiles, cover, media, csvReader, pdfCover, readCSV, resultName, tileItems } from '../app/media.js';
import { createMemoryStore } from '../app/store-memory.js';
import * as old from './old/core-format-1.js';

test('file previews use names and MIME types, with a download for unknown and office files', () => {
  for (const [view, extensions] of Object.entries({
    code: 'js ts jsx tsx css json py sh sql yaml xml', video: 'mp4 webm mov',
    audio: 'mp3 wav m4a', pdf: 'pdf', csv: 'csv', file: 'bin dat constructor'
  })) for (const ext of extensions.split(' ')) {
    assert.equal(media({ name: 'FILE.' + ext.toUpperCase(), type: 'application/octet-stream' }).view, view);
  }
  assert.equal(media({ type: 'text/csv; charset=utf-8' }).view, 'csv');
  assert.equal(media({ name: 'take.webm', type: 'audio/webm' }).view, 'audio');
  assert.equal(media({ name: 'slides.pptx' }).label, 'PowerPoint file');
  assert.equal(media({ name: 'draft.docx' }).label, 'Word file');
  assert.equal(resultName('code.ts'), false);
  assert.equal(resultName('code.js'), true);
});

test('CSV preserves embedded newlines, commas, quotes, empty values and exact record counts', () => {
  assert.deepEqual(readCSV('a,b,c\r\n"x,y","he said ""yes""","a\r\nb"\n,,\r'), {
    rows: [['a','b','c'],['x,y','he said "yes"','a\r\nb'],['','','']], count: 3
  });
  assert.deepEqual(readCSV(''), { rows: [], count: 0 });
  assert.deepEqual(readCSV('x,'), { rows: [['x','']], count: 1 });
  const many = readCSV('"a\nb",c\n'.repeat(250));
  assert.equal(many.rows.length, 200);
  assert.equal(many.count, 250);
});

test('format 1 files need no new fields to preview, and the old reader still sees files', () => {
  const items = [{ file: 'f/a.mp4' }, { name: 'b.mp3' }, { type: 'application/pdf' }]
    .map((entry,i) => ({ ...entry, id: 'i'+i, kind: 'file' }));
  let events = old.append([], old.makeEvent('board.create', { id: 'b', title: 'Old' }));
  events = old.append(events, old.makeEvent('version.add', { items }));
  const board = createMemoryStore({ events }).load('b').board;
  assert.deepEqual(board.versions[0].items.map(i => media(i).view), ['video','audio','pdf']);
  assert.deepEqual(board.versions[0].items, old.replay(events).versions[0].items);
});

test('demo files stay in memory and provide the same previews and bytes', async () => {
  const store = createMemoryStore({});
  const { id } = store.act(null, 'board.create', { title: 'Demo' });
  const files = ['a.mp4','b.wav','c.pdf','d.csv','e.ts','f.docx'].map(name => new File(['abc'], name));
  const items = await store.addFiles(id, files);
  assert.deepEqual(items.map(i => media(i).view), ['video','audio','pdf','csv','code','file']);
  for (const item of items) {
    assert.equal(item.kind, 'file');
    assert.equal(item.size, 3);
    const response = await fetch(store.fileUrl(id,item));
    assert.equal(await response.text(), 'abc');
    if (item.name === 'c.pdf') assert.equal(response.headers.get('content-type'), 'application/pdf');
  }
  store.reset();
});

test('CSV counts across stream boundaries inside escaped quotes and line endings', () => {
  const parser = csvReader();
  for (const ch of '"a""b","c\r\nd"\r\n1,2') parser.write(ch);
  assert.deepEqual(parser.end(), { rows: [['a"b','c\r\nd'],['1','2']], count: 2 });
});

test('code comparison keeps punctuation and unchanged lines around an edit in long sources', () => {
  const tail = '\n// **keep** this'.repeat(1999);
  const words = codeDiff('const n = 1;' + tail, 'const n = 2;' + tail);
  assert.deepEqual(words.filter(w=>w.type!=='same'), [
    { type:'removed', text:'1;' }, { type:'added', text:'2;' }
  ]);
  for (const [a,b] of [['a\nb','a\nb\n'], ['a','a\nb'], ['a\nc','a\nb\nc'], ['','x']]) {
    const changes = codeDiff(a,b);
    assert.equal(changes.filter(w=>w.type!=='added').map(w=>w.text).join(''), a);
    assert.equal(changes.filter(w=>w.type!=='removed').map(w=>w.text).join(''), b);
  }
});

test('same-name pages keep their own tiles, pictures cover only their matching PDFs', async () => {
  const store = createMemoryStore({});
  const { id } = store.act(null, 'board.create', {title:'Mixed files'});
  const names = ['drop.html','drop.png','slides.png','slides.pdf','menu.pdf','menu.png'];
  for (const order of [names, names.slice().reverse()]) {
    const items = [];
    appendFiles(items, await store.addFiles(id, order.map(name=>new File(['test'],name))));
    assert.equal(items.length, 6);
    const tiles = tileItems(items);
    assert.deepEqual(tiles.map(i=>i.part).sort(), ['drop.html','drop.png','menu','slides']);
    for (const item of tiles) {
      const picture = pdfCover(item,items);
      if (item.kind==='file') assert.equal(picture.name, item.part+'.png');
      else assert.equal(picture, undefined);
    }
  }
  store.reset();
});

test('the matching still takes priority over another picture in the same version', () => {
  const clip = { kind:'file', part:'Intro' };
  const other = { kind:'image', part:'Credits' };
  const poster = { kind:'image', part:'Intro' };
  assert.equal(cover({items:[clip, other, poster]}),poster);
  assert.equal(cover({items:[clip]}),clip);
});

test('a demo board answers with more of the same kind, and says so when it has none', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const item = (id, part) => ({ id, part, kind: 'file', file: id + '/x', name: 'x' });
  const add = (id, part) => ({ id: 'e-' + id, at: '2026-12-20T00:00:00.000Z', by: 'You', op: 'version.add',
    args: { id, parents: [], round: 1, title: id, summary: '', items: [item('i-' + id, part)] } });
  const events = [{ id: 'e-b', at: '2026-12-20T00:00:00.000Z', by: 'You', op: 'board.create', args: { id: 'b', title: 'B' } }, add('site', 'Website'), add('clip', 'Video')];
  const answer = title => ({ title, summary: '', items: [item('i-' + title, 'Website')] });
  const store = createMemoryStore({ more: [events], files: {}, branch: [answer('coffee')], blend: answer('coffee'),
    results: { b: { parts: { Website: { branch: [answer('next')], blend: answer('mix') } } } } });
  const ask = from => store.act('b', 'request.add', { id: 'r-' + from.join(), type: from.length > 1 ? 'combine' : 'branch', from, instructions: 'Go', count: 1 });
  for (const from of [['site'], ['clip', 'site'], ['clip']]) ask(from);
  t.mock.timers.tick(5000);
  const { board, jobs } = store.load('b');
  assert.deepEqual(board.versions.slice(2).map(v => v.title).sort(), ['mix', 'next']);
  assert.equal(jobs['r-clip'].state, 'failed');
  assert.match(jobs['r-clip'].error, /no sample answer/);
});

test('export keeps original HTML and packs distinct parts without overwriting duplicate names', async () => {
  const store = createMemoryStore({});
  const { id } = store.act(null, 'board.create', { title: 'Export' });
  const html = '<h1>Original</h1>';
  const items = await store.addFiles(id, [new File([html], 'index.html')]);
  const make = () => versionFiles({ label: '1A', items }, i => store.fileUrl(id, i), store.original);
  const page = await make();
  assert.equal(page.download, 'index.html');
  assert.equal(await page.blob.text(), html);
  items.push({ kind: 'text', part: 'Café', text: 'First' }, { kind: 'text', part: 'Café', text: 'Second' });
  const zip = await make();
  assert.equal(zip.download, '1A.zip');
  const bytes = Buffer.from(await zip.blob.arrayBuffer());
  assert.equal(bytes.readUInt32LE(), 0x04034b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 3);
  assert.ok(bytes.includes('index.html' + html));
  assert.ok(bytes.includes('Café.txtFirst'));
  assert.ok(bytes.includes('2-Café.txtSecond'));
  store.reset();
});
