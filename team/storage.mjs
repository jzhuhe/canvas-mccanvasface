import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, parse } from 'node:path';
import { newId } from '../app/core.js';
import { sample } from '../app/sample.js';
import { media } from '../app/media.js';
import { fail, identifier, mime, segment } from '../lib/files.mjs';
import { hide } from '../lib/keys.mjs';
import { immediate } from './ledger.mjs';
import { missing } from './boards.mjs';

const MB = 1024 ** 2;
export const removed = 'Removed by the demo';

function checkFile(name, data) {
  const ext = extname(name).slice(1).toLowerCase();
  const head = data.toString('latin1',0,64);
  const text = isUtf8(data) && !data.includes(0);
  const formats = {
    png: head.startsWith('\x89PNG\r\n\x1a\n') && head.slice(12,16)==='IHDR',
    'jpg jpeg': head.startsWith('\xff\xd8\xff'),
    gif: /^GIF8[79]a/.test(head),
    webp: /^RIFF....WEBP/s.test(head),
    bmp: head.startsWith('BM'),
    'tif tiff': /^(II\x2a\0|MM\0\x2a)/.test(head),
    ico: head.startsWith('\0\0\x01\0'),
    'avif heic': /^....ftyp(avif|avis|hei[csx]|mif1)/s.test(head),
    svg: ext==='svg' && text && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*<svg[\s>]/i.test(data.toString()),
    pdf: head.startsWith('%PDF-'),
    'mp4 m4v mov m4a': head.slice(4,8)==='ftyp',
    'weba webm': head.startsWith('\x1a\x45\xdf\xa3'),
    'ogg oga ogv opus': head.startsWith('OggS'),
    wav: /^RIFF....WAVE/s.test(head),
    'mp3 aac': head.startsWith('ID3') || data[0]===255 && (data[1]&224)===224,
    flac: head.startsWith('fLaC'),
    'htm html txt md csv': text,
  };
  if (text && media({name}).view === 'code') return;
  if (!Object.entries(formats).some(([names,valid]) => valid && names.split(' ').includes(ext)))
    fail('Choose a web page, picture, video, sound, PDF, CSV, code or text file. Check that its name matches its contents.',415);
}

// Inspect every component before descending. Do not follow junctions, aliases or shared files.
function checked(path, directory) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || realpathSync.native(path) !== path ||
      !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1))
    fail('Cannot verify the demo folder. Ask the operator for help.',409);
  return stat;
}
function tree(dir, paths) {
  checked(dir,true);
  let size = 0;
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    const path = join(dir,segment(entry.name));
    if (entry.isDirectory()) size += tree(path,paths);
    else {
      size += checked(path,false).size;
      paths.push([path,false]);
    }
  }
  paths.push([dir,true]);
  return size;
}
function inspect(root, board, person, paths) {
  const dir = join(root,identifier(board));
  const bytes = tree(dir,paths);
  const events = readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  if (events[0]?.op !== 'board.create' || events[0].actor !== person || events[0].args.id !== board)
    fail('Cannot verify who owns this board.',409);
  return { bytes, versions:events.filter(e=>e.op==='version.add').length };
}

export function initStorage(db,data) {
  const root = join(data,'boards');
  if (!existsSync(root)) mkdirSync(root,{recursive:true});
  checked(root,true);
  db.exec('PRAGMA secure_delete=ON');
  immediate(db,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS usage(board TEXT PRIMARY KEY, person TEXT, bytes INTEGER, versions INTEGER, revision INTEGER);' +
      'CREATE TABLE IF NOT EXISTS transfers(person TEXT, at INTEGER)');
    for (const {board,person} of db.prepare('SELECT board,person FROM access').all()) {
      const {bytes,versions} = inspect(root,board,person,[]);
      // Reconcile an interrupted disk append on restart. Never change an existing owner.
      db.prepare(`INSERT INTO usage VALUES(?,?,?,?,0) ON CONFLICT(board) DO UPDATE SET
        bytes=excluded.bytes,versions=excluded.versions WHERE usage.person=excluded.person`).run(board,person,bytes,versions);
    }
  });
  return root;
}

export function deletionPlan(db,root,outbox,user,normalize) {
  const paths = [];
  checked(root,true);
  checked(outbox,true);
  const boards = db.prepare('SELECT board FROM usage WHERE person=?').all(user.id);
  if (boards.length !== db.prepare('SELECT count(*) n FROM access WHERE person=?').get(user.id).n) missing();
  for (const {board} of boards) {
    if (!db.prepare('SELECT 1 FROM access WHERE board=? AND person=?').get(board,user.id)) missing();
    inspect(root,board,user.id,paths);
  }
  for (const file of readdirSync(outbox)) {
    if (!file.endsWith('.json')) continue;
    const path = join(outbox,segment(file));
    checked(path,false);
    if (normalize(JSON.parse(readFileSync(path)).email).email === user.email) paths.push([path,false]);
  }
  return () => {
    for (const [path,dir] of paths) {
      checked(path,dir);
      if (dir) rmdirSync(path);
      else unlinkSync(path);
    }
  };
}

const line = row => JSON.stringify(row)+'\n';

// Called inside the account transaction. Keep card and part ids so a guest's
// selection still works, but give the board its own history, files and owner.
export function copySample(db,root,owner) {
  const id = 'sample-' + randomUUID(), dir = join(root,id);
  const events = structuredClone(sample.events);
  events[0].actor = owner;
  events[0].args.id = id;
  checked(root,true);
  mkdirSync(dir);
  mkdirSync(join(dir,'files'));
  const files = new Set(events.flatMap(event=>event.args.items || []).map(item=>item.file).filter(Boolean));
  for (const file of files) {
    const [key,name] = file.split('/').map(segment);
    const target = join(dir,'files',key);
    if (!existsSync(target)) mkdirSync(target);
    checked(target,true);
    const url = sample.files[file];
    writeFileSync(join(target,name),decodeURIComponent(url.slice(url.indexOf(',')+1)),{flag:'wx'});
    db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run(id,owner,file,name);
  }
  writeFileSync(join(dir,'events.jsonl'),events.map(line).join(''),{flag:'wx'});
  const {bytes,versions} = inspect(root,id,owner,[]);
  db.prepare('INSERT INTO usage VALUES(?,?,?,?,0)').run(id,owner,bytes,versions);
  db.prepare("INSERT INTO access VALUES(?,?,'edit')").run(id,owner);
  return id;
}

const queues = new Map();
export function demoFolder(db,folder,person,root,site) {
  const owner = person.id;
  function charge(board,bytes,versions=0) {
    const totals = db.prepare('SELECT count(*) n,sum(bytes) size,sum(versions) count FROM usage WHERE person=?').get(owner);
    if (!board && totals.n >= 20) fail('You can keep up to 20 boards.',409);
    if (totals.count + versions > 200) fail('You can save up to 200 versions across your boards.',409);
    if (totals.size + bytes > 100*MB) fail('You can store up to 100 MB across your boards.',413);
    if (board && !db.prepare('UPDATE usage SET bytes=bytes+?,versions=versions+?,revision=revision+1 WHERE board=? AND person=?')
        .run(bytes,versions,board,owner).changes) missing();
  }
  function create(event) {
    return immediate(db,()=>{
      person.verify();
      const id = identifier(event.args.id), content = line(event), bytes = Buffer.byteLength(content);
      charge(null,bytes);
      db.prepare('INSERT INTO usage VALUES(?,?,?,0,0)').run(id,owner,bytes);
      db.prepare("INSERT INTO access VALUES(?,?,'edit')").run(id,owner);
      checked(root,true);
      const dir = join(root,id);
      mkdirSync(dir);
      writeFileSync(join(dir,'events.jsonl'),content,{flag:'wx'});
      return {events:[event],jobs:Object.create(null),revision:1};
    });
  }
  async function upload(id,name,type,stream) {
    name = segment(hide(name));
    const path = hide(new URLSearchParams(stream.url?.split('?')[1]).get('path') || name);
    path.split('/').forEach(segment);
    if (basename(path)!==name || path.length>512) fail('Check the file name and folder.');
    const chunks = [];
    let size = 0;
    const check = n=>{ if (n>10*MB) fail('Choose a file up to 10 MB.',413); };
    check(Number(stream.headers['content-length']));
    for await (const chunk of stream.iterator({destroyOnReturn:false})) {
      check(size+=chunk.length);
      chunks.push(chunk);
    }
    const data = hide(Buffer.concat(chunks));
    check(data.length);
    checkFile(name,data);
    type = mime(name);
    const kind = /\.html?$/i.test(name)?'page':type.startsWith('image/')?'image':
      /\.(txt|md)$/i.test(name) && data.length<=MB?'text':'file';
    const key = randomUUID();
    const item = {id:newId('i'),name,type,kind,file:key+'/'+name,size:data.length,
      part:/^index\.html?$/i.test(name)?'Home':parse(name).name,...(kind==='text'&&{text:data.toString()})};
    return immediate(db,()=>{
      person.allowsWrite(id,'upload');
      const now = Date.now();
      db.prepare('DELETE FROM transfers WHERE at<=?').run(now-3600000);
      if (db.prepare('SELECT count(*) n FROM transfers WHERE person=?').get(owner).n>=60)
        fail('You can upload 60 files an hour. Try again later.',429);
      db.prepare('INSERT INTO transfers VALUES(?,?)').run(owner,now);
      charge(id,data.length);
      site.uploaded(id,item,owner,path);
      checked(root,true);
      const dir = join(root,identifier(id));
      checked(dir,true);
      const files = join(dir,'files');
      if (!existsSync(files)) mkdirSync(files);
      checked(files,true);
      mkdirSync(join(files,key));
      writeFileSync(join(files,key,name),data,{flag:'wx'});
      return item;
    });
  }
  // Prepare outside SQLite. Retry if another server committed between load and append.
  async function write(id,work) {
    const revision = ()=>db.prepare('SELECT revision FROM usage WHERE board=? AND person=?').get(id,owner)?.revision;
    for (;;) {
      const start = revision();
      if (start===undefined) missing();
      const data = await load(id);
      const {event,before=[],after=[]} = await work(data);
      const events = event ? line(event) : '', jobs = [...before,...after].map(line).join('');
      if (immediate(db,()=>{
        person.verify();
        if (revision()!==start) return false;
        charge(id,Buffer.byteLength(events)+Buffer.byteLength(jobs),+(event?.op==='version.add'));
        const dir = join(root,identifier(id));
        checked(root,true);
        checked(dir,true);
        function append(name,text) {
          if (!text) return;
          const path = join(dir,name);
          if (existsSync(path)) checked(path,false);
          appendFileSync(path,text);
        }
        append('events.jsonl',events);
        append('jobs.jsonl',jobs);
        return true;
      })) {
        if (event) data.events.push(event);
        for (const row of [...before,...after]) data.jobs[row.requestId]=row;
        data.revision += +!!event + before.length + after.length;
        return data;
      }
    }
  }
  async function edit(id,work) {
    const key = join(root,identifier(id));
    const next = Promise.resolve(queues.get(key)).catch(()=>{}).then(()=>write(id,work));
    queues.set(key,next);
    try { return await next; }
    finally { if (queues.get(key)===next) queues.delete(key); }
  }
  async function load(id) {
    const data = await folder.load(id);
    if (data.events[0].actor!==owner) missing();
    const hidden = new Set(db.prepare('SELECT version FROM removals WHERE board=?').all(id).map(r=>r.version));
    if (!hidden.size) return data;
    if (hidden.has('')) fail(removed,410);
    const files = new Set(db.prepare('SELECT file FROM hiddenFiles WHERE board=?').all(id).map(r=>r.file));
    for (const {op,args:a} of data.events) {
      if (op==='version.add') a.items=a.items.map(item=>{
        if (files.has(item.file)) return {kind:'text',text:removed,id:item.id};
        if (item.include) item.include=item.include.filter(i=>!files.has(i.file));
        return item;
      });
      if (op==='request.add' && a.from.some(v=>hidden.has(v))) {
        a.instructions=removed;
        a.keep=[];
        if (data.jobs[a.id]) delete data.jobs[a.id].sent;
      }
      if (!hidden.has(a.id)) continue;
      if (op==='version.add' || op==='version.edit') Object.assign(a,{title:removed,summary:'',was:removed});
      if (op==='version.add') a.items=a.items.map(i=>({kind:'text',text:removed,id:i.id}));
      if (op.startsWith('note.')) a.text=a.was=removed;
    }
    return data;
  }
  return {...folder,create,edit,load,upload,
    revisions:()=>db.prepare('SELECT board id FROM usage WHERE person=?').all(owner)};
}
