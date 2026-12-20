// Try the sign-up version on this computer, with a pretend AI. Nothing goes online and nothing is spent.
// Usage: node team/try-demo.mjs [folder to keep its boards in]
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startTeam } from './server.mjs';
import { ledger } from './ledger.mjs';

const data = process.argv[2] || join(homedir(), 'Canvas McCanvasFace try it');
mkdirSync(dirname(data), { recursive: true });
const looks = [['Warm', '#ff502a', '#fff4d9', 'Georgia,serif'], ['Night', '#111', '#ff502a', 'Impact,sans-serif'], ['Plain', '#f8f8f7', '#111', 'Arial,sans-serif'],
  ['Deep blue', '#123', '#ffd27a', 'Georgia,serif'], ['Green', '#1f6b4f', '#f4ffe9', 'Arial,sans-serif']];
const safe = text => String(text).replace(/[&<>"]/g, c => '&#' + c.charCodeAt() + ';').slice(0, 300);

const ai = createServer(async (req, res) => {
  if (req.url === '/models') return res.end(JSON.stringify({ data: [{ id: 'pretend-ai', max_completion_tokens: 64000, pricing: { prompt: '0.000001', completion: '0.000005' } }] }));
  let text = '';
  for await (const chunk of req) text += chunk;
  const job = JSON.parse(JSON.parse(text).messages[1].content);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = value => res.write('data: ' + JSON.stringify(value) + '\n\n');
  const say = content => send({ choices: [{ delta: { content } }] });
  say('{"results":[');
  for (let i = 0; i < job.count; i++) {
    await new Promise(done => setTimeout(done, 1500));
    const [title, back, front, font] = looks[i % looks.length];
    const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;gap:16px;padding:8vw;background:${back};color:${front};font-family:${font}}h1{margin:0;font-size:12vw;line-height:1}p{margin:0;font:18px/1.5 Arial,sans-serif}</style><h1>${title}</h1><p>You asked: ${safe(job.instructions)}</p><p>This page came from a pretend AI.</p>`;
    say((i ? ',' : '') + JSON.stringify({ title, files: [{ name: 'index.html', text: page }] }));
  }
  say(']}');
  send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
  send({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 3000 * job.count, cost: 0.04 * job.count } });
  res.end('data: [DONE]\n\n');
}).listen(0, '127.0.0.1');
await once(ai, 'listening');

// Not a real key: the pretend AI takes anything.
const key = data + '.pretend-key.txt';
if (!existsSync(key)) writeFileSync(key, 'pretend-key-for-trying');
process.env.STUDIO_DEMO_KEY_FILE = key;
const server = await startTeam({ data, port: 4760, pagePort: 4761, demo: { models: ['pretend-ai'], baseURL: 'http://127.0.0.1:' + ai.address().port, proxyHeader: '' } });
const db = new DatabaseSync(join(data, 'team.sqlite')), operator = ledger(db);
operator.setLimit(50);
operator.switch(true);
console.log('\n  Try it: ' + server.baseURL + '\n\n  Use any email, even a made-up one. Your sign-in code appears in this window.\n  The AI is pretend and nothing is online. Close this window to stop.\n');
const box = join(data, 'outbox'), seen = new Set(existsSync(box) ? readdirSync(box) : []);
setInterval(() => {
  for (const name of readdirSync(box)) if (!seen.has(name)) {
    seen.add(name);
    const { email, otp } = JSON.parse(readFileSync(join(box, name), 'utf8'));
    console.log('  Code for ' + email + ':  ' + otp);
  }
}, 300);
if (process.platform === 'win32' && !process.env.TRY_QUIET) spawn('cmd', ['/c', 'start', '', server.baseURL], { windowsHide: true, stdio: 'ignore' });
