import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { startTeam, demoRoutes } from './server.mjs';
import { ledger } from './ledger.mjs';

const hashCode = code => createHash('sha256').update(code).digest('hex');
const send = 'auth/email-otp/send-verification-otp', confirm = 'auth/sign-in/email-otp';
const many = (n, work) => Promise.all(Array.from({ length:n }, (_, i) => work(i)));
test('Google PKCE and email codes share accounts, caps and count-only owner notices',async t=>{
  const data=await mkdtemp(join(tmpdir(),'canvas-google-')), outbox=join(data,'outbox');
  const owner='owner@example.org', client=crypto.randomUUID(), secret=crypto.randomUUID();
  const codes=new Map();
  let exchanges=0, verified=true, email='My.Name+google@gmail.com';
  const provider=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if (url.pathname==='/authorize') {
      const p=url.searchParams, code=crypto.randomUUID();
      assert.equal(p.get('client_id'),client);
      assert.equal(p.get('scope'),'openid email profile');
      assert.equal(p.get('response_type'),'code');
      assert.equal(p.get('code_challenge_method'),'S256');
      assert.equal(p.get('redirect_uri'),server.baseURL+'/api/auth/google/callback');
      const next=new URL(p.get('redirect_uri'));
      next.searchParams.set('state',p.get('state'));
      next.searchParams.set('code',code);
      codes.set(code,p.get('code_challenge'));
      return res.writeHead(302,{Location:next.href}).end();
    }
    if (url.pathname==='/token') {
      exchanges++;
      assert.equal(req.method,'POST');
      let body='';
      for await (const chunk of req) body+=chunk;
      const params=new URLSearchParams(body);
      assert.equal(params.get('grant_type'),'authorization_code');
      assert.equal(params.get('client_id'),client);
      assert.equal(params.get('client_secret'),secret);
      assert.equal(params.get('redirect_uri'),server.baseURL+'/api/auth/google/callback');
      const verifier=params.get('code_verifier');
      assert.match(verifier,/^[\w-]{43,128}$/);
      assert.equal(createHash('sha256').update(verifier).digest('base64url'),codes.get(params.get('code')));
      codes.delete(params.get('code'));
      return res.end(JSON.stringify({access_token:'local-access'}));
    }
    assert.equal(url.pathname,'/userinfo');
    assert.equal(req.headers.authorization,'Bearer local-access');
    res.end(JSON.stringify({email,email_verified:verified,name:email.includes('google')?'  Sam Tester  ':undefined}));
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>provider.close());
  const old=process.env.STUDIO_DEMO_OWNER_EMAIL;
  process.env.STUDIO_DEMO_OWNER_EMAIL=owner;
  t.after(()=>{
    if (old===undefined) delete process.env.STUDIO_DEMO_OWNER_EMAIL;
    else process.env.STUDIO_DEMO_OWNER_EMAIL=old;
  });
  async function open() {
    process.env.STUDIO_DEMO_GOOGLE_ID=client;
    process.env.STUDIO_DEMO_GOOGLE_SECRET=secret;
    const server=await startTeam({data,demo:{mail:'outbox',googleURL:'http://127.0.0.1:'+provider.address().port}});
    assert.equal(process.env.STUDIO_DEMO_GOOGLE_ID,undefined);
    assert.equal(process.env.STUDIO_DEMO_GOOGLE_SECRET,undefined);
    return server;
  }
  let server=await open();
  t.after(()=>server.close());
  const db=new DatabaseSync(join(data,'team.sqlite'));
  t.after(()=>db.close());
  const messages=async()=>Promise.all((await readdir(outbox)).map(async f=>JSON.parse(await readFile(join(outbox,f)))));
  const notices=async()=>(await messages()).filter(m=>m.email===owner);
  const post=(path,input)=>fetch(server.baseURL+'/api/'+path,{method:'POST',
    headers:{origin:server.baseURL,'content-type':'application/json'},body:JSON.stringify(input)});
  const cookie=r=>r.headers.getSetCookie()[0].split(';')[0];
  async function begin() {
    const r=await post('auth/google',{terms:true});
    assert.equal(r.status,200);
    assert.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Lax/);
    const {url}=await r.json();
    assert.ok(!url.includes(secret));
    const google=await fetch(url,{redirect:'manual'});
    return {url:new URL(google.headers.get('location')),cookie:cookie(r)};
  }
  async function finish({url,cookie},status=401) {
    const response=await fetch(url,{redirect:'manual',headers:{cookie}});
    assert.equal(response.status,status);
    if (status!==303) assert.equal(response.headers.get('set-cookie'),null);
    else assert.match(response.headers.get('location'),/^\/(\?sample=sample-[\w-]+|\?full)?$/);
    return response;
  }
  const info=async response=>(await fetch(server.baseURL+'/api/info',{headers:{cookie:cookie(response)}})).json();
  assert.equal((await post('auth/google',{})).status,400);
  const first=await begin(), second=await begin();
  await finish({...first,cookie:second.cookie});
  second.url.searchParams.set('state','different');
  await finish(second);
  assert.equal(exchanges,0);
  const expired=await begin();
  db.prepare('UPDATE googleFlows SET agreed=0 WHERE rowid=(SELECT max(rowid) FROM googleFlows)').run();
  await finish(expired);
  assert.equal(exchanges,0);
  verified=false;
  await finish(first);
  assert.equal(exchanges,1);
  assert.equal(ledger(db).status().confirmed,0);
  assert.deepEqual(await notices(),[]);
  verified=true;
  const success=await begin();
  const firstLogin=await finish(success,303);
  const person=await info(firstLogin);
  assert.equal(person.name,'Sam Tester');
  assert.equal(firstLogin.headers.get('location'),'/?sample='+person.sample);
  assert.equal(person.email,'myname@gmail.com');
  await finish(success);
  const replay=await begin();
  replay.url.searchParams.set('code',success.url.searchParams.get('code'));
  await finish(replay);
  assert.equal(exchanges,2);
  async function byCode(email) {
    assert.equal((await post(send,{email,name:'Private visitor',terms:true})).status,200);
    const code=(await messages()).find(m=>m.email===email);
    return info(await post(confirm,code));
  }
  assert.equal((await byCode(email)).id,person.id);
  email='myname@gmail.com';
  const returning=await finish(await begin(),303);
  assert.equal(returning.headers.get('location'),'/');
  assert.equal((await info(returning)).id,person.id);
  assert.equal((await info(returning)).sample,person.sample);
  assert.equal(ledger(db).status().confirmed,1);
  assert.equal(db.prepare('SELECT pending FROM signupNotice').get().pending,null);
  const other=await byCode('other@example.org');
  email='other+separate@example.org';
  await finish(await begin());
  email=other.email;
  assert.equal((await info(await finish(await begin(),303))).id,other.id);
  email='third@example.org';
  assert.equal((await info(await finish(await begin(),303))).name,'Visitor');
  email='fourth@example.org';
  await finish(await begin(),429);
  assert.equal(ledger(db).status().confirmed,3);
  assert.equal((await notices()).length,1);
  await server.close();
  db.exec('UPDATE signupNotice SET lastAttempt=lastAttempt-600001');
  server=await open();
  const alerts=(await notices()).sort((a,b)=>a.subject.localeCompare(b.subject));
  assert.equal(alerts.length,2);
  for (const [i,n] of [1,3].entries()) {
    const subject='New sign-up: '+n+' of 200';
    const time=alerts[i].text.split('\n')[1];
    assert.deepEqual(alerts[i],{email:owner,subject,text:subject+'\n'+new Date(time).toISOString()});
  }
  db.exec('UPDATE demo SET confirmed=200; UPDATE confirmations SET at=at-86400001');
  assert.match(await (await fetch(server.baseURL)).text(),/team.js\?demo.*&full&/);
  assert.equal((await finish(await begin(),303)).headers.get('location'),'/?full');
  assert.equal((await notices()).length,2);
});
async function until(check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(20);
  }
  assert.fail('Timed out waiting for ' + check);
}

test('public demo on two processes', { timeout:120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(),'canvas-demo-'));
  const data = join(root,'data'), outbox = join(data,'outbox');
  const key = ['sk','or',crypto.randomUUID()].join('-');
  const original = process.env.STUDIO_DEMO_KEY_FILE;
  process.env.STUDIO_DEMO_KEY_FILE = join(root,'mock-key');
  await writeFile(process.env.STUDIO_DEMO_KEY_FILE,key,{flag:'wx'});
  t.after(() => {
    if (original === undefined) delete process.env.STUDIO_DEMO_KEY_FILE;
    else process.env.STUDIO_DEMO_KEY_FILE = original;
  });
  const requests = [];
  let mode = 'fail', fee = 1, open = 0;
  const mock = createServer(async (req,res) => {
    assert.ok(req.headers.authorization === 'Bearer ' + key);
    if (req.url === '/models' && mode === 'locked') {
      db.exec('BEGIN IMMEDIATE');
      // Hold through the reservation timeout, then allow the failed job record to be saved.
      setTimeout(()=>db.exec('ROLLBACK'),5500);
    }
    if (req.url === '/models') return res.end(JSON.stringify({ data:[
      { id:'small', name:'Small model', max_completion_tokens:16000, pricing:{ prompt:'0', completion:'0', request:String(fee) } },
      { id:'other', pricing:{ prompt:'1', completion:'1' } },
      { id:'unknown', pricing:{} },
      { id:'extra', pricing:{prompt:'0',completion:'0',surcharge:'1'} },
      { id:'priced', max_completion_tokens:12000, pricing:{ prompt:'0.000001', completion:'0.000002', internal_reasoning:'0.000003', request:'0.01' } },
    ] }));
    assert.equal(req.url,'/chat/completions');
    let text = '';
    for await (const chunk of req) text += chunk;
    requests.push(JSON.parse(text));
    open++;
    res.once('close',()=>open--);
    if (mode === 'hang') return;
    if (mode === 'billed') return res.writeHead(503).end(JSON.stringify({usage:{cost:0.003},error:key}));
    if (mode === 'fail') return res.writeHead(503).end(key);
    res.writeHead(200,{'content-type':'text/event-stream'});
    const event = value => res.write('data: ' + JSON.stringify(value) + '\n\n');
    if (mode === 'cut') {
      event({ choices:[{delta:{content:'{"res'}}], usage:{prompt_tokens:1,completion_tokens:1} });
      return res.end();
    }
    const content = JSON.stringify({results:[{title:key,files:[{name:'demo.txt',text:key}]}]});
    event({choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,cost:mode}});
    res.end('data: [DONE]\n\n');
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  t.after(()=>{ mock.closeAllConnections(); mock.close(); });
  const options = { data, demo:{ places:100, models:['small','unknown','priced','extra'], timeout:4000,
    baseURL:'http://127.0.0.1:'+mock.address().port, proxyHeader:'x-visitor' } };
  let server = await startTeam(options);
  t.after(()=>server.close());
  const db = new DatabaseSync(join(data,'team.sqlite'));
  db.exec('PRAGMA busy_timeout=5000');
  t.after(()=>db.close());
  const admin = ledger(db), status = admin.status;
  assert.deepEqual(status(),{spend:0,held:0,limit:0,left:0,enabled:false,active:0,confirmed:0});
  assert.throws(()=>admin.setLimit(500));
  assert.throws(()=>admin.setLimit(-1));
  const log = join(root,'server.log');
  const fd = openSync(log,'wx');
  const io = { cwd:import.meta.dirname, windowsHide:true, stdio:['ignore',fd,fd] };
  const code = "import {startTeam} from './server.mjs'; console.log((await startTeam(JSON.parse(process.argv[1]))).baseURL)";
  const child = spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify(options)],io);
  const exit = once(child,'exit');
  t.after(()=>{ if (!child.killed) child.kill(); closeSync(fd); });
  const peer = { url:await until(async()=> (await readFile(log,'utf8')).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]) };
  function command(...args) {
    const run = spawnSync(process.execPath,['admin.mjs','--data',data,...args],io);
    assert.equal(run.status,0);
  }
  command('status');
  async function call(person,path,body,expected=200,url=server.baseURL,method=body?'POST':'GET') {
    const response = await fetch(url+'/api/'+path,{method,headers:{origin:url,cookie:person.cookie||'',
      'x-visitor':person.ip||'127.0.0.1','content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const text = await response.text();
    assert.ok(!text.includes(key) && !JSON.stringify([...response.headers]).includes(key));
    if (expected) assert.equal(response.status,expected,path+' '+text.slice(0,180));
    if (response.ok && path===confirm) person.cookie=response.headers.get('set-cookie').split(';')[0];
    return JSON.parse(text);
  }
  const mail = async () => Promise.all((await readdir(outbox)).map(async f=>JSON.parse(await readFile(join(outbox,f)))));
  const signup = p => ({email:p.email,name:'Visitor',terms:true});
  const users = Array.from({length:120},(_,i)=>({email:'name'+i+'@example.org',ip:'10.0.0.'+(i+1)}));
  await t.test('120 confirmations race for 100 lifetime places',async()=>{
    await call({},send,{email:'a@example.org'},400);
    await call({},send,{...signup(users[0]),email:'a@mailinator.com'},400);
    // Simulate two mail days while racing all confirmations together.
    await Promise.all(users.slice(0,90).map(p=>call(p,send,signup(p))));
    db.exec('UPDATE mailAttempts SET at=at-86400001');
    await Promise.all(users.slice(90).map(p=>call(p,send,signup(p))));
    assert.equal(status().confirmed,0);
    const codes = await mail();
    assert.equal(codes.length,120);
    const results = await many(120,i=>call(users[i],confirm,codes.find(c=>c.email===users[i].email),0,i%2?peer.url:server.baseURL));
    assert.equal(results.filter(r=>r.success).length,100);
    assert.equal(new Set(results.filter(r=>r.success).map(r=>r.sample)).size,100);
    assert.equal(results.filter(r=>r.error==='The demo is full').length,20);
    assert.equal(status().confirmed,100);
    assert.equal(db.prepare("SELECT count(*) n FROM people WHERE terms='draft-1' AND agreed<=confirmed").get().n,100);
  });
  const signed = users.filter(p=>p.cookie), [a,b,c,d,e] = signed, full = users.find(p=>!p.cookie);
  await t.test('private spaces, restricted routes, waiting list and code limits',async()=>{
    for (const [method,path] of demoRoutes.filter(r=>r[1].endsWith('/waitlist'))) {
      for (const p of [{},full,a]) {
        await call(p,path.slice(4),{email:full.email},400,server.baseURL,method);
        await call(p,path.slice(4),{email:full.email,consent:true});
      }
    }
    assert.equal(db.prepare('SELECT count(*) n FROM waiting').get().n,1);
    const info = await call(a,'info');
    assert.equal(info.role,'edit');
    const ai = await call(a,'ai');
    assert.equal(ai.ais.length,1);
    assert.equal(ai.ais[0].last4,undefined);
    const {id} = await call(a,'boards/new/act',{op:'board.create',args:{title:'Mine'}});
    await call(b,'boards/'+id,undefined,404);
    const copies = await call(b,'boards');
    assert.equal(copies.length,1);
    assert.equal(copies[0].versions,11);
    assert.equal(copies[0].id,(await call(b,'info')).sample);
    assert.notEqual(copies[0].id,info.sample);
    await call(a,'boards/'+copies[0].id,undefined,404);
    const coffee = 'boards/'+info.sample;
    const version = (await call(a,coffee)).board.versions.find(v=>v.id==='v3b');
    const item = version.items.find(i=>i.kind==='page');
    const {url,proof}=await call(a,coffee+'/ticket',{file:item.file,versionId:version.id});
    const page=await fetch(url,{method:'POST',headers:{origin:server.baseURL},body:new URLSearchParams({proof})});
    assert.match(await page.text(),/Daybreak/);
    const annotated = (await call(a,coffee+'/act',{op:'note.add',args:{id:version.id,text:'Mine'}})).board;
    assert.equal(annotated.versions.length,11);
    assert.deepEqual(annotated.versions.flatMap(v=>v.notes).filter(n=>n.mine).map(n=>n.text),['Mine']);
    for (const [method,path] of [['GET','people'],['POST','people'],['GET','boards/'+id+'/access'],['PUT','boards/'+id+'/access'],
      ['GET','boards/'+id+'/looking'],['PUT','ai/limit'],['PUT','ai/openrouter/key'],['DELETE','ai/openrouter/key']])
      await call(a,path,method==='GET'?undefined:{},404,server.baseURL,method);
    const gmail = {email:'My.Name+one@gmail.com'};
    assert.deepEqual(await call(a,send,signup(a)),await call(gmail,send,signup(gmail)));
    assert.ok((await mail()).some(m=>m.email===gmail.email));
    for(let i=0;i<3;i++) await call(gmail,confirm,{email:'myname@gmail.com',otp:'wrong'},401);
    await call(gmail,send,signup(gmail),429);
  });
  async function prepare(p) {
    const {id} = await call(p,'boards/new/act',{op:'board.create',args:{title:'Test'}});
    const path = 'boards/'+id;
    const act = (op,args)=>call(p,path+'/act',{op,args});
    const source = await act('version.add',{items:[{kind:'text',text:'Example'}]});
    const r = await act('request.add',{from:[source.made],type:'branch',count:1,instructions:'Try'});
    return (action='run',url,model='small',expected=200)=>call(p,path+'/requests/'+r.made+'/'+action,{model},expected,url);
  }
  await t.test('money and concurrent slots never exceed either limit',async()=>{
    admin.switch(true);
    const disabled = await prepare(a);
    const checkOff = async url => {
      assert.equal((await call(a,'ai',undefined,200,url)).enabled,false);
      assert.match((await disabled('run',url,'small',409)).error,/switched off/);
      assert.ok((await call(a,'boards',undefined,200,url)).length);
    };
    await checkOff(server.baseURL);
    command('limit','200');
    assert.equal(status().limit,200);
    const visitor=(await call(e,'info')).id;
    const charge=db.prepare("INSERT INTO ledger VALUES('pennies',?,?,?,?,?)");
    charge.run(visitor,920000000,920000000,null,Date.now());
    const remaining=await call(e,'ai');
    assert.equal(remaining.left,0.08);
    assert.equal(remaining.ais[0].names.small,'Small model');
    assert.equal(remaining.exhausted,false); // 'priced' still fits
    db.exec("UPDATE ledger SET reserved=930000000,cost=930000000 WHERE id='pennies'");
    assert.equal((await call(e,'ai')).exhausted,true);
    fee=0.07;
    assert.equal((await call(e,'ai')).exhausted,false);
    fee=1;
    db.exec("DELETE FROM ledger WHERE id='pennies'");
    for (const models of [[], ['small']]) {
      const path = process.env.STUDIO_DEMO_KEY_FILE;
      if (models.length) delete process.env.STUDIO_DEMO_KEY_FILE;
      const other = await startTeam({ data, demo:{ ...options.demo, models } });
      process.env.STUDIO_DEMO_KEY_FILE = path;
      try { await checkOff(other.baseURL); }
      finally { await other.close(); }
    }
    admin.switch(false);
    const first = await prepare(a);
    await first('run',undefined,'small',409);
    command('on');
    const unknown = await prepare(a);
    await unknown('run',undefined,'other',400);
    assert.equal((await unknown('run',undefined,'unknown')).state,'failed');
    assert.equal((await unknown('retry',undefined,'extra')).state,'failed');
    assert.equal(requests.length,0);
    db.exec(`CREATE TABLE peaks(total,personal,active,own);
      CREATE TRIGGER sample AFTER INSERT ON ledger BEGIN
        INSERT INTO peaks SELECT sum(coalesce(cost,reserved)),sum(coalesce(cost,reserved)) FILTER(WHERE person=new.person),
          count(worker),count(worker) FILTER(WHERE person=new.person) FROM ledger;
      END;`);
    const burst = async people=>{
      const jobs = [];
      if (people.length===1) {
        const [p]=people;
        const sources=await many(10,async()=>{
          const {id}=await call(p,'boards/new/act',{op:'board.create',args:{title:'Burst'}});
          const board='boards/'+id;
          const {made}=await call(p,board+'/act',{op:'version.add',args:{items:[{kind:'text',text:'Source'}]}});
          return {board,made};
        });
        jobs.push(...await many(200,async i=>{
          const {board,made}=sources[i%sources.length];
          const r=await call(p,board+'/act',{op:'request.add',args:{from:[made],type:'branch',count:1,instructions:'Try'}});
          return (action,url)=>call(p,board+'/requests/'+r.made+'/'+action,{model:'small'},200,url);
        }));
        db.exec('UPDATE hits SET at=at-61000');
      } else for(let n=0;n<200;n+=20) jobs.push(...await many(20,i=>prepare(people[(n+i)%people.length])));
      await many(200,i=>jobs[i]('run',i%2?peer.url:server.baseURL));
    };
    fee = 0.8;
    await first();
    fee = 0.2;
    await burst([a]);
    assert.equal(status().spend,1);
    const balance = await call(a,'ai');
    assert.equal(balance.limit,1);
    assert.equal(balance.left,0);
    const board = (await call(a,'boards')).find(b=>b.title==='Test');
    assert.ok((await call(a,'boards/'+board.id)).board.versions.length);
    const zip = await fetch(server.baseURL+'/api/boards/'+board.id+'/download',{
      headers:{origin:server.baseURL,cookie:a.cookie,'x-visitor':a.ip}});
    assert.equal(zip.status,200);
    assert.ok(Buffer.from(await zip.arrayBuffer()).includes('board.json'));
    admin.setLimit(1.8);
    await burst(signed);
    assert.equal(status().spend,1.8);
    assert.equal(requests.length,6);
    const peak = db.prepare('SELECT max(total) t,max(personal) p,max(active) a,max(own) o FROM peaks').get();
    assert.equal(peak.t,1.8e9);
    assert.equal(peak.p,1e9);
    assert.ok(peak.a<=6 && peak.o<=2);
    admin.setLimit(1);
    assert.match((await (await prepare(b))()).error,/budget/);
    assert.equal(requests.length,6);
    admin.setLimit(50);
  });
  await t.test('a locked database returns Try again without spending twice', async()=>{
    const job = await prepare(b);
    const before = status().spend;
    const start = Date.now();
    mode='locked';
    const locked = await job('run',peer.url);
    mode='fail';
    assert.ok(Date.now()-start>=4900);
    assert.equal(locked.error,'Try again.');
    assert.equal(status().spend,before);
    mode = 0.001;
    assert.equal((await job('retry',peer.url)).state,'done');
    assert.equal(requests.length,7);
    assert.ok(Math.abs(status().spend-before-0.001)<1e-9);
    mode = 'fail';
  });
  await t.test('fresh prices, retries, cut stream, timeouts, overrun and redaction',async()=>{
    const p = signed.find(p=>!db.prepare('SELECT 1 FROM ledger JOIN people ON person=people.id WHERE email=?').get(p.email));
    const job = await prepare(p);
    fee = 0.1;
    const before = status().held, spent = status().spend, near = (a,b) => assert.ok(Math.abs(a-b)<1e-9,a+' is not '+b);
    assert.equal((await job()).state,'failed');
    mode='cut';
    assert.equal((await job('retry')).state,'failed');
    assert.equal(status().held,before+0.2);
    mode='hang';
    assert.equal((await job('retry')).state,'failed');
    assert.equal(status().held,before+0.3);
    mode=0.012;
    const result = await job('retry',undefined,'priced');
    assert.equal(result.state,'done');
    const body=requests.at(-1);
    assert.equal(body.max_tokens,12000);
    const bytes=body.messages.reduce((n,m)=>n+Buffer.byteLength(m.content),1024);
    assert.equal(db.prepare('SELECT reserved FROM ledger ORDER BY rowid DESC').get().reserved,70000000+bytes*1000);
    near(status().spend,spent+0.312);
    mode=0.5;
    await job('retry');
    assert.equal(status().enabled,false);
    near(status().spend,spent+0.812);
    admin.switch(true);
    mode='billed';
    assert.equal((await job('retry')).state,'failed');
    // An error page is never a final bill: the whole amount stays set aside.
    near(status().spend,spent+0.912);
    near(status().held,before+0.4);
  });
  await t.test('two slots per account and six across live servers',async()=>{
    const [one,two,three,four] = signed.slice(-4);
    const jobs = await Promise.all([one,one,one,two,two,three,three,four].map(prepare));
    mode='hang';
    fee=0.01;
    const live=[jobs[0](),jobs[1]('run',peer.url)];
    await until(()=>open===2);
    assert.match((await jobs[2]()).error,/Too many/);
    live.push(...jobs.slice(3,7).map((run,i)=>run('run',i%2?peer.url:server.baseURL)));
    await until(()=>open===6);
    assert.equal(status().active,6);
    assert.match((await jobs[7]()).error,/Too many/);
    command('off');
    assert.ok((await Promise.all(live)).every(r=>r.state==='stopped'));
    await until(()=>!open);
    assert.equal(status().active,0);
    admin.switch(true);
  });
  await t.test('deletion stops an active provider and anonymizes the entire reservation',async()=>{
    const p=signed[30];
    mode='hang';
    const job=await prepare(p);
    const live=job('run',peer.url,'small',404);
    await until(()=>open);
    const row=db.prepare('SELECT * FROM ledger WHERE worker IS NOT NULL').get();
    const before=status();
    const started=Date.now();
    await call(p,'account',{email:p.email},200,server.baseURL,'DELETE');
    await live;
    await until(()=>!open);
    assert.ok(Date.now()-started<1000);
    assert.equal(status().active,0);
    assert.equal(status().held,before.held);
    assert.equal(status().spend,before.spend);
    assert.equal(status().confirmed,100);
    const after=db.prepare('SELECT * FROM ledger WHERE id=?').get(row.id);
    assert.notEqual(after.person,row.person);
    assert.equal(after.reserved,row.reserved);
    assert.equal(after.cost,null);
    await call(p,'info',undefined,404);
  });
  await t.test('off across processes and abrupt death retain the reservation',async()=>{
    mode='hang';
    const job = await prepare(c);
    const running = job('run',peer.url);
    await until(()=>open);
    const start = Date.now();
    command('off');
    assert.equal((await running).state,'stopped');
    await until(()=>!open);
    assert.ok(Date.now()-start<2000);
    admin.switch(true);
    const stopped = await prepare(d);
    const pending = stopped();
    await until(()=>open);
    await stopped('stop');
    assert.equal((await pending).state,'stopped');
    await until(()=>!open);
    const crash = await prepare(e);
    const lost = crash('run',peer.url).catch(()=>null);
    await until(()=>open);
    const held=status().held;
    const active=db.prepare('SELECT worker FROM ledger WHERE worker IS NOT NULL').get();
    const seen=()=>db.prepare('SELECT seen FROM workers WHERE id=?').get(active.worker).seen;
    assert.ok(seen()>Date.now()-15000);
    child.kill('SIGKILL');
    await exit;
    assert.equal(await lost,null);
    assert.equal(status().active,1);
    const crashed = db.prepare('SELECT worker FROM ledger WHERE worker IS NOT NULL').get().worker;
    db.prepare('UPDATE workers SET seen=? WHERE id=?').run(Date.now()-60001,crashed);
    assert.equal(status().active,0);
    const previous = db.prepare('SELECT id FROM workers').all();
    await server.close();
    server=await startTeam(options);
    assert.ok(db.prepare('SELECT id FROM workers').all().some(w=>!previous.some(old=>old.id===w.id)));
    assert.equal(status().held,held);
    mode=0.001;
    assert.equal((await crash('retry')).state,'done');
    assert.equal(status().held,held);
    assert.equal(status().active,0);
    const total=status().spend;
    db.prepare('DELETE FROM people WHERE email=?').run(a.email);
    assert.equal(status().spend,total);
    await call(full,send,signup(full));
    const code = (await mail()).find(m=>m.email===full.email && db.prepare('SELECT 1 FROM codes WHERE email=? AND digest=?')
      .get(m.email,hashCode(m.otp)));
    assert.equal((await call(full,confirm,code,409)).error,'The demo is full');
    assert.equal(status().confirmed,100);
    assert.ok(!(await readFile(log)).includes(key));
    for (const entry of await readdir(data,{recursive:true,withFileTypes:true}))
      if (entry.isFile()) assert.ok(!(await readFile(join(entry.parentPath,entry.name))).includes(key),entry.name);
  });
});

test('visitor limits, aliases and HTTPS behind a local proxy',async t=>{
  const data=await mkdtemp(join(tmpdir(),'canvas-public-'));
  const publicURL='https://try.example.org', pageURL='https://pages.example.net';
  const demo={ publicURL, pageURL, proxyHeader:'x-client', models:[] };
  const original=process.env.STUDIO_DEMO_KEY_FILE;
  delete process.env.STUDIO_DEMO_KEY_FILE;
  t.after(()=>{ if(original!==undefined) process.env.STUDIO_DEMO_KEY_FILE=original; });
  await assert.rejects(startTeam({ data,demo:{...demo,pageURL:publicURL} }),/separate/);
  await assert.rejects(startTeam({ data,demo:{...demo,publicURL:'http://try.example.org'} }),/HTTPS/);
  const server=await startTeam({data,demo});
  t.after(()=>server.close());
  const db=new DatabaseSync(join(data,'team.sqlite'));
  db.exec('PRAGMA busy_timeout=5000');
  t.after(()=>db.close());
  // Use a real Host header on a loopback connection, without DNS or TLS.
  function http(path,body,ip='127.0.0.1',cookie='',origin=publicURL,host=new URL(publicURL).host,page=false) {
    return new Promise((resolve,reject)=>{
      const req=request((page?server.pageListenURL:server.listenURL)+path,{
        method:body?'POST':'GET', headers:{host,origin,cookie,'x-client':ip,'content-type':'application/json'}
      },async res=>{
        let text='';
        for await(const chunk of res) text+=chunk;
        resolve({status:res.statusCode,headers:res.headers,text});
      });
      req.on('error',reject);
      req.end(body==null?undefined:typeof body==='string'?body:JSON.stringify(body));
    });
  }
  assert.equal((await http('/',null,undefined,'',pageURL)).status,403);
  assert.equal((await http('/',null,undefined,'',publicURL,'other.test')).status,403);
  const index=await http('/');
  assert.match(index.text,/team.js\?demo/);
  assert.ok(index.headers['content-security-policy'].includes(pageURL));
  const outbox=join(data,'outbox');
  async function register(email,ip) {
    const r=await http('/api/'+send,{email,name:'Demo',terms:true},ip);
    assert.equal(r.status,200);
    const mails=await Promise.all((await readdir(outbox)).map(async f=>JSON.parse(await readFile(join(outbox,f)))));
    const code=mails.find(m=>m.email===email);
    assert.ok(code);
    return http('/api/'+confirm,code,ip);
  }
  const groups=[
    ['2001:db8::10','2001:0db8:0000:0:1::1','2001:db8::3','2001:db8::4'],
    ['192.0.2.3','::ffff:192.0.2.3','::FFFF:c000:203','192.0.2.3']
  ];
  let cookie;
  for (const [i,ips] of groups.entries()) {
    const results=await many(4,n=>register('person'+i+n+'@example.org',ips[n]));
    assert.equal(results.filter(r=>r.status===200).length,3);
    assert.match(results.find(r=>r.status===429).text,/limit of 3.*24 hours/);
    const before=await readdir(outbox);
    const known=results.findIndex(r=>r.status===200);
    // The network is now at its three new accounts. A fourth sign-up gets no code, someone with an
    // account still gets theirs, and the two replies are the same so neither shows who has an account.
    const returning='person'+i+known+'@example.org';
    const capped=[];
    for (const email of [returning,'unknown'+i+'@example.org'])
      capped.push(await http('/api/'+send,{email,name:'Demo',terms:true},ips[0]));
    assert.ok(capped.every(r=>r.status===200));
    assert.equal(capped[0].text,capped[1].text);
    assert.deepEqual(JSON.parse(capped[0].text),{success:true,limited:true});
    const fresh=await until(async()=>{
      const added=(await readdir(outbox)).filter(f=>!before.includes(f));
      return added.length&&added;
    });
    await delay(150);
    const codes=await Promise.all((await readdir(outbox)).filter(f=>!before.includes(f)).map(async f=>JSON.parse(await readFile(join(outbox,f)))));
    assert.deepEqual(codes.map(m=>m.email),[returning]);
    assert.equal(fresh.length,1);
    const back=await http('/api/'+confirm,codes[0],ips[0]);
    assert.equal(back.status,200);
    assert.ok(back.headers['set-cookie']);
    assert.equal((await http('/api/'+confirm,{email:'unknown'+i+'@example.org',otp:codes[0].otp},ips[0])).status,401);
    // Wrong guesses are answered and paused the same way for an account and for an address without one.
    const other='person'+i+results.findLastIndex(r=>r.status===200)+'@example.org';
    assert.notEqual(other,returning);
    const guessed=[];
    for (const email of [other,'nobody'+i+'@example.org']) {
      assert.equal((await http('/api/'+send,{email,name:'Demo',terms:true},ips[0])).status,200);
      const replies=[];
      for (let n=0;n<5;n++) replies.push(await http('/api/'+confirm,{email,otp:'00000000'},ips[0]));
      guessed.push(replies.map(r=>r.status+' '+r.text));
    }
    assert.deepEqual(guessed[0],guessed[1]);
    assert.ok(guessed[0].some(r=>r.startsWith('429')));
    assert.equal(db.prepare('SELECT count(*) n FROM people').get().n,3*(i+1));
    cookie=results.find(r=>r.status===200).headers['set-cookie'][0];
    assert.match(cookie,/; Secure/);
    cookie=cookie.split(';')[0];
  }
  db.exec('UPDATE confirmations SET at=at-86400001');
  assert.equal((await register('My.Name+one@gmail.com',groups[0][0])).status,200);
  assert.equal(db.prepare("SELECT original FROM people WHERE email='myname@gmail.com'").get().original,'My.Name+one@gmail.com');
  const api=async(path,body)=>{
    const r=await http('/api/'+path,body,undefined,cookie);
    assert.equal(r.status,200,r.text);
    return JSON.parse(r.text);
  };
  assert.equal((await api('ai')).enabled,false);
  const {id}=await api('boards/new/act',{op:'board.create',args:{title:'Example'}});
  const board='boards/'+id;
  const item=await api(board+'/files?name=test.txt','Sample');
  const version=await api(board+'/act',{op:'version.add',args:{items:[item]}});
  const {url,proof}=await api(board+'/ticket',{file:item.file,versionId:version.made});
  assert.equal(new URL(url).origin,pageURL);
  const page=(host,origin)=>http(new URL(url).pathname,'proof='+proof,undefined,'',origin,host,true);
  assert.equal((await page('pages.example.net',publicURL)).text,'Sample');
  assert.equal((await page('pages.example.net','https://other.test')).status,404);
  assert.equal((await page('try.example.org',publicURL)).status,404);
  assert.match((await http('/api/auth/sign-out',{},undefined,cookie)).headers['set-cookie'][0],/; Secure/);
});
