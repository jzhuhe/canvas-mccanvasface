import test from 'node:test';
import assert from 'node:assert/strict';
import { openSync,closeSync,readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
import { startTeam, demoRoutes, launch } from './server.mjs';

const many=(n,f)=>Promise.all(Array.from({length:n},(_,i)=>f(i)));
const MB=1024**2;
const anon={ip:'192.0.2.1'};
async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'canvas-safety-'));
  const data=join(root,'demo');
  const demo={models:[],proxyHeader:'x-client'};
  const servers=[await startTeam({data,demo}),await startTeam({data,demo})];
  const db=new DatabaseSync(join(data,'team.sqlite'));
  t.after(async()=>{db.close();await Promise.all(servers.map(s=>s.close()));});
  async function http(p,path,body,index=0,method=body===undefined?'GET':'POST') {
    const origin=servers[index%2].baseURL;
    return fetch(origin+'/api/'+path,{method,headers:{origin,cookie:p.cookie||'','x-client':p.ip,'content-type':'application/json'},
      body:Buffer.isBuffer(body)?body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  }
  async function api(p,path,body,expected=200,index=0,method) {
    const r=await http(p,path,body,index,method);
    const json=await r.json();
    if (expected) assert.equal(r.status,expected,path+' '+JSON.stringify(json).slice(0,150));
    return {...json,status:r.status};
  }
  async function signup(n) {
    const p={email:'uniquevisitor'+n+'@example.org',name:'SparrowTest'+n,ip:'192.0.2.'+n};
    await api(p,'auth/email-otp/send-verification-otp',{...p,terms:true});
    const out=join(data,'outbox');
    const messages=await Promise.all((await readdir(out)).map(async f=>JSON.parse(await readFile(join(out,f)))));
    const r=await http(p,'auth/sign-in/email-otp',messages.find(m=>m.email===p.email));
    assert.equal(r.status,200);
    p.cookie=r.headers.get('set-cookie').split(';')[0];
    p.id=(await api(p,'info')).id;
    return p;
  }
  function admin(...args) {
    const log=join(root,crypto.randomUUID());
    const fd=openSync(log,'wx');
    const r=spawnSync(process.execPath,['admin.mjs','--data',data,...args],{cwd:import.meta.dirname,windowsHide:true,stdio:['ignore',fd,'inherit']});
    closeSync(fd);
    assert.ifError(r.error);
    assert.equal(r.status,0);
    const out=readFileSync(log,'utf8');
    return args[0]==='waiting'?out:JSON.parse(out);
  }
  const create=(p,i)=>api(p,'boards/new/act',{op:'board.create',args:{title:'quietfox'+p.name}},0,i);
  const upload=(p,id,name,data,i)=>api(p,'boards/'+id+'/files?name='+name,Buffer.from(data),0,i);
  const add=(p,id,items,i)=>api(p,'boards/'+id+'/act',{op:'version.add',args:{items}},0,i);
  const erase=(p,status=200,email=p.email)=>api(p,'account',{email},status,0,'DELETE');
  return {data,db,http,api,admin,create,upload,add,erase,signup,servers};
}
function split(results,accepted,status,message) {
  assert.equal(results.filter(r=>r.status===200).length,accepted,JSON.stringify(results.find(r=>r.status!==200)?.error));
  for (const r of results.filter(r=>r.status!==200)) {
    assert.equal(r.status,status);
    assert.match(r.error,message);
  }
}

test('guests get only public sample assets and the configured demo links',async t=>{
  const data=await mkdtemp(join(tmpdir(),'canvas-guest-'));
  const repo='STUDIO_DEMO_REPO_URL', contact='STUDIO_DEMO_CONTACT_URL';
  for (const name of [repo,contact]) {
    const before=process.env[name];
    delete process.env[name];
    if (before!==undefined) t.after(()=>{process.env[name]=before;});
    else t.after(()=>{delete process.env[name];});
  }
  async function settings() {
    const server=await startTeam({data,demo:{models:[]}});
    try {
      const index=await fetch(server.baseURL);
      assert.equal(index.status,200);
      assert.equal(index.headers.get('set-cookie'),null);
      assert.equal(index.headers.get('cache-control'),'no-store');
      const missing=await fetch(server.baseURL+'/nope');
      assert.equal(missing.status,404);
      assert.match(missing.headers.get('content-type'),/^text\/html/);
      assert.match(await missing.text(),/<h1>Not found<\/h1>/);
      for (const file of ['sample.js','store-memory.js','team.js']) {
        const response=await fetch(server.baseURL+'/'+file);
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control'),/max-age=60, must-revalidate/);
        await response.text();
      }
      for (const path of ['/api/info','/api/boards']) {
        const response=await fetch(server.baseURL+path);
        assert.equal(response.status,404);
        await response.text();
      }
      const src=(await index.text()).match(/src="(\.\/team\.js\?[^"]+)"/)[1];
      return new URL(src,server.baseURL).searchParams;
    } finally {await server.close();}
  }
  const defaults=await settings();
  assert.equal(defaults.get('repo'),'https://github.com/jzhuhe/canvas-mccanvasface');
  assert.equal(defaults.has('contact'),false);
  process.env[repo]='https://source.example.test/project';
  process.env[contact]='https://contact.example.test/profile?from=demo&view=public';
  const custom=await settings();
  assert.equal(custom.get('repo'),process.env[repo]);
  assert.equal(custom.get('contact'),process.env[contact]);
  process.env[contact]='javascript:void(0)';
  await assert.rejects(settings(),/HTTPS/);
});

test('one port dispatches by Host and keeps saved pages behind proof on their own origin',async t=>{
  const {data,signup,create,upload,add}=await setup(t);
  const publicURL='https://app.example.test',pageURL='https://pages.example.test';
  const args=['--demo','--samePort','--port','0','--data',data];
  await assert.rejects(launch(args),/separate HTTPS/);
  for (const duplicate of [publicURL,publicURL+':8443',publicURL+'.'])
    await assert.rejects(launch([...args,'--publicURL',publicURL,'--pageURL',duplicate]),/separate HTTPS/);
  const p=await signup(42), {id}=await create(p);
  const item=await upload(p,id,'index.html','<h1>Isolated content</h1>');
  const {made}=await add(p,id,[item]);
  const server=await startTeam({data,samePort:true,demo:{publicURL,pageURL,models:[]}});
  t.after(()=>server.close());
  assert.equal(server.listenURL,server.pageListenURL);
  // Simulate a TLS proxy without resolving either public name.
  function send(origin,path,body,headers={}) {
    return new Promise((resolve,reject)=>{
      const req=request(server.listenURL+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(5000),
        headers:{host:new URL(origin).host,origin:publicURL,...headers}},res=>{
        let text='';
        res.setEncoding('utf8').on('data',chunk=>text+=chunk).on('error',reject);
        res.on('end',()=>resolve({text,status:res.statusCode,headers:res.headers}));
      });
      req.on('error',reject).end(body);
    });
  }
  assert.equal((await send(publicURL,'/health')).text,'ok');
  assert.equal((await send('https://unknown.example.test','/')).status,403);
  for (const path of ['/','/health','/api/info']) assert.equal((await send(pageURL,path)).status,404);
  const issued=await send(publicURL,'/api/boards/'+id+'/ticket',JSON.stringify({file:item.file,versionId:made}),
    {cookie:p.cookie,'content-type':'application/json'});
  assert.equal(issued.status,200);
  const {url,proof}=JSON.parse(issued.text);
  assert.equal(new URL(url).origin,pageURL);
  const path=new URL(url).pathname,body='proof='+proof;
  assert.equal((await send(publicURL,path,body)).status,404);
  assert.equal((await send(pageURL,path)).status,404);
  assert.equal((await send(pageURL,path,'proof=wrong')).status,404);
  for (const headers of [{cookie:p.cookie},{cookie:'other=value'},{origin:pageURL},{'sec-fetch-dest':'document'}])
    assert.equal((await send(pageURL,path,body,headers)).status,404);
  const saved=await send(pageURL,path,body);
  assert.equal(saved.status,200);
  assert.match(saved.text,/Isolated content/);
  assert.equal(saved.headers['set-cookie'],undefined);
  assert.equal(saved.headers['access-control-allow-origin'],publicURL);
  assert.equal(saved.headers['cache-control'],'no-store');
  assert.match(saved.headers['content-security-policy'],/sandbox allow-scripts;.*connect-src 'none'/);
});

test('simultaneous boards, versions, uploads, live connections and rolling request windows',async t=>{
  const {db,api,http,signup,create,add,upload,servers}=await setup(t);
  const p=await signup(2);
  const boards=await many(32,i=>create(p,i));
  split(boards,19,409,/20 boards/); // the private sample takes one board and eleven versions
  const ids=boards.filter(b=>b.id).map(b=>b.id);
  split(await many(215,i=>add(p,ids[i%ids.length],[{kind:'text',text:'hi'}],i)),189,409,/200 versions/);
  const live=await many(24,i=>http(p,'boards/'+ids[i%ids.length]+'/stream',undefined,i));
  try {
    assert.equal(live.filter(r=>r.ok).length,20);
    for (const r of live.filter(r=>!r.ok)) {
      assert.equal(r.status,429);
      assert.match((await r.json()).error,/20 live/);
    }
  } finally {await Promise.all(live.filter(r=>r.ok).map(r=>r.body.cancel()));}
  const expire=()=>db.exec('UPDATE hits SET at=at-61000');
  expire();
  split(await many(72,i=>upload(p,ids[i%ids.length],'ok.txt','abc',i)),60,429,/60 files/);
  db.exec('UPDATE transfers SET at=at-3600001');
  assert.equal((await upload(p,ids[0],'new.csv','a,b')).status,200);
  expire();
  const warning=/^Too many requests\. Wait a minute and try again\.$/;
  split(await many(310,i=>api({...p,ip:'198.51.100.'+(i%4)},'info',undefined,0,i)),300,429,warning);
  expire();
  const other=await signup(3);
  expire();
  split(await many(310,i=>api({...((i%2)?p:other),ip:p.ip},'info',undefined,0,i)),300,429,warning);
  const navigation=await fetch(servers[0].baseURL+'/api/auth/google/callback',{
    headers:{'x-client':p.ip,'sec-fetch-dest':'document'}});
  assert.equal(navigation.status,429);
  assert.match(await navigation.text(),/role="alert">Too many requests/);
  for (const path of ['/','/team.js','/styles.css']) {
    const asset=await fetch(servers[0].baseURL+path,{headers:{'x-client':p.ip}});
    assert.equal(asset.status,200);
    assert.ok((await asset.text()).length);
  }
});

test('file content, individual and combined bytes include history and unsaved uploads',async t=>{
  const {db,signup,create,add,upload,api}=await setup(t);
  const p=await signup(4), {id}=await create(p);
  for (const name of ['x.png','x.jpg','x.mp4','x.wav','x.pdf','x.zip','x.exe'])
    assert.equal((await upload(p,id,name,'ordinary text')).status,415);
  assert.equal((await upload(p,id,'x.txt',Buffer.from([0,1]))).status,415);
  for (const name of ['ok.js','ok.csv','ok.html','ok.txt']) assert.equal((await upload(p,id,name,'sample')).status,200);
  assert.equal((await add(p,id,[{kind:'link',url:'https://example.org'}])).status,400);
  await api(p,'boards/'+id+'/files?name=x.txt&path=../x.txt',Buffer.from('hello'),400);
  const big=Buffer.alloc(10*MB+1,65);
  split(await many(4,i=>upload(p,id,'large.txt',big,i)),0,413,/10 MB/);
  for (let i=0;i<9;i++) assert.equal((await upload(p,id,'large.txt',big.subarray(1),i)).status,200);
  const usage=()=>db.prepare('SELECT sum(bytes) bytes FROM usage').get().bytes;
  const remaining=100*MB-usage();
  split(await many(6,i=>upload(p,id,'last.txt',big.subarray(0,Math.floor(remaining/3)),i)),3,413,/100 MB/);
  assert.ok(usage()<=100*MB);
  split(await many(4,i=>add(p,id,[{kind:'text',text:'more'}],i)),0,413,/100 MB/);
});

test('demo routes, reports, operator, offline pages, removal, blocking and permanent erasure',async t=>{
  const {data,db,http,api,admin,create,upload,add,erase,signup,servers}=await setup(t);
  const a=await signup(5), b=await signup(6), c=await signup(7);
  const {id}=await create(a), other=await create(b), board='boards/'+id;
  const secret='privateOrchid985';
  const item=await upload(a,id,'index.html','<h1>'+secret+'</h1>');
  const version=(await add(a,id,[item])).made;
  await api(a,board+'/act',{op:'request.add',args:{from:[version],instructions:secret,type:'branch',count:1}});
  const report={reason:secret,board:id,version};
  const publicReport={reason:'page concern',url:servers[0].baseURL+'/#/b/test'};
  const ticket=()=>api(a,board+'/ticket',{file:item.file,versionId:report.version});
  const page=({url,proof})=>fetch(url+'?online=1',{method:'POST',headers:{origin:servers[0].baseURL},body:new URLSearchParams({proof})});
  const first=await ticket();
  assert.equal((await fetch(first.url)).status,404);
  assert.equal((await page({...first,proof:'wrong'})).status,404);
  const response=await page(first);
  assert.equal(response.status,200);
  const policy=response.headers.get('content-security-policy');
  assert.match(policy,/sandbox allow-scripts;/);
  for (const key of ['connect','frame']) assert.ok(policy.includes(key+"-src 'none'"));
  assert.ok(policy.includes("form-action 'none'"));
  assert.doesNotMatch(policy,/allow-popups|allow-top-navigation|allow-forms|https:/);
  assert.ok((await response.text()).includes(secret));
  const zip=await http(a,board+'/download');
  assert.equal(zip.status,200);
  const bytes=Buffer.from(await zip.arrayBuffer());
  assert.equal(bytes.readUInt32LE(),0x04034b50);
  assert.ok(bytes.includes(secret)&&bytes.includes('index.html'));
  const copy=join(data,'..','board.zip');
  await writeFile(copy,bytes,{flag:'wx'});
  const verify=spawnSync('python',['-c','import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None and "board.json" in z.namelist()',copy],
    {windowsHide:true,stdio:'inherit'});
  assert.equal(verify.status,0);
  await api(b,board+'/ticket',{file:item.file},404);
  await api(b,'report',report,403);
  split(await many(15,i=>api(a,'report',report,0,i)),10,429,/10 reports/);
  split(await many(11,i=>api(anon,'report',publicReport,0,i)),5,429,/5 reports/);
  assert.equal(admin('reports').length,15);
  const detail=admin('show','1');
  assert.equal(detail.reason,secret);
  assert.equal(detail.email,a.email);
  assert.equal(admin('people').people,3);
  await api(a,'auth/waitlist',{email:a.email,consent:true});
  assert.ok(admin('waiting').includes(a.email));
  admin('block',c.email);
  for (const [method,path] of demoRoutes) for (const p of [anon,c,b,a]) {
    const route=path.slice(4).replace(':board',id);
    if (path==='health') {
      const r=await fetch(servers[0].baseURL+'/health',{headers:{cookie:p.cookie||''}});
      assert.equal(r.status,200);
      assert.equal(await r.text(),'ok');
    } else if (route==='auth/google'||route==='auth/google/callback') {
      assert.equal((await http(p,route,method==='POST'?{}:undefined)).status,404);
    } else if (route==='report') await api(p,route,{},400);
    else if (route==='account') await api(p,route,{email:'wrong'},[a,b].includes(p)?400:404,0,method);
    else if (route==='auth/waitlist') await api(p,route,{email:b.email,consent:true});
    else if (route===board+'/download') assert.equal((await http(p,route)).status,p===a?200:404);
    else if (path==='terms.html'||path==='privacy.html') {
      const response=await fetch(servers[0].baseURL+'/'+path,{headers:{cookie:p.cookie||''}});
      assert.equal(response.status,200);
      assert.match(await response.text(),/Draft\. A lawyer needs to check this/);
    } else assert.fail(path);
    const denied=await fetch(first.url,{method:'POST',headers:{origin:servers[0].baseURL,cookie:p.cookie||''},body:'proof=not-issued'});
    assert.equal(denied.status,404);
  }
  async function revoke(action,access) {
    const issued=await ticket();
    const live=await http(a,board+'/stream',undefined,1);
    assert.equal(live.status,200);
    const reader=live.body.getReader();
    await reader.read();
    const ended=reader.read();
    const start=Date.now();
    await action();
    assert.equal((await page(issued)).status,404);
    await api(a,board+'/ticket',{renew:issued.renew},404);
    const read=await api(a,board,undefined,access);
    assert.ok(!JSON.stringify(read).includes(secret));
    assert.ok((await ended).done);
    assert.ok(Date.now()-start<1000);
  }
  // Use a separate version for each action.
  const next=await upload(a,id,'next.html','<h1>next</h1>');
  const second=await add(a,id,[next]);
  await revoke(()=>admin('remove',id,version),200);
  assert.equal((await api(a,board)).board.versions[0].title,'Removed by the demo');
  Object.assign(item,next);
  report.version=second.made;
  const live=await http(b,'boards/'+other.id+'/stream');
  const reader=live.body.getReader();
  await reader.read();
  const file=await upload(b,other.id,'b.txt','another person');
  const saved=await add(b,other.id,[file]);
  const old=await api(b,'boards/'+other.id+'/ticket',{file:file.file,versionId:saved.made});
  const start=Date.now();
  admin('block',b.email);
  while (!(await reader.read()).done) {}
  assert.equal((await page(old)).status,404);
  await api(b,'info',undefined,404);
  assert.ok(Date.now()-start<1000);
  admin('unblock',b.email);
  await api(b,'info',undefined,404);
  const otherPath=join(data,'boards',other.id,'events.jsonl');
  const before=await readFile(otherPath);
  await erase(a,400,'incorrect@example.org');
  const third=await create(a);
  admin('remove',third.id);
  assert.equal((await api(a,'boards/'+third.id,undefined,410)).error,'Removed by the demo');
  await revoke(()=>erase(a),404);
  assert.deepEqual(await readFile(otherPath),before);
  assert.equal(db.prepare('SELECT confirmed FROM demo').get().confirmed,3);
  assert.ok(db.prepare('SELECT count(*) n FROM audit').get().n>=9);
  for (const f of await readdir(data,{recursive:true,withFileTypes:true})) if (f.isFile()) {
    const bytes=await readFile(join(f.parentPath,f.name));
    for (const word of [a.name,a.email,secret,a.id]) assert.ok(!bytes.includes(word),f.name+' retained '+word);
  }
});

test('deletion checks real folders, creator and access rows before touching anything',async t=>{
  const {data,db,signup,create,erase,api}=await setup(t);
  const a=await signup(8),b=await signup(9);
  const mine=await create(a),other=await create(b);
  const dir=join(data,'boards',mine.id),outside=join(data,'boards',other.id);
  const sentinel=join(outside,'keep.txt');
  await writeFile(sentinel,'unchanged');
  const change = db.prepare('UPDATE access SET board=? WHERE person=? AND board=?');
  change.run('../outbox',a.id,mine.id);
  await erase(a,404);
  change.run(other.id,a.id,'../outbox');
  await erase(a,404);
  change.run(mine.id,a.id,other.id);
  await symlink(outside,join(dir,'linked'),'junction');
  await erase(a,409);
  assert.equal(await readFile(sentinel,'utf8'),'unchanged');
  assert.equal((await api(b,'boards/'+other.id)).board.id,other.id);
  assert.equal((await api(a,'boards/'+mine.id)).board.id,mine.id);
});

test('a stranger cannot lock someone out, cancel their code, or fill the waiting list', async t => {
  const {db,http,signup}=await setup(t);
  const send='auth/email-otp/send-verification-otp', confirm='auth/sign-in/email-otp';
  const victim=await signup(1), out=join(db.prepare('PRAGMA database_list').get().file,'..','outbox');
  const mail=async()=>Promise.all((await readdir(out)).map(async f=>JSON.parse(await readFile(join(out,f)))));
  const before=new Set((await mail()).map(m=>m.otp)), ask={email:victim.email,name:'Back again',terms:true};
  assert.equal((await http(victim,send,ask)).status,200);
  const mine=(await mail()).find(m=>!before.has(m.otp));
  assert.match(mine.otp,/^\d{8}$/);
  // From elsewhere: ask for codes in their name, then guess wrong until paused.
  const stranger={ip:'198.51.100.7'};
  const results=[];
  for (let i=0;i<2;i++) results.push((await http(stranger,send,ask)).status);
  for (let i=0;i<5;i++) results.push((await http(stranger,confirm,{email:victim.email,otp:'00000000'})).status);
  assert.deepEqual(results,[200,200,401,401,401,429,429]);
  assert.equal((await http(stranger,confirm,mine)).status,429);
  // The owner of the address signs in with the code they already had, and can still ask for another.
  assert.equal((await http(victim,confirm,mine)).status,200);
  assert.equal((await http(victim,send,ask)).status,200);
  // A code only works for the visitor who asked for it.
  const codes=new Set((await mail()).map(m=>m.otp));
  assert.equal((await http(victim,send,ask)).status,200);
  const next=(await mail()).find(m=>!codes.has(m.otp));
  assert.equal((await http({ip:'198.51.100.8'},confirm,next)).status,401);
  // Nobody's inbox can be flooded, even from many places.
  let sent=0;
  for (let i=0;i<40;i++) sent+=(await http({ip:'203.0.113.'+i},send,{...ask,email:'quiet@example.org'})).status===200;
  assert.equal(sent,30);
  const join5=[];
  for (let i=0;i<8;i++) join5.push((await http(stranger,'auth/waitlist',{email:'queue'+i+'@example.org',consent:true})).status);
  assert.equal(join5.filter(s=>s===200).length,5);
  const add=db.prepare('INSERT OR IGNORE INTO waiting VALUES(?,?,1)');
  db.exec('BEGIN');
  for (let i=0;i<5000;i++) add.run('row'+i+'@example.org','row'+i+'@example.org');
  db.exec('COMMIT');
  assert.equal((await http({ip:'198.51.100.9'},'auth/waitlist',{email:'late@example.org',consent:true})).status,409);
});
