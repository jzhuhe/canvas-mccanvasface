import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { media } from './app/media.js';
import { NAME, guarded } from './app/config.js';
import { createLibrary, fail } from './lib/library.mjs';
import { inside, mime, segment } from './lib/files.mjs';
import { prepared, saved } from './app/prepare.js';
import { createAI } from './lib/ai/service.mjs';
import { hide, hideObject, hasKeys, hideStream } from './lib/keys.mjs';

const app = fileURLToPath(new URL('./app/', import.meta.url));

export function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(hideObject(value)));
}

// A saved page runs apart from the app and cannot reach the internet unless the person allows it.
const policy = (online) => "sandbox allow-scripts; default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'" + (online ? ' https:' : '')
  + '; connect-src data: blob:' + (online ? ' https:' : '') + "; form-action 'none'; base-uri 'self'" + (online ? '' : "; frame-src 'self'");

// The rule above cannot stop a page sending itself to another address. The page around it can, so a saved page
// is always shown inside a frame: the app's own, or this one when it is opened on its own or drawn for a card.
const shell = `<!doctype html><meta charset="utf-8"><title>Saved page</title>
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
const frame = document.querySelector('iframe');
// A page that tries to leave is shown without its code instead of an error.
document.addEventListener('securitypolicyviolation', (e) => {
  if (e.effectiveDirective !== 'frame-src' || !frame.sandbox.length) return;
  frame.setAttribute('sandbox', '');
  frame.src = location.pathname + '?still';
});
frame.src = location.pathname + '?framed';
</script>`;
const shellPolicy = "default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'";

function send(res, body) {
  const bytes = Buffer.from(body);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length });
  res.end(bytes);
}

// Only the app itself can ask for a saved page with the internet on. A saved page asking for itself cannot.
export async function serveSaved(req, res, file, query, parent = "'self'") {
  const { type } = file;
  if (req.headers['sec-fetch-dest'] === 'document' && ['text/html', 'image/svg+xml', 'application/xml'].includes(type)) {
    res.setHeader('Content-Security-Policy', shellPolicy);
    return send(res, shell);
  }
  const online = query === 'online=1' && req.headers['sec-fetch-site'] === 'same-origin';
  const { view } = media({ type });
  // The sandbox disables the browser's PDF plug-in even with scripts allowed.
  const closed = `default-src 'none'; frame-ancestors ${parent}; form-action 'none'; base-uri 'none'`;
  const rules = view === 'pdf' ? closed + "; object-src 'self'"
    : ['video', 'audio'].includes(view) ? "sandbox; media-src 'self'; " + closed : policy(online);
  res.setHeader('Content-Security-Policy', rules);
  if (type === 'application/octet-stream') res.setHeader('Content-Disposition', 'attachment');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (query === 'download' && req.headers['sec-fetch-dest'] === 'empty') {
    res.setHeader('Content-Disposition', 'attachment');
    return serve(res, { ...file, type: 'application/octet-stream' }, req);
  }
  if (online || type !== 'text/html') return serve(res, file, req);
  send(res, hide(guarded(await file.read())));
}

async function serveApp(res, file) {
  const stats = await stat(file);
  if (!stats.isFile()) fail('File not found.', 404);
  return serve(res, { type: mime(file), size: stats.size, stream: () => createReadStream(file) });
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || !size || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

async function* cleanRange(stream, { start, end }) {
  let offset = 0;
  for await (const chunk of hideStream(stream())) {
    if (offset + chunk.length > start)
      yield chunk.subarray(Math.max(0, start - offset), end + 1 - offset);
    offset += chunk.length;
    if (offset > end) break;
  }
}

async function serve(res, { type, size, stream, read }, req) {
  const redact = read && hasKeys();
  if (req) res.setHeader('Accept-Ranges', 'bytes');
  if (req?.headers.range !== undefined) {
    // Slice after redaction so a boundary cannot expose part of a key.
    if (redact) {
      size = 0;
      for await (const chunk of hideStream(stream())) size += chunk.length;
    }
    const range = byteRange(req.headers.range, size);
    if (!range) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    const { start, end } = range;
    res.writeHead(206, {
      'Content-Type': type, 'Content-Length': end - start + 1,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size
    });
    return pipeline(redact ? cleanRange(stream, range) : stream(range), res);
  }
  res.writeHead(200, {
    'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''),
    ...(!redact && { 'Content-Length': size })
  });
  await pipeline(redact ? hideStream(stream()) : stream(), res);
}

// Resume from the last event delivered, even if the server was restarted.
async function stream(req, res, lib, id, after, person) {
  let sizes = await lib.sizes(id);
  let { revision } = await lib.load(id);
  let delivered = Number(req.headers['last-event-id'] ?? after ?? revision);
  person?.watch(id, res);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
  res.write(': connected\n\n');
  let timer;
  const heartbeat = setInterval(() => res.write(': ping\n\n'), person?.demo ? 60000 : 15000);
  res.on('close', () => {
    clearTimeout(timer);
    clearInterval(heartbeat);
  });
  async function poll() {
    try {
      const current = await lib.sizes(id);
      if (sizes.size !== current.size || sizes.jobSize !== current.jobSize) {
        sizes = current;
        revision = (await lib.load(id)).revision;
      }
      person?.allowsWrite(id, 'live');
      if (delivered !== revision) {
        delivered = revision;
        res.write('id: ' + delivered + '\ndata: ' + delivered + '\n\n');
      }
      if (!res.destroyed) timer = setTimeout(poll, 200);
    } catch { res.end(); }
  }
  await poll();
}

export async function readAction(req, max = 650 * 1024 ** 2) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > max) fail('This change is too large.', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch { fail('Send a valid action.'); }
}

export const routes = [
  ['GET', 'api/info', 'account'],
  ['GET', 'api/boards', 'account'],
  ['GET', 'api/boards/:board', 'read'],
  ['GET', 'api/boards/:board/history', 'history'],
  ['GET', 'api/boards/:board/at/:event', 'history'],
  ['GET', 'api/boards/:board/stream', 'live'],
  ['POST', 'api/boards/:board/act', 'act'],
  ['POST', 'api/boards/:board/files', 'upload'],
  ['GET', 'api/ai', 'account'],
  ['PUT', 'api/ai/limit', 'limit'],
  ['PUT', 'api/ai/:provider/key', 'key'],
  ['DELETE', 'api/ai/:provider/key', 'key'],
  ['POST', 'api/boards/:board/requests/estimate', 'request'],
  ['GET', 'api/boards/:board/requests/:request/estimate', 'request'],
  ...['run', 'stop', 'retry'].map(action => ['POST', 'api/boards/:board/requests/:request/' + action, 'request']),
  ['GET', 'files/:board/*', 'localFile'],
  ['GET', 'photos/:board/*', 'localPhoto'],
  ['GET', '*', 'app'],
];

export function matchRoute(table, method, parts) {
  return table.find(([verb, path]) => {
    const pattern = path.split('/');
    return verb === method && (pattern.length === parts.length || pattern.at(-1) === '*' && parts.length >= pattern.length)
      && pattern.every((key, i) => key === '*' || key.startsWith(':') || key === parts[i]);
  });
}

async function route(req, res, who, publicURL) {
  const { host, origin } = req.headers;
  const expected = publicURL ?? 'http://' + host;
  const validHost = publicURL ? host === new URL(publicURL).host : /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host);
  if (!validHost || (req.method !== 'GET' && origin !== undefined && origin !== expected))
    fail('Open this page from the local server.', 403);
  const [raw, query] = req.url.split('?', 2);
  if (!raw.startsWith('/')) fail('Invalid path.');
  const parts = raw === '/' ? ['index.html'] : raw.slice(1).split('/').map(p => segment(decodeURIComponent(p)));
  const [root, resource, id, action] = parts;
  const context = await who(req, res, parts, query, matchRoute(routes, req.method, parts));
  if (!context) return;
  const { lib, ai, person } = context;
  function reply(value) {
    person?.verify();
    json(res, value);
  }
  if (root === 'api' && (resource === 'ai' || resource === 'boards' && action === 'requests')) {
    const site = req.headers['sec-fetch-site'], dest = req.headers['sec-fetch-dest'];
    if ((site && site !== 'same-origin') || (dest && dest !== 'empty') ||
        (origin !== undefined ? origin !== expected : req.method !== 'GET' || site !== 'same-origin'))
      fail('Open this page from the app.', 403);
    const body = req.method === 'GET' ? Object.fromEntries(new URLSearchParams(query))
      : ['PUT', 'POST'].includes(req.method) && parts.at(-1) !== 'stop' ? await readAction(req, 16384) : {};
    person?.verify();
    const handle = resource === 'ai' ? ai.settings : ai.request;
    return reply(await handle(req.method, parts, body));
  }
  const since = Number(req.headers['x-studio-since']);
  if (req.method === 'GET') {
    if (root === 'files') return serveSaved(req, res, await lib.openFile(resource, parts.slice(2).join('/')), query);
    if (root === 'photos') {
      const file = parts.slice(2).join('/');
      const taken = /\.html?$/i.test(file) && await lib.openPhoto(resource, file, 'http://' + host + raw.replace('/photos/', '/files/'));
      if (!taken) fail('No picture of this page.', 404);
      return serve(res, taken);
    }
    if (root !== 'api') {
      // Nothing inside the app, and no page a saved page moves on to, may come from another address.
      // The sample boards at /?demo live in the tab, so their pages have data: and blob: addresses. Those never reach the network.
      const sample = root === 'index.html' && new URLSearchParams(query).has('demo') ? ' data: blob:' : '';
      if (!context.appOnly) res.setHeader('Content-Security-Policy', "frame-src 'self'" + sample + "; frame-ancestors 'none'");
      return serveApp(res, await inside(app, ...(root === 'app' ? parts.slice(1) : parts)));
    }
    if (resource === 'info' && !id) return reply(person ? person.info() : await lib.info());
    if (resource === 'boards') {
      if (!id) return reply(await lib.listBoards());
      if (!action) return reply(prepared(await ai.recover(id, await lib.load(id)), { since }, person));
      if (action === 'history' && parts.length === 4) return reply(prepared(await lib.load(id), { history: true }, person));
      if (action === 'at' && parts.length === 5) return reply(prepared(await lib.load(id), { at: parts[4] }, person));
      if (action === 'stream' && parts.length === 4) return stream(req, res, lib, id, new URLSearchParams(query).get('after'), person);
    }
  }
  if (req.method === 'POST' && root === 'api' && resource === 'boards' && parts.length === 4) {
    if (action === 'act') {
      const { op, args = {}, revision } = await readAction(req, person ? 8 * 1024 ** 2 : undefined);
      if (revision !== undefined && (op === 'undo' || op === 'restore')) args.revision = revision;
      return reply(saved(await lib.act(id === 'new' ? null : id, op, args, { requireRevision: true }), since, person));
    }
    if (action === 'files') {
      const params = new URLSearchParams(query);
      const item = await lib.upload(id, params.get('name'), params.get('type'), req);
      person?.uploaded(id, item, params.get('path'));
      return reply(item);
    }
  }
  fail('Page not found.', 404);
}

export function httpServer(who, publicURL, busy, healthy) {
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (healthy && req.method === 'GET' && req.url === '/health') {
      const ready = healthy();
      res.writeHead(ready ? 200 : 503, { 'Content-Type':'text/plain' }).end(ready ? 'ok' : '');
      return;
    }
    route(req, res, who, publicURL).catch(err => {
      if (res.headersSent) return res.destroy();
      req.resume();
      if (busy?.(err)) return json(res, { error: 'Try again.' }, 503);
      const missing = err.status === 404 || ['ENOENT','ENOTDIR','EISDIR'].includes(err.code);
      if (err.status === 429 && req.headers['sec-fetch-dest'] === 'document') {
        res.writeHead(429, {'Content-Type':'text/html; charset=utf-8', 'Retry-After':'60'});
        return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Too many requests</title>' +
          '<link rel="stylesheet" href="/styles.css"><main class="studio standalone"><div class="empty">' +
          '<p role="alert">Too many requests. Wait a minute and try again.</p><a href="/">Back to boards</a></div></main>');
      }
      if (req.method === 'GET' && !req.url.startsWith('/api/') && missing) {
        res.writeHead(404, {'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':"default-src 'none'; style-src 'self'; frame-ancestors 'none'"});
        return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Not found</title>' +
          '<link rel="stylesheet" href="/styles.css"><main class="studio standalone"><div class="empty"><h1>Not found</h1>' +
          '<p>We couldn’t find that page.</p><a href="/">Back to boards</a></div></main>');
      }
      if (err.user) return json(res, { error: err.message, ...(err.clash && { clash: err.clash }) }, err.status || 400);
      if (missing)
        return json(res, { error: 'Board or file not found.' }, 404);
      if (err instanceof TypeError || err instanceof URIError)
        return json(res, { error: 'Check the action and file name.' }, 400);
      console.error(hide(err.message));
      json(res, { error: 'Could not read or save the files. Check the library folder.' }, 500);
    });
  });
}

export async function startServer({ library, port = 4747, testBaseURL } = {}) {
  const lib = createLibrary(library);
  const ai = await createAI(lib, testBaseURL);
  const server = httpServer(() => ({ lib, ai }));
  for (;;) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      return server;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || port >= 65535) throw err;
      port++;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { library: { type: 'string' }, port: { type: 'string' }, open: { type: 'boolean' } } });
  const server = await startServer({ library: values.library, port: Number(values.port ?? 4747) });
  const address = 'http://127.0.0.1:' + server.address().port;
  console.log(hide(NAME + ' is running at ' + address));
  // --open shows the app in the usual browser, at the address it really got.
  if (values.open) {
    const [command, ...args] = { win32: ['cmd', '/c', 'start', '', address], darwin: ['open', address] }[process.platform] || ['xdg-open', address];
    execFile(command, args, () => {});
  }
}
