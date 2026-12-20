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
      { id:'small', max_completion_tokens:16000, pricing:{ prompt:'0', completion:'0', request:String(fee) } },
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
  const options = { data, demo:{ models:['small','unknown','priced','extra'], timeout:4000,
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
    assert.deepEqual(await call(b,'boards'),[]);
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
    command('limit','50');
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
    fee = 4;
    await first();
    fee = 1;
    await burst([a]);
    assert.equal(status().spend,5);
    admin.setLimit(9);
    await burst(signed);
    assert.equal(status().spend,9);
    assert.equal(requests.length,6);
    const peak = db.prepare('SELECT max(total) t,max(personal) p,max(active) a,max(own) o FROM peaks').get();
    assert.equal(peak.t,9e9);
    assert.equal(peak.p,5e9);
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
    fee = 0.25;
    const before = status().held, spent = status().spend, near = (a,b) => assert.ok(Math.abs(a-b)<1e-9,a+' is not '+b);
    assert.equal((await job()).state,'failed');
    mode='cut';
    assert.equal((await job('retry')).state,'failed');
    assert.equal(status().held,before+0.5);
    mode='hang';
    assert.equal((await job('retry')).state,'failed');
    assert.equal(status().held,before+0.75);
    mode=0.012;
    const result = await job('retry',undefined,'priced');
    assert.equal(result.state,'done');
    const body=requests.at(-1);
    assert.equal(body.max_tokens,12000);
    const bytes=body.messages.reduce((n,m)=>n+Buffer.byteLength(m.content),1024);
    assert.equal(db.prepare('SELECT reserved FROM ledger ORDER BY rowid DESC').get().reserved,70000000+bytes*1000);
    near(status().spend,spent+0.762);
    mode=0.5;
    await job('retry');
    assert.equal(status().enabled,false);
    near(status().spend,spent+1.262);
    admin.switch(true);
    mode='billed';
    assert.equal((await job('retry')).state,'failed');
    // An error page is never a final bill: the whole amount stays set aside.
    near(status().spend,spent+1.512);
    near(status().held,before+1);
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
