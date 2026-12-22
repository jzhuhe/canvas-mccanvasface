import { validateHeaderName } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { NAME } from '../app/config.js';
import { activeEvents } from '../app/core.js';
import { createLibrary, fail } from '../lib/library.mjs';
import { createFolder } from '../lib/saves/folder.mjs';
import { createAI } from '../lib/ai/service.mjs';
import { createSpend } from '../lib/spend.mjs';
import { httpServer, json, matchRoute, readAction, routes } from '../server.mjs';
import { demoFolder, removed } from './storage.mjs';
import { download } from './download.mjs';
import { busy } from './ledger.mjs';
import { demoStore } from './demo.mjs';
import { accounts, emailOf } from './accounts.mjs';
import { affected, checkChange, clean, denied, may, missing, project, roles } from './boards.mjs';
import { pages, sharedPort, token } from './pages.mjs';

const shared = JSON.parse(await readFile(new URL('../docs/demo-files.json', import.meta.url), 'utf8'));
const assets = new Set(['index.html', 'team.js', 'tickets.js', 'store-http.js',
  ...shared.filter(file => !['sample.js', 'store-memory.js'].includes(file))]);

const extra = [
  ['POST', 'api/auth/email-otp/send-verification-otp', 'public'],
  ['POST', 'api/auth/sign-in/email-otp', 'public'],
  ['POST', 'api/auth/sign-out', 'account'],
  ['GET', 'api/people', 'people'],
  ['POST', 'api/people', 'people'],
  ['PUT', 'api/people/:email', 'people'],
  ['DELETE', 'api/people/:email', 'people'],
  ['DELETE', 'api/boards/:board', 'archive'],
  ['GET', 'api/boards/:board/looking', 'read'],
  ['GET', 'api/boards/:board/access', 'share'],
  ['PUT', 'api/boards/:board/access', 'share'],
  ['GET', 'api/boards/:board/manifest', 'manifest'],
  ['POST', 'api/boards/:board/ticket', 'ticket'],
  ['POST', 'api/boards/:board/preview', 'preview'],
];
export const demoRoutes = [['GET','health','public'], ['POST','api/auth/google','public'],
  ['GET','api/auth/google/callback','public'], ['POST', 'api/auth/waitlist', 'public'], ['POST','api/report','public'],
  ['DELETE','api/account','account'], ['GET','api/boards/:board/download','read'],
  ['GET','terms.html','app'], ['GET','privacy.html','app']];
export const teamRoutes = [...extra, ...routes];

async function listen(server, port, host) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const { address, port: bound } = server.address();
  return 'http://' + (address.includes(':') ? '[' + address + ']' : address) + ':' + bound;
}

function publicOrigin(value) {
  if (value === undefined) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value.replace(/\/$/, ''))
    fail('Use an HTTPS address without a path.');
  return url.origin;
}

function demoLinks(env) {
  const links = new URLSearchParams();
  function add(name, value) {
    if (!URL.canParse(value) || new URL(value).protocol !== 'https:') fail('Use HTTPS for demo links.');
    links.set(name, value);
  }
  add('repo', env.STUDIO_DEMO_REPO_URL || 'https://github.com/jzhuhe/canvas-mccanvasface');
  if (env.STUDIO_DEMO_CONTACT_URL) add('contact', env.STUDIO_DEMO_CONTACT_URL);
  return links;
}

export async function startTeam({ data, owner, demo, host = process.env.STUDIO_DEMO_HOST ?? '127.0.0.1',
  port = 0, samePort = false, pagePort = 0, ttl = 60000 } = {}) {
  const key = process.env.STUDIO_DEMO_KEY, resendKey = process.env.STUDIO_DEMO_RESEND_KEY;
  const googleId = process.env.STUDIO_DEMO_GOOGLE_ID, googleSecret = process.env.STUDIO_DEMO_GOOGLE_SECRET;
  delete process.env.STUDIO_DEMO_GOOGLE_ID;
  delete process.env.STUDIO_DEMO_GOOGLE_SECRET;
  delete process.env.STUDIO_DEMO_KEY;
  delete process.env.STUDIO_DEMO_RESEND_KEY;
  if (demo) {
    const env = process.env;
    demo = { publicURL:env.STUDIO_DEMO_PUBLIC_URL, pageURL:env.STUDIO_DEMO_PAGE_URL,
      proxyHeader:env.STUDIO_DEMO_PROXY_HEADER, ...demo, key, resendKey, googleId, googleSecret, links:demoLinks(env) };
    if (demo.proxyHeader) validateHeaderName(demo.proxyHeader);
  }
  if (!data) fail('Choose a separate team folder with --data.');
  if (!demo) process.env.STUDIO_AI_FAKE = '1';
  const publicURL = publicOrigin(demo?.publicURL);
  const pageURL = publicOrigin(demo?.pageURL);
  if (samePort && !pageURL || !!publicURL !== !!pageURL || publicURL && new URL(publicURL).hostname.replace(/\.$/,'') === new URL(pageURL).hostname.replace(/\.$/,''))
    fail('Use separate HTTPS addresses for the demo and saved pages.');
  if (host !== '127.0.0.1' && (!host || !demo || !publicURL || !demo.proxyHeader))
    fail('Public binding requires demo mode, separate HTTPS addresses and a proxy header.');
  const app = httpServer(who, publicURL, busy, demo && (() => ready));
  let store, site, ready = false;
  const server = samePort ? sharedPort(app, pageURL, () => ready && site) : app;
  const listenURL = await listen(server, port, host);
  const baseURL = publicURL ?? listenURL;
  let pageListenURL;
  try {
    store = demo ? await demoStore(data, demo, baseURL) : await accounts(data, baseURL, owner);
    site = pages(store.db, Math.max(1, Math.min(60000, ttl)), baseURL, pageURL, demo && store);
    pageListenURL = samePort ? listenURL : await listen(site.server, pagePort, host);
  } catch (error) {
    server.close();
    store?.close();
    throw error;
  }
  const { db, auth } = store;
  const folder = createFolder(store.root || join(data, 'boards'));
  const removedCount = board => db.prepare('SELECT count(*) n FROM removals WHERE board=?').get(board).n;
  const sessions = new Map(), previews = new Map();

  function boardFor(user, id) {
    if (id && db.prepare('SELECT 1 FROM archived WHERE board=?').get(id)) return { role: 'none' };
    if (!id || user.role === 'owner') return { role: user.role };
    const override = db.prepare('SELECT role FROM access WHERE board=? AND person=?').get(id, user.id);
    if (demo) return { role: override?.role === 'edit' && db.prepare('SELECT 1 FROM usage WHERE board=? AND person=?').get(id,user.id) ? 'edit' : 'none' };
    const prefs = db.prepare('SELECT * FROM prefs WHERE board=?').get(id);
    return { role: override?.role ?? (prefs?.private !== 0 ? 'none' : user.role), notes: !!prefs?.notes };
  }

  function revoke(user, session, board) {
    for (const [key, state] of sessions) {
      if (user && state.user !== user || session && key !== session) continue;
      if (board) {
        state.epochs.set(board, (state.epochs.get(board) || 0) + 1);
        state.listEpoch++;
      } else sessions.delete(key);
      for (const [stream, id] of state.streams) if (!board || board === id) stream.end();
      for (const [slot, task] of state.active) if (!board || slot.startsWith(board + '/')) task.controller.abort();
    }
  }

  const spend = user => createSpend(join(data, 'spending', user));
  async function identify(req, board, listing) {
    const headers = new Headers({ cookie: req.headers.cookie || '' });
    const current = await auth.api.getSession({ headers });
    if (!current) missing();
    const { session } = current;
    const user = store.lookup(current.user.email);
    if (!user || user.id !== session.userId || !may(user, 'account')) missing();
    if (!sessions.has(session.id)) sessions.set(session.id, { user: user.id, active: new Map(), streams: new Map(), epochs: new Map(), listEpoch: 0 });
    const state = sessions.get(session.id);
    const epoch = state.epochs.get(board), listEpoch = state.listEpoch;
    const generation = demo && board && removedCount(board);
    const verify = () => {
      if (demo && (store.blocked(user.id) || board && generation !== removedCount(board))) missing();
      if (epoch !== state.epochs.get(board) || listing && listEpoch !== state.listEpoch) missing();
      if (sessions.get(session.id) !== state || +new Date(session.expiresAt) <= Date.now() ||
          !db.prepare('SELECT 1 FROM session WHERE id=? AND userId=?').get(session.id, user.id) ||
          store.lookup(user.email)?.role !== user.role) missing();
    };
    const allows = (op, id) => may(user, op, boardFor(user, id));
    function allowsWrite(id, op) {
      verify();
      if (!allows(op, id)) denied();
    }
    function owns(events, requestId) {
      return activeEvents(events).some(e => e.op === 'request.add' && e.args.id === requestId && e.actor === user.id);
    }
    function job(id, events, requestId, action) {
      if (!['stop', 'fail'].includes(action)) allowsWrite(id, 'request');
      if (!owns(events, requestId)) fail('Only the person who asked can run or stop this request.', 403);
    }
    const person = {
      ...user, demo: !!demo,
      guardResponse(res) {
        if (res.destroyed) missing();
        const timer=setInterval(()=>{
          try { verify(); } catch { res.destroy(); }
        },200);
        res.once('close',()=>clearInterval(timer));
      },
      boardRole: id => boardFor(user, id).role, allows, allowsWrite, verify, job,
      created(id) {
        if (!demo && user.role !== 'owner') db.prepare('INSERT INTO access VALUES(?,?,?)').run(id, user.id, 'edit');
      },
      info: () => ({ mode: 'team', ...user, ...(demo && { demo: true,
        sample: db.prepare(`SELECT board FROM usage WHERE person=? AND board LIKE 'sample-%'
          AND board NOT IN (SELECT board FROM removals WHERE version='')`).get(user.id)?.board }) }),
      notes: id => boardFor(user, id).notes || allows('note.add', id),
      project: (...args) => project(person, ...args),
      ticketView: (...args) => project({ ...person, forTicket: true }, ...args),
      clean(...args) {
        const result=clean(person,...args);
        if (demo && args[1]==='version.add') {
          const available=new Set(site.manifest(args[0],user.id).map(f=>f.file));
          for (const item of result.items) {
            if (item.kind==='link'||item.url!=null||(!item.file && (item.kind!=='text'||typeof item.text!=='string'||item.text.includes('\0'))))
              fail('Add a supported file or plain text.');
            if (item.file && !available.has(item.file)) missing();
          }
        }
        return result;
      },
      check: (...args) => checkChange(person, ...args),
      uploaded(id, item, path) {
        allowsWrite(id, 'upload');
        if (!demo) site.uploaded(id, item, user.id, path);
      },
      files: (id, item, include) => site.files(id, item, include, user.id),
      confirm(id, a, revision) {
        const proof = previews.get(a.confirm);
        if (!proof || proof.session !== session.id || proof.id !== id || proof.to !== a.to || proof.revision !== revision)
          fail('Check whose work would be hidden first.', 409);
        previews.delete(a.confirm);
      },
      watch(id, res) {
        allowsWrite(id, 'live');
        if (demo) store.watch(person,res);
        state.streams.set(res, id);
        res.once('close', () => state.streams.delete(res));
      },
    };
    const lib = createLibrary(demo ? demoFolder(db,folder,person,store.root,site) : folder, person);
    if (demo) {
      const list = lib.listBoards;
      lib.listBoards = async () => [...await list(), ...db.prepare("SELECT board id FROM removals JOIN usage USING(board) WHERE person=? AND version=''").all(user.id)
        .map(({id})=>({id,title:removed,removed:true}))];
    }
    const billing = demo ? store.ai(user.id) : { keys: store.keys.forPerson(user.id, verify), spend: spend(user.id) };
    const ai = await createAI(lib, undefined, { ...billing, check: job, owns, active: state.active });
    verify();
    return { user, person, lib, ai, session, headers };
  }

  async function manage(method, email, body) {
    if (method === 'GET') {
      const people = db.prepare('SELECT * FROM people').all();
      return Promise.all(people.map(async ({ id, email, name, role }) =>
        ({ email, name, role, limit: (await spend(id).status()).limit })));
    }
    if (method === 'POST') return store.invite(body);
    const target = store.lookup(emailOf(email));
    if (!target || target.role === 'owner') denied();
    const role = method === 'DELETE' ? 'none' : body.role;
    if (!['none','view','comment','edit'].includes(role)) denied();
    db.prepare('UPDATE people SET role=? WHERE id=?').run(role, target.id);
    // Lowering a team role must not remove a narrower restriction on a private board.
    for (const row of db.prepare('SELECT board,role FROM access WHERE person=?').all(target.id)) {
      if (roles.indexOf(row.role) > roles.indexOf(role))
        db.prepare('UPDATE access SET role=? WHERE board=? AND person=?').run(role, row.board, target.id);
    }
    revoke(target.id);
    if (role === 'none') await (await auth.$context).internalAdapter.deleteUserSessions(target.id);
    return { role };
  }

  function share(id, body) {
    for (const prop of ['notes','private']) if (prop in body && typeof body[prop] !== 'boolean') fail('Choose on or off.');
    if (body.email) {
      const target = store.lookup(emailOf(body.email));
      if (!target || target.role === 'owner' || !['none', ...roles, null].includes(body.role)) denied();
      db.prepare('INSERT OR REPLACE INTO access VALUES(?,?,?)').run(id, target.id, body.role);
      revoke(target.id, null, id);
    }
    if ('notes' in body || 'private' in body) {
      const old = db.prepare('SELECT * FROM prefs WHERE board=?').get(id);
      db.prepare('INSERT OR REPLACE INTO prefs VALUES(?,?,?)').run(id, +(body.notes ?? old?.notes ?? false),
        +(body.private ?? old?.private ?? true));
      revoke(null, null, id);
    }
    return { success: true };
  }

  async function who(req, res, parts, query, common) {
    const { method, headers } = req;
    if (!ready) fail('Server is stopping.', 503);
    if (headers.host !== new URL(baseURL).host ||
        publicURL && headers.origin && headers.origin !== publicURL) denied();
    const custom = matchRoute(extra, method, parts) || (demo && matchRoute(demoRoutes, method, parts));
    if ((custom || common)?.[2] === 'app' && may(null, 'app')) {
      const file = parts.join('/');
      if (demo && ['terms.html','privacy.html'].includes(file)) {
        res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
        const setting = file==='terms.html'?'STUDIO_DEMO_TERMS_URL':'STUDIO_DEMO_PRIVACY_URL';
        const url = process.env[setting];
        if (url) {
          if (new URL(url).protocol!=='https:') fail('Choose an HTTPS address.');
          res.writeHead(302,{Location:url}).end();
          return;
        }
        return {appOnly:true};
      }
      if (!assets.has(file) && !(demo && shared.includes(file))) missing();
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; frame-src " + site.address());
      if (file !== 'index.html') {
        if (demo) res.setHeader('Cache-Control','public, max-age=60, must-revalidate');
        return { appOnly: true };
      }
      const html = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const settings = demo ? '?demo' + (store.resend ? '&email' : '') + (store.google ? '&google' : '') +
        (store.full() ? '&full' : '') + '&' + demo.links : '';
      res.end(html.replace(/<script type="module">[\s\S]*?<\/script>/, '<script type="module" src="./team.js' + settings + '"></script>'));
      return;
    }
    if (demo) store.hit(req);
    if (demo && custom?.[1].startsWith('api/auth/google')) {
      if (!store.google) missing();
      // The provider redirects the browser here from a different site.
      if (method === 'GET') return store.googleCallback(new URLSearchParams(query), res, req);
    }
    if (headers.origin && headers.origin !== baseURL ||
        headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin' ||
        method !== 'GET' && headers.origin !== baseURL) denied();
    const rule = custom || common;
    if (!rule) missing();
    const [, path, action] = rule;
    const [, resource, id] = parts;
    const body = () => readAction(req, 16384);
    if (demo && path==='api/report') {
      const input = await body();
      if (!input.board && !input.version) {
        const signed=auth.api.getSession({headers:new Headers({cookie:headers.cookie||''})});
        if (signed) fail('Choose the version you want to report.');
        return json(res,store.report(req,input));
      }
      if (typeof input.board!=='string'||!input.board) missing();
      const {person,lib} = await identify(req,input.board);
      person.allowsWrite(input.board,'read');
      const data = await lib.load(input.board);
      person.verify();
      if (!activeEvents(data.events).some(e=>e.op==='version.add' && e.args.id===input.version)) missing();
      return json(res,store.report(req,input,person));
    }
    if (path === 'health') missing();
    if (may(null, action)) return json(res, await store.login(path, await body(), res, req));
    if (demo && (['people','share','limit','key'].includes(action) || path.endsWith('/looking'))) missing();
    const board = path.includes(':board') && !(id === 'new' && action === 'act') ? id : null;
    const context = await identify(req, board, path === 'api/boards');
    const { user, person, session, lib } = context;
    if (board) {
      if (!person.allows('read', board)) missing();
      if (demo && db.prepare("SELECT 1 FROM removals WHERE board=? AND version=''").get(board)) fail(removed,410);
      await lib.sizes(board);
    }
    person.verify();
    if (!person.allows(action, board)) {
      if (['app', 'localPhoto', 'localFile'].includes(action)) missing();
      denied();
    }
    if (demo && path==='api/account') {
      const input=await body();
      person.verify();
      const result=await store.erase(user,input.email,async()=>{
        const tasks=[...sessions.values()].filter(s=>s.user===user.id).flatMap(s=>[...s.active.values()]);
        revoke(user.id);
        await Promise.allSettled(tasks.map(t=>t.result));
      });
      const response=auth.api.signOut({headers:context.headers});
      res.setHeader('Set-Cookie',response.headers.getSetCookie());
      return json(res,result);
    }
    if (demo && path.endsWith('/download')) return download(res,context,id);
    if (resource === 'auth') {
      const response = await auth.api.signOut({ headers: context.headers, asResponse: true });
      revoke(user.id, session.id);
      res.setHeader('Set-Cookie', response.headers.getSetCookie());
      return json(res, { success: true });
    }
    if (custom || action === 'limit') {
      const input = ['POST','PUT'].includes(method) ? await body() : {};
      person.verify();
      if (action === 'people') {
        const result = await manage(method, id, input);
        person.verify();
        return json(res, result);
      }
      if (action === 'archive') {
        db.prepare('INSERT INTO archived VALUES(?,?,?)').run(id, user.id, new Date().toISOString());
        revoke(null, null, id);
        return json(res, { archived: true });
      }
      if (action === 'share' && method === 'GET') {
        const people = db.prepare("SELECT * FROM people WHERE role != 'none'").all();
        return json(res, people.map(p => ({ email: p.email, name: p.name, role: boardFor(p, id).role,
          fixed: p.role === 'owner' || p.id === user.id })));
      }
      if (action === 'share') return json(res, share(id, input));
      if (action === 'limit') {
        const target = store.lookup(emailOf(input.email));
        if (!target) missing();
        return json(res, await spend(target.id).setLimit(input.limit));
      }
      if (path.endsWith('/looking')) {
        const names = new Set();
        if (person.notes(id)) for (const state of sessions.values()) {
          if (![...state.streams.values()].includes(id)) continue;
          const p = db.prepare('SELECT * FROM people WHERE id=?').get(state.user);
          if (may(p, 'read', boardFor(p, id))) names.add(p.name);
        }
        return json(res, [...names]);
      }
      if (action === 'manifest') return json(res, site.manifest(id, user.id));
      if (action === 'ticket') return json(res, await site.issue(context, id, input));
      if (action === 'preview') {
        const { events, revision } = await lib.load(id);
        person.verify();
        const names = affected(events, input.to), confirm = token();
        previews.set(confirm, { session: session.id, id, to: input.to, revision });
        setTimeout(() => previews.delete(confirm), 120000).unref();
        return json(res, { names, revision, confirm });
      }
      missing();
    }
    return context;
  }

  ready = true;
  return { baseURL, pageURL: site.address(), ...(publicURL && { listenURL, pageListenURL }), async close() {
    ready = false;
    store.stopAI?.();
    for (const { user } of sessions.values()) revoke(user);
    await Promise.all([server, site.server].filter(s => s.listening).map(s => new Promise(resolve => s.close(resolve))));
    store.close();
  } };
}

export async function launch(args, local = {}) {
  const fields = ['host','mailLimit','data','owner','name','port','pagePort','ttl','publicURL','pageURL'];
  const { values } = parseArgs({ args, options: { samePort: { type:'boolean' }, demo: { type: 'boolean' },
    ...Object.fromEntries(fields.map(k => [k, { type: 'string' }])) } });
  if (values.demo) for (const field of fields) {
    const name = field.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
    values[field] ??= process.env['STUDIO_DEMO_' + name];
  }
  const demo = values.demo && { publicURL: values.publicURL, pageURL: values.pageURL, mailLimit: values.mailLimit, ...local };
  const team = await startTeam({ demo, samePort: values.samePort, host: values.host, data: values.data, ttl: Number(values.ttl) || 60000,
    port: Number(values.port ?? 4750), pagePort: Number(values.pagePort ?? 4751),
    owner: values.owner && { email: values.owner, name: values.name } });
  if (demo) {
    let stopping = false;
    function stop() {
      if (stopping) return;
      stopping = true;
      setTimeout(() => process.exit(1), 7500).unref();
      team.close().then(() => process.exit(0), () => process.exit(1));
    }
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }
  console.log(NAME + ' is running at ' + team.baseURL + '. Saved pages open at ' + team.pageURL);
  return team;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await launch(process.argv.slice(2));
