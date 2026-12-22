import { createHash, randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { initStorage, copySample, deletionPlan } from './storage.mjs';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from '../lib/files.mjs';
import { hide, hideObject, hold } from '../lib/keys.mjs';
import { createOpenRouter } from '../lib/ai/openrouter.mjs';
import { busy, heartbeat, immediate, ledger } from './ledger.mjs';
import { token } from './pages.mjs';
import { googleSignIn } from './google.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const minute = 60000;
const disposable = new Set(['mailinator.com','10minutemail.com','guerrillamail.com','yopmail.com','temp-mail.org']);

export function address(value) {
  const original = typeof value === 'string' ? value.trim() : '';
  const [local, domain] = original.toLowerCase().split('@');
  if (original.length > 254 || !/^[^@\s]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(original)
      || !local.split('+')[0].replaceAll('.', '') || disposable.has(domain)) fail('Use a permanent email address.');
  const name = local.split('+')[0];
  const email = ['gmail.com','googlemail.com'].includes(domain) ?
    name.replaceAll('.', '') + '@gmail.com' : name + '@' + domain;
  return { original, email };
}

function visitor(ip) {
  if (isIP(ip) !== 6) return ip;
  // Let URL normalize embedded dotted IPv4 and hexadecimal groups first.
  const host = new URL('http://[' + ip.split('%')[0] + ']').hostname.slice(1,-1);
  const [start,end] = host.split('::');
  const left = start ? start.split(':') : [], right = end ? end.split(':') : [];
  const groups = [...left, ...Array(8-left.length-right.length).fill('0'), ...right];
  if (groups.slice(0,6).join(':') === '0:0:0:0:0:ffff')
    return groups.slice(6).flatMap(g => [parseInt(g,16) >> 8, parseInt(g,16) & 255]).join('.');
  return groups.slice(0,4).join(':') + '::/64';
}

function mailSender(options) {
  const mode = options.mail ?? process.env.STUDIO_DEMO_MAIL ?? 'outbox';
  const limit = Number(options.mailLimit ?? process.env.STUDIO_DEMO_MAIL_LIMIT ?? 90);
  if (!Number.isInteger(limit) || limit < 1 || limit > 90) fail('Choose a daily mail limit from 1 to 90.');
  if (mode === 'outbox') return { limit, send: sendMail };
  const from = process.env.STUDIO_DEMO_FROM, key = options.resendKey;
  if (mode !== 'resend' || !key || !/^[!-~]{12,512}$/.test(key) || !from || /[\r\n]/.test(from))
    fail('Check the demo mail settings.');
  address(from);
  const url = options.resendURL ?? 'https://api.resend.com/emails';
  if (options.resendURL !== undefined && !/^http:\/\/127\.0\.0\.1:\d+\/emails$/.test(url))
    fail('Use a local mail test server.');
  return { limit, resend:true, async send(_, email, message) {
    const content = message.otp ? { subject:'Your sign-in code',
      text:'Your sign-in code is ' + message.otp + '. It lasts 10 minutes. If you did not ask for it, ignore this email.' } : message;
    const response = await fetch(url, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{ authorization:'Bearer ' + key, 'content-type':'application/json' },
      body:JSON.stringify({ from, to:[email], ...content }),
    });
    await response.body?.cancel();
    if (!response.ok) throw Error('Mail rejected');
  } };
}

function sendMail(outbox, email, message) {
  writeFileSync(join(outbox, randomUUID() + '.json'), JSON.stringify({ email, ...message }), { flag: 'wx', mode: 0o600 });
}

export async function demoStore(data, options, baseURL) {
  const path = process.env.STUDIO_DEMO_KEY_FILE;
  const mail = mailSender(options);
  const owner = process.env.STUDIO_DEMO_OWNER_EMAIL?.trim();
  if (owner) address(owner);
  const google = googleSignIn(options, baseURL);
  const key = options.key?.trim() || (path ? (await readFile(path, 'utf8')).trim() : '');
  if (key && !/^[!-~]{12,512}$/.test(key)) fail('Check the demo key.');
  // Lifetime accounts. The owner asked for $1 each and up to $200 in total, so 200 places.
  const places = Number(options.places ?? process.env.STUDIO_DEMO_PLACES ?? 200);
  if (!Number.isInteger(places) || places < 1 || places > 1000) fail('Choose from 1 to 1000 demo places.');
  const models = options.models ?? (process.env.STUDIO_DEMO_MODELS || '').split(',').map(m => m.trim()).filter(Boolean);
  if (!Array.isArray(models) || models.length > 10 || models.some(m => typeof m !== 'string' || !/^[\w./:-]+$/.test(m)))
    fail('Choose up to ten demo models.');
  const proxy = (options.proxyHeader ?? process.env.STUDIO_DEMO_PROXY_HEADER)?.toLowerCase();
  const provider = { demo: true, key, models: [...models], baseURL: options.baseURL, timeout: options.timeout };
  createOpenRouter(provider);
  const { openStore } = await import('./accounts.mjs');
  const { db, outbox, data: folder } = await openStore(data, true);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailAttempts(at INTEGER);
    CREATE TABLE IF NOT EXISTS confirmations(visitor TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY, userId TEXT, expiresAt INTEGER);
    CREATE TABLE IF NOT EXISTS codes(email TEXT, visitor TEXT, original TEXT, name TEXT, agreed INTEGER,
      digest TEXT, expires INTEGER, guesses INTEGER DEFAULT 0, PRIMARY KEY(email,visitor));
    CREATE TABLE IF NOT EXISTS waiting(email TEXT PRIMARY KEY, original TEXT, consent INTEGER);
    CREATE TABLE IF NOT EXISTS limits(scope TEXT PRIMARY KEY, until INTEGER, hits INTEGER);
    CREATE TABLE IF NOT EXISTS googleFlows(flow TEXT PRIMARY KEY, agreed INTEGER, code TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS signupNotice(id INTEGER PRIMARY KEY CHECK(id=1), lastAttempt INTEGER, pending INTEGER);
    INSERT OR IGNORE INTO signupNotice VALUES(1,0,NULL);
  `);
  const root = initStorage(db,folder);
  // Carry over 4a's network limits without keeping clear addresses.
  immediate(db,()=>{
    for (const {visitor} of db.prepare('SELECT DISTINCT visitor FROM confirmations WHERE length(visitor)<>64').all())
      db.prepare('UPDATE confirmations SET visitor=? WHERE visitor=?').run(hash(visitor),visitor);
    for (const {scope} of db.prepare("SELECT scope FROM limits WHERE scope LIKE '%/ip/%'").all()) {
      const prefix=scope.slice(0,scope.indexOf('/ip/')+4), ip=scope.slice(prefix.length);
      if (ip.length!==64) db.prepare('UPDATE OR REPLACE limits SET scope=? WHERE scope=?').run(prefix+hash(ip),scope);
    }
  });
  db.exec(`
    CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,person TEXT,visitor TEXT,board TEXT,version TEXT,url TEXT,reason TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS audit(action TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS hiddenFiles(board TEXT,file TEXT,PRIMARY KEY(board,file));
    CREATE TABLE IF NOT EXISTS removals(board TEXT,version TEXT,PRIMARY KEY(board,version));
    CREATE TABLE IF NOT EXISTS hits(scope TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS hitsAt ON hits(at);
    CREATE INDEX IF NOT EXISTS hitsScope ON hits(scope);
    CREATE TABLE IF NOT EXISTS streams(id TEXT PRIMARY KEY,person TEXT,worker TEXT);
    CREATE TABLE IF NOT EXISTS erasing(person TEXT PRIMARY KEY,worker TEXT);
  `);
  const worker = heartbeat(db);
  const ipOf = req => hash(visitor(proxy && isIP(req.headers[proxy]) ? req.headers[proxy] : req.socket.remoteAddress));
  const blocked = id => !!db.prepare('SELECT 1 FROM erasing JOIN workers ON worker=workers.id WHERE person=? AND seen>?').get(id,Date.now()-60000);
  function hit(req,account) {
    const scopes = [];
    if (req) {
      scopes.push('ip/'+ipOf(req));
      account ??= auth.api.getSession({headers:new Headers({cookie:req.headers.cookie||''})})?.session.userId;
    }
    immediate(db,()=>{
      if (account && db.prepare('SELECT 1 FROM people WHERE id=?').get(account)) scopes.push('user/'+account);
      const now=Date.now();
      db.prepare('DELETE FROM hits WHERE at<=?').run(now-minute);
      for (const scope of scopes) {
        if (db.prepare('SELECT count(*) n FROM hits WHERE scope=?').get(scope).n>=300)
          fail('Too many requests. Wait a minute and try again.',429);
        db.prepare('INSERT INTO hits VALUES(?,?)').run(scope,now);
      }
    });
  }
  function watch(user,res) {
    const key=randomUUID(),person=user.id;
    immediate(db,()=>{
      user.verify();
      db.prepare('DELETE FROM streams WHERE worker NOT IN (SELECT id FROM workers WHERE seen>?)').run(Date.now()-60000);
      if (db.prepare('SELECT count(*) n FROM streams WHERE person=?').get(person).n>=20)
        fail('Close a board first. You can have 20 live updates open at once.',429);
      db.prepare('INSERT INTO streams VALUES(?,?,?)').run(key,person,worker.id);
    });
    res.once('close',()=>{
      function release() {
        try { if (db.isOpen) db.prepare('DELETE FROM streams WHERE id=?').run(key); }
        catch (error) { if (busy(error) && db.isOpen) setTimeout(release,500).unref(); }
      }
      release();
    });
  }
  function report(req,input,user) {
    const person=user?.id??null;
    const {reason,board,version,url} = hideObject(input);
    if (typeof reason!=='string'||!reason.trim()||reason.length>500) fail('Give a reason in 500 characters or fewer.');
    if (!person && (typeof url!=='string'||url.length>2048||!URL.canParse(url)||!/^https?:\/\//i.test(url)))
      fail('Enter the page address.');
    const ip = person?null:ipOf(req), limit=person?10:5;
    return immediate(db,()=>{
      const now = Date.now();
      user?.verify();
      const count=db.prepare('SELECT count(*) n FROM reports WHERE at>? AND (person=? OR visitor=?)').get(now-86400000,person,ip);
      if (count.n>=limit) fail('You can send '+limit+' reports in 24 hours.',429);
      db.prepare('INSERT INTO reports VALUES(NULL,?,?,?,?,?,?,?)')
        .run(person,ip,person?board:null,person?version:null,person?null:url,reason.trim(),now);
      return {success:true};
    });
  }
  async function erase(user,email,stop) {
    const {id}=user;
    if (typeof email!=='string'||![user.email,user.original.toLowerCase()].includes(email.trim().toLowerCase()))
      fail('Type your email to confirm.');
    immediate(db,()=>{
      if (blocked(id)) fail('Deletion is already in progress.',409);
      deletionPlan(db,root,outbox,user,address);
      db.prepare('INSERT OR REPLACE INTO erasing VALUES(?,?)').run(id,worker.id);
    });
    try {
      await stop();
      const until=Date.now()+3000;
      while (ledger(db,id).status().active) {
        if (Date.now()>until) fail('A request is still stopping. Sign in and try again.',409);
        await delay(25);
      }
      immediate(db,()=>{
        const remove=deletionPlan(db,root,outbox,user,address);
        for (const table of ['hiddenFiles','removals','prefs','archived','uploads','access'])
          db.prepare('DELETE FROM '+table+' WHERE board IN (SELECT board FROM usage WHERE person=?)').run(id);
        for (const table of ['usage','transfers','reports','streams']) db.prepare('DELETE FROM '+table+' WHERE person=?').run(id);
        db.prepare('DELETE FROM session WHERE userId=?').run(id);
        db.prepare('DELETE FROM hits WHERE scope=?').run('user/'+id);
        for (const table of ['waiting','codes','people']) db.prepare('DELETE FROM '+table+' WHERE email=?').run(user.email);
        db.prepare('DELETE FROM limits WHERE instr(scope,?)>0').run('/email/'+user.email+'/');
        db.prepare('UPDATE ledger SET person=? WHERE person=?').run(randomUUID(),id);
        remove();
      });
      return {success:true};
    } finally { db.prepare('DELETE FROM erasing WHERE person=?').run(id); }
  }
  const release = hold(key), releaseMail = hold(options.resendKey);
  const releaseGoogle = hold(options.googleSecret);
  const calls = new Set();
  let stopping = false;
  const attributes = '; Path=/api; HttpOnly; SameSite=Strict' + (options.publicURL ? '; Secure' : '');
  const cookie = 'team-demo-' + hash(folder).slice(0,12);
  const lookup = email => db.prepare('SELECT id,email,name,role,original FROM people WHERE email=? AND confirmed IS NOT NULL').get(email);
  const sessionId = headers => hash(headers.get('cookie')?.split('; ').find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1) || '');
  const auth = { api: {
    getSession({ headers }) {
      const session = db.prepare('SELECT * FROM session WHERE id=? AND expiresAt>?').get(sessionId(headers), Date.now());
      if (!session) return null;
      const user = db.prepare('SELECT email FROM people WHERE id=?').get(session.userId);
      return user && { session, user };
    },
    signOut({ headers }) {
      db.prepare('DELETE FROM session WHERE id=?').run(sessionId(headers));
      return new Response(null, { headers: { 'Set-Cookie': cookie + '=' + attributes + '; Max-Age=0' } });
    },
  } };

  // Codes, wrong guesses and pauses belong to the visitor who asked. A stranger cannot use up or cancel someone else's.
  function rate(kind, email, ip, now) {
    const send = kind === 'send';
    const scopes = [['all', send ? 200 : 600], ['ip/' + ip, send ? 20 : 60], ['email/' + email + '/' + ip, send ? 4 : 10],
      ...(send ? [['hour/email/' + email + '/', 30, 60]] : []), // nobody's inbox can be flooded, whoever is asking
      ...(kind === 'wait' ? [['day/ip/' + ip, 5, 1440]] : [])];
    db.prepare('DELETE FROM limits WHERE until<=?').run(now);
    for (const [scope, max, minutes = 1] of scopes) {
      const { hits } = db.prepare(`INSERT INTO limits VALUES(?,?,1)
        ON CONFLICT(scope) DO UPDATE SET hits=hits+1 RETURNING hits`).get(kind + '/' + scope, now + minutes * minute);
      if (hits > max) return false;
    }
    return !db.prepare('SELECT 1 FROM limits WHERE scope=?').get('pause/email/' + email + '/' + ip);
  }

  function mailAvailable(now) {
    db.prepare('DELETE FROM mailAttempts WHERE at<=?').run(now - 1440 * minute);
    return db.prepare('SELECT count(*) n FROM mailAttempts').get().n < mail.limit;
  }

  // New accounts share a single pending count across workers and restarts.
  async function notify() {
    try {
      const now = Date.now();
      const notice = immediate(db, () => {
        const row = db.prepare('SELECT pending,confirmed FROM signupNotice CROSS JOIN demo WHERE pending IS NOT NULL AND lastAttempt<=?')
          .get(now - 10 * minute);
        if (!row || !mailAvailable(now)) return;
        db.prepare('INSERT INTO mailAttempts VALUES(?)').run(now);
        db.prepare('UPDATE signupNotice SET pending=NULL,lastAttempt=?').run(now);
        return row;
      });
      if (!notice) return;
      const subject = 'New sign-up: ' + notice.confirmed + ' of ' + places;
      await mail.send(outbox,owner,{subject,text:subject + '\n' + new Date(notice.pending).toISOString()});
    } catch { console.error('Sign-up notification failed'); }
  }
  const notices = owner && setInterval(notify, 10000).unref();
  if (owner) void notify();

  const full = () => db.prepare('SELECT confirmed FROM demo').get().confirmed >= places;
  const daily = (ip, now) => db.prepare('SELECT count(*) n FROM confirmations WHERE visitor=? AND at>?')
    .get(ip,now-1440*minute).n >= 3;

  function signIn(email, proof, ip, now, secret) {
    const person = db.prepare('SELECT * FROM people WHERE email=?').get(email);
    if (person && (person.role !== 'edit' || !person.confirmed)) return 'wrong';
    // Non-Gmail hosts may treat a plus suffix as a separate mailbox. Codes always
    // go to the original mailbox. Google must prove that same address directly.
    if (person && proof.google && !email.endsWith('@gmail.com') &&
        proof.original.toLowerCase() !== person.original.toLowerCase()) return 'wrong';
    const id = person?.id ?? randomUUID();
    if (!person) {
      db.prepare('DELETE FROM confirmations WHERE at<=?').run(now - 1440 * minute);
      if (daily(ip,now)) return 'daily';
      if (!db.prepare('UPDATE demo SET confirmed=confirmed+1 WHERE confirmed<?').run(places).changes) return 'full';
      db.prepare('INSERT INTO confirmations VALUES(?,?)').run(ip, now);
      db.prepare(`INSERT INTO people(id,email,name,original,terms,agreed,confirmed,role)
        VALUES(?,?,?,?,'draft-1',?,?,'edit')`).run(id, email, proof.name, proof.original, proof.agreed, now);
      if (owner) db.prepare('UPDATE signupNotice SET pending=?').run(now);
    }
    db.prepare('DELETE FROM session WHERE expiresAt<=?').run(now);
    db.prepare('INSERT INTO session VALUES(?,?,?)').run(hash(secret), id, now + 24 * 60 * minute);
    return { signedIn:true, sample:person ? undefined : copySample(db,root,id) };
  }

  function complete(result, res, secret) {
    if (result === 'daily') fail('This network has reached the limit of 3 new accounts in 24 hours.', 429);
    if (result === 'full') fail('The demo is full', 409);
    if (result?.signedIn) {
      res.setHeader('Set-Cookie', cookie + '=' + secret + attributes);
      if (owner && result.sample) void notify();
    }
  }

  async function googleCallback(query, res, req) {
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    try {
      const proof = await google.finish(db,query,req);
      const {email,original} = address(proof.email);
      const secret = token();
      const result = immediate(db, () => signIn(email,{original,name:hide(proof.name),agreed:proof.agreed,google:true},ipOf(req),Date.now(),secret));
      if (result === 'wrong') fail('Google sign-in failed.',401);
      complete(result,res,secret);
      res.appendHeader('Set-Cookie',google.clear);
      res.writeHead(303,{Location:result.sample ? '/?sample='+result.sample : '/'}).end();
    } catch (error) {
      if (!error.user) throw error;
      if (error.status===409) return res.writeHead(303,{Location:'/?full'}).end();
      const message = error.status===429 ? error.message : 'Google sign-in failed. Try again or use an email code.';
      res.writeHead(error.status || 401,{'Content-Type':'text/html; charset=utf-8'})
        .end('<meta name="viewport" content="width=device-width"><p role="alert" style="color:#ad2318">' + message + '</p><a href="/">Back to the demo</a>');
    }
  }

  async function login(route, input, res, req) {
    const started = Date.now();
    const body = hideObject(input);
    if (route === 'api/auth/google') return google.start(db,res,body);
    const { email, original } = address(body.email);
    const ip = ipOf(req);
    const kind = route.endsWith('/waitlist') ? 'wait' : route.endsWith('/send-verification-otp') ? 'send' : 'guess';
    const name = typeof body.name === 'string' && body.name.trim();
    if (kind === 'send' && (!name || name.length > 80 || body.terms !== true)) fail('Enter your name and agree to the terms.');
    if (kind === 'wait' && body.consent !== true) fail('Agree to one email first.');
    const otp = String(randomInt(10000000, 100000000));
    const secret = token();
    const result = immediate(db, () => {
      const now = Date.now();
      if (!rate(kind, email, ip, now)) return 'pause';
      db.prepare('DELETE FROM codes WHERE expires<=?').run(now);
      if (kind === 'wait') {
        if (db.prepare('SELECT count(*) n FROM waiting').get().n >= 5000) return 'waiting';
        db.prepare('INSERT OR IGNORE INTO waiting VALUES(?,?,?)').run(email, original, now); // when they agreed
        return;
      }
      if (kind === 'send') {
        // A network that has made three accounts today gets no code for a new address, so a fourth
        // sign-up stops here. Someone who already has an account still gets theirs. The reply is the
        // same for both, so it never says which addresses have accounts.
        const limited = daily(ip,now);
        const person = db.prepare('SELECT original FROM people WHERE email=?').get(email);
        if (!mailAvailable(now)) return 'mailLimit';
        if (mail.resend) { // real emails are few, so one network cannot use up everyone's
          const { hits } = db.prepare(`INSERT INTO limits VALUES(?,?,1)
            ON CONFLICT(scope) DO UPDATE SET hits=hits+1 RETURNING hits`).get('mail/day/ip/' + ip, now + 1440 * minute);
          if (hits > 10) return 'mailNetwork';
        }
        if (limited && !person) {
          // Keep a code nobody can know, so wrong guesses are counted and paused just as for a real one.
          db.prepare('INSERT OR REPLACE INTO codes VALUES(?,?,?,?,?,?,?,0)')
            .run(email, ip, original, name, now, hash(token()), now + 10 * minute);
          return { limited };
        }
        db.prepare('INSERT INTO mailAttempts VALUES(?)').run(now);
        db.prepare('INSERT OR REPLACE INTO codes VALUES(?,?,?,?,?,?,?,0)')
          .run(email, ip, original, name, now, hash(otp), now + 10 * minute);
        return { to:person?.original ?? original, limited };
      }
      const code = db.prepare('SELECT * FROM codes WHERE email=? AND visitor=?').get(email, ip);
      if (!code || code.digest !== hash(String(body.otp)) || code.original.toLowerCase() !== original.toLowerCase()) {
        if (code && code.guesses >= 2) {
          db.prepare('DELETE FROM codes WHERE email=? AND visitor=?').run(email, ip);
          db.prepare('INSERT OR REPLACE INTO limits VALUES(?,?,1)').run('pause/email/' + email + '/' + ip, now + 5 * minute);
        } else db.prepare('UPDATE codes SET guesses=guesses+1 WHERE email=? AND visitor=?').run(email, ip);
        return 'wrong';
      }
      db.prepare('DELETE FROM codes WHERE email=? AND visitor=?').run(email, ip);
      return signIn(email,code,ip,now,secret);
    });
    let failed = false;
    if (result?.to) {
      const sent = Promise.resolve().then(() => mail.send(outbox, result.to, {otp})).catch(error => {
        failed = true;
        console.error(error.name === 'TimeoutError' ? 'Mail timed out' : 'Mail delivery failed');
        db.prepare('DELETE FROM codes WHERE email=? AND visitor=? AND digest=?').run(email,ip,hash(otp));
      });
      // On a capped network the reply takes the same time whether or not a code goes out.
      if (!result.limited) await sent;
    }
    await delay(Math.max(0, started + 100 - Date.now()));
    if (failed) fail('We could not send the code. Try again in a minute.', 503);
    if (result === 'mailLimit') fail('The demo has reached its daily email limit. Try again tomorrow.', 429);
    if (result === 'mailNetwork') fail('This network has asked for 10 codes in 24 hours. Try again tomorrow.', 429);
    if (result === 'pause') fail('Wait a few minutes before trying again.', 429);
    if (result === 'wrong') fail('Check the code or ask for another one.', 401);
    if (result === 'waiting') fail('The waiting list is full too. Please look again later.', 409);
    complete(result,res,secret);
    return { success: true, ...(result?.limited && {limited:true}), ...(result?.sample && {sample:result.sample}) };
  }
  return {
    db, auth, lookup, login, root, hit, watch, report, erase, blocked, full,
    resend:mail.resend, google:!!google, googleCallback,
    stopAI() {
      stopping = true;
      for (const controller of calls) controller.abort();
    },
    ai(id) {
      if (models.some(m => hide(m) !== m)) fail('Check the model list.');
      const spend = ledger(db,id,worker);
      return { demo:createOpenRouter(provider), keys:{read:()=>key}, spend:{...spend,
        watch(controller) {
          if (stopping) fail('Server is stopping.',503);
          const stop=spend.watch(controller);
          calls.add(controller);
          const timer=setInterval(()=>{
            try {
              if (blocked(id)||!db.prepare("SELECT 1 FROM people WHERE id=? AND role='edit'").get(id)) controller.abort();
            } catch { controller.abort(); }
          },100);
          return ()=>{calls.delete(controller);clearInterval(timer);stop();};
        }
      }};
    },
    close() { clearInterval(notices); worker.stop(); db.close(); release(); releaseMail(); releaseGoogle(); },
  };
}
