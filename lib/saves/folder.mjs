import { isDeepStrictEqual } from 'node:util';
import { media } from '../../app/media.js';
import { jobsFor } from '../../app/jobs.js';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { checkFormat, upgrade, replay, story } from '../../app/core.js';
import { fail, identifier, inside, importPath, upload, mime } from '../files.mjs';
import { photo } from '../photos.mjs';
import { createReadStream } from 'node:fs';
import { hide, hideObject } from '../keys.mjs';

// A lock left behind by a program that stopped half way is put aside, never removed. Every lock has its own
// text, and only the one program that claims that text may move it, so two can never recover it together.
async function recover(lock) {
  const text = await readFile(lock, 'utf8').catch(() => null);
  if (text === null) return;
  const [pid, , id] = text.split(' ');
  let gone;
  if (Number(pid) && id) {
    try { process.kill(Number(pid), 0); gone = false; } catch (err) { gone = err.code === 'ESRCH'; }
  } else gone = Date.now() - ((await stat(lock).catch(() => null))?.mtimeMs ?? Date.now()) > 5000;
  if (!gone) return;
  const left = path.join(path.dirname(lock), 'DNU-left-' + createHash('sha1').update(text).digest('hex').slice(0, 16));
  try { await writeFile(left + '.claim', String(process.pid), { flag: 'wx' }); } catch { return; }
  if (await readFile(lock, 'utf8').catch(() => null) === text) await rename(lock, left + '.lock').catch(() => {});
}

export async function locked(dir, work, name = 'locks') {
  // Windows can let two contenders rename the same idle file. Exclusive
  // creation gives the lock a single owner, even across processes.
  const folder = path.join(dir, name);
  await mkdir(folder, { recursive: true });
  await inside(dir, name);
  const lock = path.join(folder, 'write.lock');
  const mine = [process.pid, Date.now(), randomUUID()].join(' ');
  const until = Date.now() + 15000;
  for (;;) {
    try {
      await writeFile(lock, mine, { flag: 'wx' });
      break;
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes(err.code)) throw err;
      await recover(lock);
      if (Date.now() >= until) fail('This board is busy. Try again or check its write.lock file.', 409);
      await delay(25);
    }
  }
  try {
    return await work();
  } finally {
    if (await readFile(lock, 'utf8').catch(() => null) === mine) await rename(lock, path.join(folder, 'last.lock'));
  }
}

async function history(file) {
  const bytes = await readFile(file), raw = bytes.toString('utf8');
  const events = [], places = new Map();
  const lost = []; // what could not be read: the line, and when it was made if that much is readable
  for (const [index, line] of raw.split('\n').entries()) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
      if (!event?.id || typeof event.at !== 'string' || !event.op || !event.args) throw new Error();
      events.push(event);
      places.set(event, index + 1);
    } catch {
      lost.push({ line: index + 1, at: typeof event?.at === 'string' ? event.at : null });
      console.warn(hide(`Warning: ignored damaged history line ${index + 1} in ${file}`));
    }
  }
  // Only retry event by event when a syntactically intact record breaks the board now or any point before it.
  // An Undo only means something straight after the change the person saw, so a lost change takes its Undo with it.
  try {
    if (events.some((e, n) => e.op === 'undo' && e.args.seen !== events[n - 1]?.id)) throw new Error();
    replay(events);
    story(events);
  }
  catch {
    const damaged = events.splice(0);
    for (const event of damaged) {
      try {
        if (event.op === 'undo' && event.args.seen !== events.at(-1)?.id) throw new Error();
        if (event.op === 'restore' && event.args.seen !== undefined && event.args.seen !== events.at(-1)?.id) throw new Error();
        replay([...events, event]);
        events.push(event);
      } catch {
        lost.push({ line: places.get(event), at: event.at });
        console.warn(hide(`Warning: ignored damaged history event ${event.id} in ${file}`));
      }
    }
  }
  if (events[0]?.op !== 'board.create' || events[0].args.id !== path.basename(path.dirname(file))) fail('The start of this board’s history can’t be read.');
  const upgraded = upgrade(events);
  return { events: upgraded, lost: lost.sort((a, b) => a.line - b.line), separator: raw.endsWith('\n') ? '' : '\n',
    original: upgraded === events ? null : { bytes, events, places } };
}

async function migrate(file, previous) {
  const { original, events, lost } = previous;
  if (!original) return;
  const { bytes, events: before, places } = original;
  const lines = bytes.toString('utf8').split('\n');
  before.forEach((event, i) => { lines[places.get(event) - 1] = JSON.stringify(events[i]); });
  const temp = file + '.' + randomUUID();
  await writeFile(temp, lines.join('\n'), { flag: 'wx', flush: true });
  const check = await history(temp);
  if (!isDeepStrictEqual(check.lost, lost) || !isDeepStrictEqual(replay(before), replay(check.events)))
    fail('Could not verify the upgrade. Your original board is unchanged. Check its history.');
  const dir = path.dirname(file), backup = 'events-format-1.jsonl';
  try {
    await writeFile(path.join(dir, backup), bytes, { flag: 'wx', flush: true });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (!(await readFile(await inside(dir, backup))).equals(bytes))
      fail('A different backup already exists. Check events-format-1.jsonl before changing this board.');
  }
  await rename(temp, file);
}

async function readJobs(dir, events) {
  let raw = '';
  try { raw = await readFile(await inside(dir, 'jobs.jsonl'), 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  try {
    const entries = raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
    return { count: entries.length, jobs: jobsFor(events, entries), separator: raw && !raw.endsWith('\n') ? '\n' : '' };
  } catch {
    fail('Cannot read the job history. Check jobs.jsonl before taking more work.');
  }
}

export function createFolder(root = process.env.STUDIO_LIBRARY || './library') {
  const libraryPath = path.resolve(root);
  const boardDir = id => inside(libraryPath, identifier(id));
  const logPath = id => inside(libraryPath, identifier(id), 'events.jsonl');
  async function sizes(id) {
    const { size } = await stat(await logPath(id));
    let jobSize = 0;
    try { jobSize = (await stat(await inside(libraryPath, id, 'jobs.jsonl'))).size; }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    return { size, jobSize };
  }

  async function revisions() {
    await mkdir(libraryPath, { recursive: true });
    const rows = [];
    for (const entry of await readdir(libraryPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) continue;
      try {
        rows.push({ id: entry.name, ...await sizes(entry.name) });
      } catch (err) {
        // One unreadable folder must not hide the others.
        if (err.code !== 'ENOENT') rows.push({ id: entry.name, size: -1 });
      }
    }
    return rows;
  }

  function snapshot({ events, lost }, { jobs, count }) {
    const revision = events.length + lost.length + count;
    return { events, jobs, revision, ...(lost.length && { damaged: lost.length, lost }) };
  }

  async function load(id) {
    const file = await logPath(id), dir = await boardDir(id);
    // A writer can append a version between our reads of the two logs.
    for (;;) {
      const { size } = await stat(file);
      const previous = await history(file);
      const jobs = await readJobs(dir, previous.events);
      if ((await stat(file)).size === size) return snapshot(previous, jobs);
    }
  }

  async function filePath(id, file) {
    if (typeof file !== 'string') fail('Choose a saved file.');
    const [fileId, ...parts] = file.split('/');
    if (!parts.length) fail('Choose a file inside the saved folder.');
    return inside(await boardDir(id), 'files', identifier(fileId), ...parts);
  }

  async function open(file) {
    const stats = await stat(file);
    if (!stats.isFile()) fail('File not found.', 404);
    return { size: stats.size, type: mime(file), stream: options => createReadStream(file, options), read: () => readFile(file) };
  }

  async function openFile(id, file) {
    const saved = await open(await filePath(id, file));
    // Standalone sources are text. Scripts and styles inside a saved page folder keep their types.
    if (file.split('/').length === 2) {
      if (media({ name: file }).view === 'code') saved.type = 'text/plain';
      if (saved.type === 'application/octet-stream') {
        const { events } = await load(id);
        for (const event of events) {
          if (event.op !== 'version.add') continue;
          const item = event.args.items.find(i => i.file === file && i.kind === 'file');
          if (!item) continue;
          const { view, mime } = media({ file, type: item.type });
          if (['video', 'audio', 'pdf'].includes(view)) saved.type = mime;
          break;
        }
      }
    }
    return saved;
  }

  async function openPhoto(id, file, url, selection) {
    await filePath(id, file);
    const taken = /\.html?$/i.test(file) && await photo(await boardDir(id), file, url, selection);
    return taken ? open(taken) : null;
  }

  async function create(event) {
    const id = identifier(event.args.id);
    await mkdir(libraryPath, { recursive: true });
    const dir = path.join(libraryPath, id);
    try { await mkdir(dir); } catch (err) {
      if (err.code === 'EEXIST') fail('This board already exists.');
      throw err;
    }
    await writeFile(path.join(dir, 'events.jsonl'), JSON.stringify(event) + '\n', { flag: 'wx' });
    return { events: [event], jobs: Object.create(null), revision: 1 };
  }

  async function edit(id, work) {
    const dir = await existing(id);
    return locked(dir, async () => {
      const file = await logPath(id);
      const previous = await history(file);
      checkFormat(previous.events);
      const log = await readJobs(dir, previous.events);
      const data = snapshot(previous, log);
      const { event, before = [], after = [] } = await work(data);
      await migrate(file, previous);
      async function save(rows) {
        if (!rows.length) return;
        rows = rows.map(row => hideObject(row));
        await appendFile(path.join(dir, 'jobs.jsonl'), log.separator + rows.map(e => JSON.stringify(e) + '\n').join(''), { flush: true });
        log.separator = '';
        for (const row of rows) data.jobs[row.requestId] = row;
        data.revision += rows.length;
      }
      await save(before);
      if (event) {
        await appendFile(file, previous.separator + JSON.stringify(event) + '\n');
        data.events.push(event);
        data.revision++;
      }
      await save(after);
      return data;
    });
  }

  // When an AI tool last read the requests: of every board, or of one.
  // Each has a file of its own, so two tools never write over each other.
  const seen = path.join(libraryPath, '.ai-seen');
  async function readSeen() {
    const result = { all: null, boards: {} };
    for (const name of await readdir(seen).catch(() => [])) {
      const at = (await stat(path.join(seen, name))).mtime.toISOString();
      if (name === 'all.boards') result.all = at; else result.boards[name] = at;
    }
    return result;
  }
  async function markSeen(id) {
    await mkdir(seen, { recursive: true });
    await inside(libraryPath, '.ai-seen');
    await writeFile(path.join(seen, id ? identifier(id) : 'all.boards'), new Date().toISOString());
  }
  async function info() {
    return { mode: 'local', libraryPath, command: 'node "' + path.resolve(import.meta.dirname, '..', '..', 'studio.mjs') + '" --library "' + libraryPath + '"', aiSeen: await readSeen() };
  }

  async function existing(id) {
    checkFormat((await history(await logPath(id))).events);
    return boardDir(id);
  }
  return { libraryPath, revisions, sizes, boardDir, load, create, edit, info, markSeen, filePath, logPath, openFile, openPhoto,
    importPath: async (id, source) => importPath(await existing(id), source),
    upload: async (id, ...args) => upload(await existing(id), ...args) };
}
