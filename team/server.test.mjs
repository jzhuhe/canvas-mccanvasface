import test from 'node:test';
import { createCipheriv } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTeam, teamRoutes, demoRoutes } from './server.mjs';
import { pageRoutes, demoPageRoutes } from './pages.mjs';
import { ticketSource } from '../app/tickets.js';
import { may } from './boards.mjs';

const send = 'api/auth/email-otp/send-verification-otp', login = 'api/auth/sign-in/email-otp';
const email = name => name + '@example.com';
const owner = { email: email('owner'), name: 'Owner' };
const hidden = /PrivateDraft|SecretNote|GoneNote|SecretJob|private\.html|OnlyHidden|sk-(?:ant|or)-sample/i;

async function setup(t, ttl) {
  const data = await mkdtemp(join(tmpdir(), 'canvas-team-'));
  let server = await startTeam({ data, owner, ttl });
  t.after(() => server.close());
  const cookies = {};
  async function call(user, method, path, body, expected = 200) {
    const headers = { origin: server.baseURL, cookie: cookies[user] || '', 'content-type': 'application/json' };
    const r = await fetch(server.baseURL + '/' + path, { method, headers,
      body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    if (r.headers.get('content-type')?.startsWith('text/event-stream')) {
      assert.equal(r.status, expected);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      assert.match((await reader.read()).value, /connected/);
      return reader;
    }
    const text = await r.text();
    if (user === 'view' || user === 'stranger') assert.doesNotMatch(text, hidden);
    assert.equal(r.status, expected, user + ' ' + method + ' ' + path + ' ' + text.slice(0, 220));
    if (path === login && r.ok) {
      const cookie = r.headers.get('set-cookie');
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /Path=\/api(?:;|$)/i);
      assert.match(cookie, /SameSite=Strict/i);
      cookies[user] = cookie.split(';')[0];
    }
    return r.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : text;
  }
  const outbox = join(data, 'outbox');
  async function signIn(name) {
    const before = await readdir(outbox);
    const answer = await call(name, 'POST', send, { email: email(name) });
    const added = (await readdir(outbox)).filter(f => !before.includes(f));
    if (name === 'stranger') assert.equal(added.length, 0);
    else {
      assert.equal(added.length, 1);
      const code = JSON.parse(await readFile(join(outbox, added[0])));
      assert.equal(code.email, email(name));
      await call(name, 'POST', login, code);
    }
    return answer;
  }
  assert.deepEqual(await signIn('owner'), await signIn('stranger'));
  for (const role of ['edit','view','comment']) {
    await call('owner', 'POST', 'api/people', { email: email(role), name: role, role });
    await signIn(role);
  }
  const { id } = await call('owner', 'POST', 'api/boards/new/act', { op: 'board.create', args: { title: 'Board' } });
  const board = 'api/boards/' + id;
  await call('view','GET',board,undefined,404);
  await call('owner','PUT',board + '/access',{ private:false });
  const act = (user, op, args, status, revision) => call(user, 'POST', board + '/act', { op, args, revision }, status);
  const add = (user, title, parents = [], items = [{ kind: 'text', text: title }]) =>
    act(user, 'version.add', { title, parents, items, by: 'OnlyHidden', at: '1990' });
  const read = (user = 'owner') => call(user, 'GET', board);
  const access = (user, role) => call('owner', 'PUT', board + '/access', { email: email(user), role });
  const upload = (name, text) => call('owner', 'POST', board + '/files?name=' + name, text);
  const stream = user => call(user, 'GET', board + '/stream');
  const restart = async () => { await server.close(); server = await startTeam({ data }); };
  return { call, act, add, read, board, id, data, access, upload, stream, signIn, restart, server };
}

test('invites, raw replies, names, personal ticks, notes and board access', async t => {
  const { call, act, add, read, board, access, upload } = await setup(t);
  const item = await upload('private.html', 'PrivateDraft');
  const first = await add('owner', 'PrivateDraft', [], [item]);
  const v = first.board.versions[0];
  assert.equal(v.by, 'Owner');
  assert.notEqual(v.createdAt, '1990');
  const { made: id } = await add('edit', 'Public', [first.made]);
  await act('owner', 'request.add', { type: 'branch', from: [id], instructions: 'SecretJob' });
  await act('owner', 'version.status', { id: v.id, status: 'dropped' });
  await act('owner', 'note.add', { id, text: 'SecretNote' });
  const { made: noteId } = await act('comment', 'note.add', { id, text: 'GoneNote', by: 'Owner' });
  await act('owner', 'note.hide', { id, noteId }, 403);
  await act('comment', 'note.hide', { id, noteId });
  await act('view', 'review.set', { id, on: true });
  const result = await read('view');
  const raw = JSON.stringify(result);
  assert.ok(!raw.includes(v.id) && !raw.includes(item.file));
  assert.doesNotMatch(raw, /"jobs"|"requests"|"history"|"added"/);
  assert.equal(result.board.versions.length, 1);
  const visible = result.board.versions[0];
  assert.equal(visible.label, '1A');
  assert.equal(visible.origin, "From a version that isn't shared");
  assert.equal(visible.reviewed.length, 1);
  assert.equal((await read()).board.versions[1].reviewed.length, 0);
  assert.equal((await call('view','GET','api/boards'))[0].versions, 1);
  await call('view','POST',board + '/ticket', { file: item.file }, 404);
  await act('view','review.set',{ id: v.id, on: true },404);
  await act('comment','note.add',{ id: v.id, text: 'x' },404);
  await act('view','note.add',{ id, text: 'x' },403);
  await call('owner','PUT',board + '/access',{ notes: true });
  assert.equal((await read('comment')).board.versions[0].notes.length, 1);
  await access('view','none');
  assert.deepEqual(await call('view','GET',board,undefined,404), await call('view','GET','api/boards/absent',undefined,404));
  assert.deepEqual(await call('view','GET','api/boards'), []);
});

test('personal undo preserves later work, disputes, restore proof and restart', async t => {
  const { call, act, add, read, board, restart, signIn } = await setup(t);
  const { made: id } = await add('owner', 'First');
  const second = await add('edit', 'Second');
  await act('owner','undo',{},200,second.revision);
  assert.deepEqual((await read()).board.versions.map(v => v.title), ['Second']);
  const child = await add('owner','Child',[second.made]);
  assert.match((await act('edit','undo',{},409,child.revision)).error,/Owner.*Drop/);
  const newTitle = await act('edit','version.edit',{ id: child.made, title: 'Next', was: 'Child' });
  assert.match((await act('owner','version.edit',{ id: child.made, title: 'Lost', was: 'Child' },409)).error,/edit.*Next/);
  assert.equal((await read()).revision, newTitle.revision);
  await act('edit','main.set',{ id: child.made, was: null });
  assert.match((await act('owner','main.set',{ id: second.made, was: null },409)).error,/edit.*2A/);
  const history = await call('owner','GET',board + '/history');
  const to = history[1].id;
  const proof = await call('owner','POST',board + '/preview',{ to });
  assert.ok(proof.names.includes('edit'));
  await act('edit','restore',{ to },403,proof.revision);
  await act('owner','restore',{ to },409,proof.revision);
  await act('owner','restore',{ to, confirm: proof.confirm },200,proof.revision);
  await restart();
  await signIn('owner');
  assert.deepEqual((await read()).board.versions.map(v => v.id), [id]);
});

test('tickets, selection, expiry, sign-out, role changes, removal and live delivery', async t => {
  const { call, act, add, board, access, upload, stream, server } = await setup(t, 1500);
  const page = await upload('index.html','<h1>Hi</h1>'), css = await upload('a.css','body{}');
  await upload('private.html','PrivateDraft');
  assert.equal((await call('owner','GET',board + '/manifest')).length,3);
  const { made: id } = await add('owner','Page',[],[{ ...page, include: [css.file] }]);
  const copy = await add('edit','Copy',[id],[{ ...page, from:{ versionId:id, itemId:page.id } }]);
  const copied = await call('view','POST',board + '/ticket',{ file:page.file, versionId:copy.made });
  assert.equal((await fetch(new URL('a.css', copied.url))).status,200);
  assert.equal((await fetch(new URL('private.html', copied.url))).status,404);
  await act('edit','version.status',{ id:copy.made, status:'dropped' });
  assert.equal((await fetch(copied.url)).status,404);
  const ticket = async user => (await call(user,'POST',board + '/ticket',{ file: page.file })).url;
  const url = await ticket('view');
  assert.equal(new URL(url).origin, server.pageURL);
  const response = await fetch(url);
  assert.equal(response.headers.get('set-cookie'),null);
  assert.match(await response.text(), /<h1>Hi/);
  assert.equal(await (await fetch(new URL('a.css',url))).text(),'body{}');
  assert.equal((await fetch(new URL('private.html',url))).status,404);
  const live = await stream('view');
  const change = await act('owner','note.add',{ id, text: 'SecretNote' });
  assert.equal((await live.read()).value,'id: ' + change.revision + '\ndata: ' + change.revision + '\n\n');
  await access('view','none');
  assert.ok((await live.read()).done);
  assert.equal((await fetch(url)).status,404);
  const editing = await stream('edit');
  await access('edit','view');
  assert.ok((await editing.read()).done);
  await act('edit','version.status',{ id, status:'picked' },403);
  const signed = await stream('edit'), old = await ticket('edit');
  await call('edit','POST','api/auth/sign-out',{});
  assert.ok((await signed.read()).done);
  await call('edit','GET',board,undefined,404);
  assert.equal((await fetch(old)).status,404);
  const removed = await stream('comment');
  await call('owner','DELETE','api/people/' + email('comment'));
  assert.ok((await removed.read()).done);
  await call('comment','GET',board,undefined,404);
  const expired = await ticket('owner');
  await new Promise(r => setTimeout(r,1550));
  assert.equal((await fetch(expired)).status,404);
});

test('resending replaces the code and gives strangers the same reply', async t => {
  const { call, data } = await setup(t);
  const folder = join(data, 'outbox');
  async function resend() {
    const before = await readdir(folder);
    const reply = await call('owner','POST',send,owner);
    assert.deepEqual(reply, await call('stranger','POST',send,{ email:email('stranger') }));
    const added = (await readdir(folder)).filter(f => !before.includes(f));
    assert.equal(added.length,1);
    return JSON.parse(await readFile(join(folder,added[0])));
  }
  const first = await resend(), next = await resend();
  await call('owner','POST',login,first,401);
  await call('owner','POST',login,next);
});

test('only the signed-in holder extends an open page, until access ends', async t => {
  const { call, board, add, upload, act, access } = await setup(t,1000);
  const page = await upload('form.html','<input>');
  const { made:id } = await add('owner','Form',[],[page]);
  const ticket = (who,body,status) => call(who,'POST',board+'/ticket',body,status);
  const open = who => ticket(who,{ file:page.file, versionId:id });
  const live = await open('owner');
  const closed = await open('owner');
  await ticket('owner',{ renew:new URL(live.url).pathname.split('/')[2] },404);
  await ticket('edit',{ renew:live.renew },404);
  assert.equal((await fetch(live.url,{ method:'POST' })).status,404);
  await new Promise(resolve=>setTimeout(resolve,600));
  assert.ok((await ticket('owner',{ renew:live.renew })).expires > live.expires);
  await new Promise(resolve=>setTimeout(resolve,500));
  assert.equal((await fetch(live.url)).status,200);
  assert.equal((await fetch(closed.url)).status,404);
  await ticket('owner',{ renew:closed.renew },404);
  for (const [who,end] of [
    ['edit',()=>access('edit','view')],
    ['comment',()=>call('owner','DELETE','api/people/'+email('comment'))],
    ['view',()=>call('view','POST','api/auth/sign-out',{})],
    ['owner',()=>act('owner','version.status',{ id,status:'dropped' })],
  ]) {
    const { url,renew } = await open(who);
    await ticket(who,{ renew });
    await end();
    await ticket(who,{ renew },404);
    assert.equal((await fetch(url)).status,404);
  }
});

test('looking now counts each person once and respects visibility and revocation', async t => {
  const { stream, call, board, access } = await setup(t);
  const looking = who => call(who,'GET',board + '/looking');
  const first = await stream('edit'), second = await stream('edit'), viewer = await stream('view');
  assert.deepEqual((await looking('owner')).sort(),['edit','view']);
  assert.deepEqual(await looking('view'),[]);
  await first.cancel();
  assert.deepEqual((await looking('comment')).sort(),['edit','view']);
  await access('edit','none');
  assert.ok((await second.read()).done);
  assert.deepEqual(await looking('owner'),['view']);
  await call('edit','GET',board + '/looking',undefined,404);
  await viewer.cancel();
});

test('personal counts, names, undo labels and clash details survive concurrent changes', async t => {
  const { call, act, add, read, board } = await setup(t);
  const hidden = await add('owner','PrivateDraft');
  await act('owner','version.status',{ id:hidden.made,status:'dropped' });
  const { made:id } = await add('edit','Public');
  const label = (await read()).board.versions.at(-1).label;
  await Promise.all([
    act('owner','note.add',{ id,text:'SecretNote' }),
    act('edit','request.add',{ from:[id],type:'branch',instructions:'SecretJob' }),
    act('view','review.set',{ id,on:true }),
  ]);
  const owner = await read(), editor = await read('edit'), viewer = await read('view');
  assert.equal(owner.undoLabel,'Undo your note on ' + label);
  assert.equal(editor.undoLabel,'Undo your request from ' + label);
  assert.equal(viewer.undoLabel,'Undo your review change on 1A');
  assert.equal(owner.board.versions.at(-1).notes[0].by,'Owner');
  assert.equal(owner.board.requests[0].by,'edit');
  const count = async who => (await call(who,'GET','api/boards'))[0].waiting;
  assert.equal(await count('view'),0);
  assert.equal(await count('owner'),1);
  await act('view','undo',{},200,viewer.revision);
  assert.equal(await count('view'),1);
  assert.equal((await call('owner','GET',board+'/history')).some(e => e.by === 'view'),false);
  await act('owner','undo',{},200,(await read()).revision);
  assert.equal((await read()).board.versions.at(-1).notes.length,0);
  await act('edit','main.set',{ id,was:null });
  const clash = await act('owner','main.set',{ id:hidden.made,was:null },409);
  assert.deepEqual(clash.clash,{ by:'edit',current:id,value:label });
  await act('owner','main.set',{ id:null,was:clash.clash.current });
  await act('owner','version.status',{ id,status:'picked' });
  assert.equal((await read('view')).board.versions[0].statusBy,'Owner');
  assert.equal(await count('view'),1);
  await act('edit','version.edit',{ id,title:'First choice',was:'Public' });
  const rename = await act('owner','version.edit',{ id,was:'Public',title:'My words' },409);
  assert.deepEqual(rename.clash,{ by:'edit',current:'First choice',value:'First choice' });
  await act('owner','version.edit',{ id,was:rename.clash.current,title:'My words' });
  assert.equal((await read()).board.versions.at(-1).title,'My words');
  assert.match((await read('edit')).undoReason,/Owner built on/);
});

test('a copied page may leave out a companion without changing the original', async t => {
  const { call, add, upload, board, act } = await setup(t);
  const page = await upload('index.html','<input>'), style = await upload('a.css','input{}');
  const omitted = await upload('private.html','PrivateDraft');
  const { made:id } = await add('owner','Page',[],[{ ...page,include:[style.file] }]);
  const item = { ...page,from:{ versionId:id,itemId:page.id },include:[] };
  const copy = await add('edit','Copy',[id],[item]);
  await act('edit','version.add',{ parents:[id],items:[{ ...item,include:[omitted.file] }] },404);
  for (const versionId of [id,copy.made]) {
    const { url } = await call('view','POST',board+'/ticket',{ file:page.file,versionId });
    assert.equal((await fetch(new URL('a.css',url))).status,versionId===id?200:404);
    assert.equal((await fetch(new URL('private.html',url))).status,404);
  }
});

test('30 simultaneous changes survive reload', async t => {
  const { read, add, act, access } = await setup(t);
  const { made: id } = await add('owner','One');
  await access('view','comment');
  await Promise.all(Array.from({ length: 30 }, (_, i) => act(['owner','edit','view'][i%3],'note.add',{ id, text:'n' + i })));
  const notes = (await read()).board.versions[0].notes;
  assert.equal(new Set(notes.map(n => n.text)).size,30);
  assert.equal(new Set(notes.map(n => n.by)).size,3);
});

test('each route has an explicit rule and a live example for every role', async t => {
  const { call, add, board, id, upload, server } = await setup(t);
  const item = await upload('main.html','<p>Sample</p>');
  const { made } = await add('owner','Visible',[],[item]);
  const point = (await call('owner','GET',board + '/history'))[0].id;
  const examples = new Map();
  function example(verb, path, rule, body, ok = 200) { examples.set(verb + ' ' + path, { rule, body, ok }); }
  example('POST',send,'public',{ email:email('stranger') });
  example('POST',login,'public',{ email:email('stranger'), otp:'000000' },401);
  example('POST','api/auth/sign-out','account',{});
  example('GET','api/people','people');
  example('POST','api/people','people',{ email:email('extra'), role:'view', name:'Extra' });
  example('PUT','api/people/:email','people',{ role:'comment' });
  example('DELETE','api/people/:email','people');
  example('GET','api/info','account');
  example('GET','api/boards','account');
  example('GET','api/boards/:board','read');
  example('DELETE','api/boards/:board','archive');
  example('GET','api/boards/:board/history','history');
  example('GET','api/boards/:board/at/:event','history');
  example('GET','api/boards/:board/stream','live');
  example('POST','api/boards/:board/act','act',{ op:'review.set',args:{ id:made,on:true } });
  example('POST','api/boards/:board/files','upload','sample');
  example('GET','api/boards/:board/looking','read');
  example('GET','api/boards/:board/access','share');
  example('PUT','api/boards/:board/access','share',{ email:email('extra'), role:'none' });
  example('GET','api/boards/:board/manifest','manifest');
  example('POST','api/boards/:board/ticket','ticket',{ file:item.file });
  example('POST','api/boards/:board/preview','preview',{ to:point });
  example('GET','api/ai','account');
  example('PUT','api/ai/limit','limit',{ email:email('edit'), limit:1 });
  example('PUT','api/ai/:provider/key','key',{ key:sampleKey('ant','7777') });
  example('DELETE','api/ai/:provider/key','key');
  example('POST','api/boards/:board/requests/estimate','request',{ ai:'fake',draft:{ type:'branch',from:[made] } });
  example('GET','api/boards/:board/requests/:request/estimate','request',undefined,403);
  for (const action of ['run','retry','stop']) example('POST','api/boards/:board/requests/:request/' + action,'request',{ ai:'fake' },403);
  example('GET','files/:board/*','localFile',undefined,404);
  example('GET','photos/:board/*','localPhoto',undefined,404);
  example('GET','*','app');
  const minimum = { app:0, public:0, account:1, read:1, live:1, act:1, ticket:1, key:1, upload:3, history:3,
    request:3, manifest:3, people:4, share:4, archive:4, preview:4, limit:4 };
  const users = ['stranger','view','comment','edit','owner'];
  assert.equal(teamRoutes.length, examples.size);
  assert.deepEqual(demoRoutes, [['GET','health','public'], ['POST','api/auth/google','public'],
  ['GET','api/auth/google/callback','public'],['POST','api/auth/waitlist','public'],['POST','api/report','public'],
    ['DELETE','api/account','account'],['GET','api/boards/:board/download','read'],['GET','terms.html','app'],['GET','privacy.html','app']]);
  assert.deepEqual(demoPageRoutes,[['POST','page/:ticket/*','ticket']]);
  for (const [method, path] of demoRoutes)
    for (const user of users) await call(user,method,path.replace(':board',id),method==='GET'?undefined:{ email:email(user), consent:true },404);
  assert.equal(may({role:'owner'},'unlisted'),false);
  assert.deepEqual(pageRoutes,[['GET','page/:ticket/*','ticket'],['GET','picture/:ticket/*','picture']]);
  for (const [method,path] of demoPageRoutes) for (const user of users) {
    const response=await fetch(server.pageURL+'/'+path.split('/')[0]+'/missing/main.html',{method,headers:{origin:server.baseURL},body:user});
    assert.equal(response.status,404);
  }
  const order = route => route[1].endsWith('sign-out') ? 2 : route[2] === 'archive' ? 1 : 0;
  for (const [method, pattern, action] of [...teamRoutes].sort((a,b) => order(a) - order(b))) {
    const sample = examples.get(method + ' ' + pattern);
    assert.ok(sample,pattern);
    assert.equal(action,sample.rule);
    const path = pattern.replace(':board',id).replace(':provider','claude').replace(':request','absent')
      .replace(':event',point).replace(':email',email('extra')).replace('*',action === 'app' ? 'index.html' : item.file) + (action === 'upload' ? '?name=part.txt' : '');
    for (const [n, user] of users.entries()) {
      const expected = !Object.hasOwn(minimum,action) ? 404 : n >= minimum[action] ? sample.ok : n ? 403 : 404;
      const result = await call(user,method,path,sample.body,expected);
      if (action === 'live' && n) await result.cancel();
      if (action === 'ticket') {
        for (const [, , kind] of pageRoutes) {
          const url = result.url || server.pageURL + '/page/missing/main.html';
          const page = await fetch(kind === 'ticket' ? url : url.replace('/page/','/picture/'));
          assert.equal(page.status, n && kind === 'ticket' ? 200 : 404);
          assert.doesNotMatch(await page.text(),hidden);
        }
      }
    }
  }
});

// Built from pieces, so no scan mistakes these for real keys.
const sampleKey = (start, end) => ['sk', start, 'sample'.repeat(5), end].join('-');

test('keys stay private across restarts, budgets and request ownership are enforced', async t => {
  const { call, act, read, add, board, data, restart, signIn } = await setup(t);
  const key = sampleKey('ant','editor-9988'), other = sampleKey('ant','owner-0000');
  await call('edit','PUT','api/ai/claude/key',{ key });
  await call('owner','PUT','api/ai/claude/key',{ key:other });
  await call('owner','PUT','api/ai/limit',{ email:email('edit'), limit:0 });
  await restart();
  await signIn('owner');
  await signIn('edit');
  const info = await call('edit','GET','api/ai');
  assert.equal(info.limit,0);
  assert.equal(info.ais[0].last4,'9988');
  assert.equal((await call('owner','GET','api/ai')).ais[0].last4,'0000');
  assert.ok(!(await readFile(join(data,'team.sqlite'))).includes(key));
  const { made } = await add('owner',key + ' ' + other);
  assert.doesNotMatch(JSON.stringify(await read()),hidden);
  const request = await act('edit','request.add',{ type:'branch',from:[made],instructions:'Try' });
  const url = board + '/requests/' + request.made;
  await call('owner','POST',url + '/run',{ ai:'claude' },403);
  const refused = await call('edit','POST',url + '/run',{ ai:'claude' });
  assert.match(refused.error,/monthly limit/);
  await call('owner','PUT','api/ai/limit',{ email:email('edit'),limit:20 });
  const job = await call('edit','POST',url + '/retry',{ ai:'claude' });
  assert.equal(job.state,'done');
  assert.equal((await read()).board.versions.at(-1).by,'edit');
});

test('a board owner can share only that board and a dropped page loses its tickets', async t => {
  const { call, add, read, act, access, upload, board } = await setup(t);
  const page = await upload('before.html','<p>Before</p>');
  const { made: id } = await add('owner','Before',[],[page]);
  const { url } = await call('view','POST',board + '/ticket',{ file:page.file });
  const picture = await call('view','POST',board + '/ticket',{ file:page.file, picture:true });
  assert.equal((await fetch(url)).status,200);
  await act('edit','version.status',{ id, status:'dropped' });
  assert.equal((await fetch(url)).status,404);
  assert.equal((await fetch(picture.url)).status,404);
  assert.equal((await read('view')).board.versions.length,0);
  assert.equal((await call('view','GET','api/boards'))[0].thumb,null);
  await access('edit','owner');
  await call('edit','PUT',board + '/access',{ email:email('view'),role:'comment' });
  await call('edit','GET','api/people',undefined,403);
  await call('edit','PUT','api/ai/limit',{ email:email('view'),limit:7 },403);
  await call('edit','DELETE',board);
  await call('owner','GET',board,undefined,404);
  assert.deepEqual(await call('owner','GET','api/boards'),[]);
});

test('a note belongs to its writer, independent review undo and board rename disputes', async t => {
  const { add, act, read } = await setup(t);
  const { made:id } = await add('owner','First');
  const { made:noteId } = await act('comment','note.add',{ id, text:'Original',by:'Owner', at:'1990' });
  await act('edit','note.edit',{ id,noteId,was:'Original',text:'Other' },403);
  await act('comment','note.edit',{ id,noteId,was:'Original',text:'New' });
  await act('comment','note.edit',{ id,noteId,was:'Original',text:'Other' },400);
  const note = (await read()).board.versions[0].notes[0];
  assert.equal(note.by,'comment');
  assert.notEqual(note.at,'1990');
  await act('view','review.set',{ id,on:true });
  const edited = await act('owner','review.set',{ id,on:true });
  await act('view','undo',{},200,edited.revision);
  assert.equal((await read('view')).board.versions[0].reviewed.length,0);
  assert.equal((await read()).board.versions[0].reviewed.length,1);
  const renamed = await act('owner','board.rename',{ was:'Board', title:'Better' });
  const conflict = await act('edit','board.rename',{ was:'Board', title:'Lost' },409);
  assert.match(conflict.error,/Owner.*Better/);
  assert.equal((await read()).revision,renamed.revision);
  await act('edit','board.rename',{ was:'Better',title:'Chosen' });
  assert.equal((await read()).board.title,'Chosen');
});

test('a writer can estimate, run, stop and retry their own sample', async t => {
  const { call, add, act, board, read } = await setup(t);
  const { made } = await add('edit','Source');
  const request = await act('edit','request.add',{ from:[made],instructions:'endless',type:'branch' });
  const path = board + '/requests/' + request.made;
  const estimate = await call('edit','GET',path + '/estimate?ai=fake');
  assert.equal(estimate.estimate,0);
  const running = call('edit','POST',path + '/run',{ ai:'fake' });
  for (let i = 0; i < 50; i++) {
    if ((await read('edit')).jobs[request.made].state === 'working') break;
    await new Promise(resolve => setTimeout(resolve,20));
  }
  await call('owner','POST',path + '/stop',{},403);
  const stopped = await call('edit','POST',path + '/stop',{});
  assert.equal(stopped.state,'stopped');
  assert.equal((await running).state,'stopped');
  const failed = await act('edit','request.add',{ from:[made],instructions:'fail once',type:'branch' });
  const retry = board + '/requests/' + failed.made;
  assert.equal((await call('edit','POST',retry + '/run',{ ai:'fake' })).state,'failed');
  assert.equal((await call('edit','POST',retry + '/retry',{ ai:'fake' })).state,'done');
});

test('changing one board leaves a second board live, lowering the team role stops it', async t => {
  const { call, access, board } = await setup(t);
  const { id } = await call('owner','POST','api/boards/new/act',{ op:'board.create',args:{ title:'Second' } });
  const other = 'api/boards/' + id;
  await call('owner','PUT',other + '/access',{ private:false });
  const live = await call('edit','GET',other + '/stream');
  await access('edit','none');
  await call('edit','GET',board,undefined,404);
  const renamed = await call('owner','POST',other + '/act',{ op:'board.rename',args:{ was:'Second',title:'Third' } });
  assert.equal((await live.read()).value,'id: ' + renamed.revision + '\ndata: ' + renamed.revision + '\n\n');
  await call('owner','PUT','api/people/' + email('edit'),{ role:'view' });
  assert.ok((await live.read()).done);
  await call('edit','GET',board,undefined,404);
  await call('edit','GET',other + '/history',undefined,403);
  await call('edit','GET',other);
});

test('public sign-in assets, named access, effective roles and limits', async t => {
  const { server, call, board, access, read } = await setup(t);
  const response = await fetch(server.baseURL, { headers: { 'sec-fetch-site': 'none' } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), new RegExp(server.pageURL));
  assert.match(await response.text(), /src="\.\/team\.js"/);
  const files = JSON.parse(await readFile(new URL('../docs/demo-files.json', import.meta.url)));
  for (const path of ['team.js', 'tickets.js', 'store-http.js', ...files]) {
    if (['sample.js','store-memory.js'].includes(path)) {
      await call('stranger','GET',path,undefined,404);
      continue;
    }
    const asset = await fetch(server.baseURL + '/' + path);
    assert.equal(asset.status, 200, path);
    assert.equal(await asset.text(), await readFile(new URL('../app/' + path, import.meta.url), 'utf8'));
  }
  for (const path of ['api/info','team/server.mjs','outbox/code.json','files/test/index.html','photos/test/index.html'])
    await call('stranger','GET',path,undefined,404);
  await call('owner','PUT',board + '/access',{ private:true });
  await access('edit','comment');
  assert.equal((await read('edit')).role,'comment');
  const list = await call('owner','GET',board + '/access');
  assert.equal(list.find(p => p.name === 'edit').role,'comment');
  assert.equal(list.find(p => p.name === 'view').role,'none');
  await call('owner','PUT','api/ai/limit',{ email:email('edit'), limit:7.5 });
  const people = await call('owner','GET','api/people');
  assert.equal(people.find(p => p.name === 'edit').limit,7.5);
});

test('ticketed media supports browser reads, ranges, covers and renewal', async t => {
  const { server, call, board, upload, add } = await setup(t);
  for (const name of ['a.csv','a.js','a.pdf','a.png','a.mp4','a.wav']) {
    const item = await upload(name,'0123456789');
    const { made } = await add('owner',name,[],[item]);
    const summary = (await call('view','GET','api/boards'))[0];
    assert.equal(summary.thumbVersion,made);
    assert.equal(summary.thumb.id,item.id);
    let attempts = 0;
    const source = ticketSource(async picture => {
      const ticket = await call('view','POST',board + '/ticket',{ file:item.file, versionId:made, itemId:item.id, picture });
      if (++attempts === 1) ticket.url = server.pageURL + '/page/expired/' + name;
      return ticket;
    });
    const response = await source.read({ headers:{ Range:'bytes=2-5' } });
    assert.equal(attempts,2);
    assert.equal(response.status,206);
    assert.equal(response.headers.get('access-control-allow-origin'),server.baseURL);
    assert.equal(response.headers.get('content-range'),'bytes 2-5/10');
    if (name.endsWith('.pdf')) assert.ok(response.headers.get('content-security-policy').includes(server.baseURL));
    assert.equal(await response.text(),'2345');
  }
});

test('an open frame keeps its address through two lifetimes and stops renewing when detached', async t => {
  const ttl = 500;
  const { call, board, upload, add } = await setup(t,ttl);
  const page = await upload('page.html','<input>');
  const { made:versionId } = await add('owner','Page',[],[page]);
  const ticket = body => call('view','POST',board + '/ticket',body);
  const addresses = [];
  const frame = { tagName:'IFRAME', isConnected:true, set src(url) { addresses.push(url); } };
  let extensions = 0;
  const source = ticketSource(() => ticket({ file:page.file,versionId }), async renew => {
    const result = await ticket({ renew });
    extensions++;
    return result;
  });
  t.after(() => { frame.isConnected = false; });
  source.bind(frame);
  await new Promise(resolve=>setTimeout(resolve,ttl*2+150));
  assert.equal(addresses.length,1);
  assert.ok(extensions >= 2);
  assert.equal((await fetch(addresses[0])).status,200);
  frame.isConnected = false;
  await new Promise(resolve=>setTimeout(resolve,ttl+150));
  assert.equal((await fetch(addresses[0])).status,404);
});

test('expired playback continues from the same position and a cover requests a picture', async () => {
  let count = 0, resumed = false;
  const source = ticketSource(async picture => ({ url:(picture?'still':'movie') + ++count, expires:0 }));
  const player = { tagName:'VIDEO', play:async () => { resumed = true; } };
  source.bind(player);
  await Promise.resolve();
  player.onplay();
  player.currentTime = 42;
  player.ontimeupdate();
  player.onerror();
  await Promise.resolve();
  assert.equal(player.src,'movie2');
  player.currentTime = 0;
  player.onloadedmetadata();
  assert.equal(player.currentTime,42);
  assert.ok(resumed);
  const image = { tagName:'IMG' };
  source.bind(image,{ picture:true });
  await Promise.resolve();
  assert.equal(image.src,'still3');
});

test('a viewer cannot blank out other people’s words by saving a word as a key', async t => {
  const { call, act, add, read, data, restart, signIn } = await setup(t);
  const word = 'password', { made } = await add('owner', 'Change the password today');
  for (const provider of ['claude', 'openrouter']) {
    for (const key of [word, 'versions', 'x'.repeat(40), ['sk', 'ant', word].join('-'), ['sk', 'ant', 'has a space', 'x'.repeat(30)].join('-')])
      await call('view', 'PUT', 'api/ai/' + provider + '/key', { key }, 400);
  }
  await call('view', 'PUT', 'api/ai/unknown/key', { key: sampleKey('ant', '1') }, 400);
  // A word saved before this rule must not be blanked out either.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(data, 'team.sqlite')), iv = Buffer.alloc(12, 1);
  const person = db.prepare("SELECT id FROM people WHERE role='view'").get().id;
  const cipher = createCipheriv('aes-256-gcm', await readFile(data + '.unlock'), iv);
  cipher.setAAD(Buffer.from(person + '/claude'));
  const value = Buffer.concat([cipher.update(word), cipher.final()]);
  db.prepare('INSERT OR REPLACE INTO vault VALUES(?,?,?,?,?)').run(person, 'claude', iv, cipher.getAuthTag(), value);
  db.close();
  await restart();
  await signIn('owner');
  await act('owner', 'note.add', { id: made, text: 'The password is in the safe' });
  const { board } = await read();
  assert.equal(board.versions[0].title, 'Change the password today');
  assert.equal(board.versions[0].notes[0].text, 'The password is in the safe');
});

test('only an action’s own fields are kept, and nobody can stuff the history', async t => {
  const { act, add, id, data } = await setup(t);
  const { made } = await add('owner', 'One');
  const file = join(data, 'boards', id, 'events.jsonl'), size = async () => (await readFile(file)).length;
  const before = await size();
  await act('view', 'review.set', { id: made, on: true, junk: 'x'.repeat(1e6) });
  await act('owner', 'main.set', { id: made, junk: 'x'.repeat(1e6), was: null });
  assert.ok(await size() - before < 2000);
  assert.doesNotMatch(await readFile(file, 'utf8'), /junk/);
  for (const [user, op, args] of [['comment', 'note.add', { id: made, text: 'x'.repeat(50000) }],
    ['view', 'review.set', { id: made, on: true, itemIds: Array(20000).fill('same') }],
    ['edit', 'version.edit', { id: made, title: 'x'.repeat(50000), was: 'One' }]]) await act(user, op, args, 413);
  await act('comment', 'note.add', { id: made, text: 'x'.repeat(20000) });
});
