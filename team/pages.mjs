import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { guarded } from '../app/config.js';
import { prepared } from '../app/prepare.js';
import { serveSaved } from '../server.mjs';
import { fail, mime, segment } from '../lib/files.mjs';
import { hide } from '../lib/keys.mjs';
import { missing } from './boards.mjs';

export const pageRoutes = [['GET', 'page/:ticket/*', 'ticket'], ['GET', 'picture/:ticket/*', 'picture']];
export const demoPageRoutes = [['POST','page/:ticket/*','ticket']];
export const token = () => randomBytes(32).toString('base64url');

// Dispatch before app routing (including /health). Each handler still checks
// its own Host and Origin. Forward only to the existing ticket handler.
export function sharedPort(app, pageURL, currentSite) {
  const pageHost = new URL(pageURL).host;
  return createServer((req, res) => {
    if (req.headers.host !== pageHost) return app.emit('request', req, res);
    const site = currentSite();
    if (!site) return res.writeHead(503).end();
    site.server.emit('request', req, res);
  });
}

// A frame cannot attach its proof to relative requests. Inline only selected local resources.
async function offlinePage(lib,board,item,bytes) {
  const files=new Map();
  const html=hide(guarded(bytes));
  const pattern=/(\b(?:src|href)\s*=\s*["'])([^"'?#:]+)(["'])/gi;
  let size=Buffer.byteLength(html);
  for (const [, , name] of html.matchAll(pattern)) {
    if (files.has(name)) continue;
    const entry=item.include?.find(i=>i.name===name.replace(/^\.\//,''));
    if (!entry || entry.file===item.file || mime(entry.name)==='text/html') continue;
    const saved=await lib.openFile(board,entry.file);
    if (saved.size+size>100*1024**2) break;
    files.set(name,'data:'+mime(entry.name)+';base64,'+hide(await saved.read()).toString('base64'));
    size+=saved.size;
  }
  return html.replace(pattern,(all,start,name,end)=>{
    const url=files.get(name);
    if (!url || (size+=url.length)>200*1024**2) return all;
    return start+url+end;
  });
}

export function pages(db, ttl, parent, publicURL, demo) {
  const tickets = new Map(), renewals = new Map();
  function schedule(key, ticket) {
    const left = ticket.expires - Date.now();
    if (left > 0) return setTimeout(schedule, left, key, ticket).unref();
    tickets.delete(key);
    renewals.delete(ticket.renew);
  }
  const manifest = (board, person) => db.prepare('SELECT file,name FROM uploads WHERE board=? AND person=?' +
    (demo?' AND NOT EXISTS (SELECT 1 FROM hiddenFiles h WHERE h.board=uploads.board AND h.file=uploads.file)':'')).all(board, person);
  function uploaded(board, item, person, path) {
    const name = hide(path || item.name);
    name.split('/').forEach(segment);
    db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run(board, person, item.file, name);
  }
  function files(board, item, include, person) {
    const available = manifest(board, person);
    const main = available.find(i => i.file === item.file);
    if (!main) missing();
    if (include !== undefined && !Array.isArray(include)) fail('Choose the files to include.');
    const selected = new Set([main.file, ...(include || [])]);
    item.include = available.filter(i => selected.has(i.file));
    if (item.include.length !== selected.size || new Set(item.include.map(i => i.name)).size !== selected.size)
      fail('Choose one copy of each file.');
    item.name = main.name;
  }

  async function visible(context, board, file, action, versionId, itemId) {
    const { person, lib } = context;
    person.verify();
    if (!person.allows(action, board)) missing();
    const data = prepared(await lib.load(board), {}, { ...person, project: person.ticketView });
    for (const version of data.board.versions) {
      if (versionId && version.id !== versionId) continue;
      const item = version.items.find(i => file && i.file === file && (!itemId || itemId === i.id));
      if (item) return { item, dropped: version.status === 'dropped', versionId: version.id, itemId: item.id };
    }
    missing();
  }

  async function issue(context, board, { file, picture, versionId, itemId, renew }) {
    if (renew !== undefined) {
      const ticket = renewals.get(renew);
      if (!ticket || ticket.board !== board || ticket.context.session.id !== context.session.id ||
          ticket.expires <= Date.now()) missing();
      const selected = await visible(ticket.context, board, ticket.file, ticket.action, ticket.versionId, ticket.itemId);
      context.person.verify();
      ticket.context.person.verify();
      if (selected.dropped || ticket.expires <= Date.now()) missing();
      ticket.expires = Date.now() + ttl;
      return { expires: ticket.expires };
    }
    const action = picture ? 'picture' : 'ticket';
    const selected = await visible(context, board, file, action, versionId, itemId);
    const { item } = selected;
    if (demo && picture) missing();
    if (picture && item.kind !== 'page') missing();
    const key = token(), expires = Date.now() + ttl;
    const ticket = { context, board, file, action, expires, versionId: selected.versionId, itemId: selected.itemId,
      dropped: selected.dropped, renew: picture ? undefined : token() };
    if (demo) ticket.proof=token();
    tickets.set(key, ticket);
    if (ticket.renew) renewals.set(ticket.renew, ticket);
    schedule(key, ticket);
    const path = item.name.split('/').map(encodeURIComponent).join('/');
    return { url: address() + '/' + (picture ? 'picture' : 'page') + '/' + key + '/' + path, expires, renew: ticket.renew, ...(demo && { proof:ticket.proof }) };
  }

  const address = () => publicURL ?? 'http://127.0.0.1:' + server.address().port;
  async function handle(req, res) {
    if (demo) demo.hit(req);
    if ((demo && publicURL ? req.headers.cookie : req.headers.cookie?.includes('team-')) ||
        req.headers.host !== new URL(address()).host ||
        publicURL && req.headers.origin && ![parent, publicURL].includes(req.headers.origin)) missing();
    const [root, key, ...parts] = req.url.split('?')[0].slice(1).split('/');
    const action = (demo ? demoPageRoutes : pageRoutes).find(r => r[0]===req.method && r[1].startsWith(root + '/'))?.[2];
    const ticket = tickets.get(key);
    if (!ticket || ticket.action !== action || ticket.expires <= Date.now()) missing();
    const { context, board, file, versionId, itemId } = ticket;
    const { lib, person } = context;
    if (demo) {
      if (req.headers.origin!==parent || req.headers['sec-fetch-dest']==='document') missing();
      let body='';
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        body+=chunk;
        if (body.length>128) missing();
      }
      if (new URLSearchParams(body).get('proof')!==ticket.proof) missing();
      person.verify();
      demo.hit(null,person.id);
      person.guardResponse(res);
    }
    const { item, dropped } = await visible(context, board, file, action, versionId, itemId);
    if (dropped && !ticket.dropped) missing();
    const name = parts.map(p => segment(decodeURIComponent(p))).join('/');
    const entry = item.include?.find(i => i.name === name) || (name === item.name && item);
    if (!entry || demo && db.prepare('SELECT 1 FROM hiddenFiles WHERE board=? AND file=?').get(board,entry.file)) missing();
    let saved;
    if (action === 'picture') {
      if (entry.file !== file) missing();
      const page = await issue(context, board, { file, versionId, itemId });
      saved = await lib.openPhoto(board, file, page.url, JSON.stringify(item.include));
      if (!saved) missing();
      await visible(context, board, file, action, versionId, itemId);
    } else {
      saved = await lib.openFile(board, entry.file);
      // A script or style on its own is shown as text. One that a page brings along must work in that page.
      if (entry.file !== file) saved.type = mime(entry.name);
    }
    person.verify();
    if (ticket.expires <= Date.now()) missing();
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Access-Control-Allow-Origin', parent);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range');
    if (req.url.endsWith('?download')) res.setHeader('Content-Disposition', 'attachment');
    if (req.url.endsWith('?download') && req.headers['sec-fetch-dest']==='empty')
      return serveSaved(req, res, saved, 'download', parent);
    if (demo && saved.type==='image/svg+xml') {
      const svg=hide(await saved.read());
      person.verify();
      res.setHeader('Content-Security-Policy',`sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors ${parent}`);
      res.writeHead(200,{'Content-Type':saved.type}).end(svg);
      return;
    }
    if (demo && saved.type==='text/html') {
      const html=await offlinePage(lib,board,item,await saved.read());
      person.verify();
      res.setHeader('X-DNS-Prefetch-Control','off');
      res.setHeader('Content-Security-Policy',`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors ${parent}`);
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
      return;
    }
    await serveSaved(req, res, saved, '', parent);
  }
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    handle(req, res).catch(error => {
      req.resume();
      if (error.status===429 && !res.headersSent) return res.writeHead(429).end(error.message);
      if (res.headersSent) return res.destroy();
      res.writeHead(404).end();
    });
  });
  return { server, address, issue, manifest, uploaded, files };
}
