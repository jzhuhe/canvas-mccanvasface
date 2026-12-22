import { basename } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { checkFormat, find, replay } from './app/core.js';
import { createLibrary, fail } from './lib/library.mjs';
import { hide, hideObject, read } from './lib/keys.mjs';

const printLine = line => console.log(hide(line));
const printError = line => console.error(hide(line));

const usage = {
  boards: '',
  new: '"Board name"',
  show: '<board> [--json]',
  requests: '[<board>]',
  take: '"<board>" "<request id>" --by "<tool>"',
  retry: '"<board>" "<request id>"',
  add: '<board> <files or folder...> --title "..." [--summary "..."] [--parent 1B]... [--request <id>] [--by "..."] [--part "Home=home.html"]...',
  note: '<board> <version> "text"',
  watch: '[<board>]',
};

function parse() {
  const string = { type: 'string' };
  const repeated = { type: 'string', multiple: true };
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' }, library: string, json: { type: 'boolean' }, title: string, summary: string,
      by: string, parent: repeated, request: string, part: repeated,
    },
  });
  if (values.help || !command || !Object.hasOwn(usage, command)) {
    const help = `Choose a command with node studio.mjs\n${Object.entries(usage)
    .map(([cmd, syntax]) => `  ${cmd} ${syntax}`).join('\n')}`;
    if (values.help || !command) return { help };
    fail(help);
  }
  const options = command === 'add' ? ['title', 'summary', 'by', 'parent', 'request', 'part']
    : command === 'take' ? ['by'] : command === 'show' ? ['json'] : [];
  const counts = { boards: [0], take: [2], retry: [2], new: [1], show: [1], requests: [0, 1], note: [3], watch: [0, 1] };
  const validCount = command === 'add' ? args.length && values.title?.trim() && (args.length > 1 || values.part)
    : counts[command].includes(args.length);
  if (!validCount || (command === 'take' && !values.by?.trim()) || Object.keys(values).some(key => key !== 'library' && !options.includes(key))) {
    fail(`Try node studio.mjs ${command} ${usage[command]}`);
  }
  return { command, args, values };
}

async function boardId(library, name) {
  if ((await library.revisions()).some(b => b.id === name)) return name;
  const matches = (await library.listBoards()).filter(b => b.title === name);
  if (!matches.length) fail('Board not found. Run node studio.mjs boards to see the names.');
  if (matches.length > 1) fail('Several boards have that name. Use the board id from node studio.mjs boards.');
  return matches[0].id;
}

function version(board, label) {
  return board.versions.find(v => v.label === label.toUpperCase()) || fail(`Version “${label}” is not on this board.`);
}

function notes(v) {
  for (const n of v.notes) {
    const item = v.items.find(i => i.id === n.itemId);
    printLine(`  Note${item ? ' on ' + item.part : ''} — ${n.text}`);
  }
}

function requestLine(board, r, job) {
  const labels = r.from.map(id => find(board, id).label).join(', ');
  return `${r.id}  ${r.type} from ${labels}  (${r.count - job.versionIds.length} left)  ${r.instructions}`.trimEnd();
}

function show(board, jobs) {
  printLine(`${board.title}  (${board.id})\nMain: ${find(board, board.mainId)?.label || 'none yet'}`);
  for (const v of board.versions) {
    printLine(`${v.label}  ${v.title}  [${v.status}]  ${v.by}`);
    if (v.summary) printLine('  ' + v.summary);
    notes(v);
  }
  for (const r of board.requests) if (jobs[r.id].state === 'waiting') printLine('Waiting — ' + requestLine(board, r, jobs[r.id]));
}

async function requests(library, id) {
  let any = false;
  for (const entry of id ? [{ id }] : await library.revisions()) {
    let board, jobs;
    try {
      const data = await library.load(entry.id);
      checkFormat(data.events);
      board = replay(data.events);
      jobs = data.jobs;
    }
    catch (err) {
      if (id) throw err;
      printError(`Skipped ${entry.id}. ${err.message}`);
      continue;
    }
    for (const r of board.requests) {
      const job = jobs[r.id];
      if (job.state === 'working') printLine(board.title + '  ' + r.id + '  ' + job.tool + ' is working on it.');
      if (job.state !== 'waiting') continue;
      any = true;
      printLine(`${board.title}  (${board.id})\n${requestLine(board, r, jobs[r.id])}`);
      for (const choice of Array.isArray(r.keep) ? r.keep : [r.keep]) {
        if (Array.isArray(choice?.picks)) {
          const sources = choice.picks.map(p => {
            const v = find(board, p.versionId);
            const item = v?.items.find(i => i.id === p.itemId);
            return item ? `${v.label} (${item.name || item.part})` : v?.label ?? p.versionId;
          });
          printLine(`Keep ${choice.part} from ${sources.join(' and ')}`);
        } else printLine('Keep ' + JSON.stringify(choice));
      }
      for (const from of r.from) {
        const v = find(board, from);
        printLine(`${v.label}  ${v.title}`);
        for (const item of v.items) {
          printLine(`  ${item.part} — ${item.kind}`);
          if (item.file) {
            try { printLine(await library.filePath(board.id, item.file)); }
            catch { printLine(`  This file is missing or cannot be used, so leave it out — ${item.file}`); }
          }
          if (item.url) printLine(item.url);
          if (item.text != null) printLine(item.text);
        }
        if (!r.notesInInstructions) notes(v);
      }
    }
  }
  if (!any) printLine('No waiting requests.');
  await library.markSeen(id);
}

async function watch(library, id) {
  const previous = new Map(), seen = new Map();
  let ready = false, refreshAt = 0;
  for (;;) {
    for (const entry of await library.revisions()) {
      if (id && entry.id !== id) continue;
      const revision = entry.size + '/' + entry.jobSize;
      if (previous.get(entry.id) === revision) continue;
      let data;
      try { data = await library.load(entry.id); }
      catch (err) {
        if (id) throw err;
        printError('Skipped ' + entry.id + '. ' + err.message);
        continue;
      }
      if (data.events[0].args.format > 2) continue;
      for (const event of data.events) {
        if (event.op !== 'request.add') continue;
        const job = data.jobs[event.args.id];
        const key = JSON.stringify([entry.id, event.id]);
        const last = seen.get(key) || 0;
        seen.set(key, job.attempt);
        if (!ready || last >= job.attempt) continue;
        const board = replay(data.events, event.id);
        const request = board.requests.at(-1);
        const line = board.title + ' (' + board.id + ')  ' + requestLine(board, request, { versionIds: [] });
        for (let n = last; n < job.attempt; n++) printLine(line.replace(/[\r\n]+/g, ' '));
      }
      previous.set(entry.id, revision);
    }
    if (Date.now() >= refreshAt) {
      await library.markSeen(id);
      refreshAt = Date.now() + 30_000;
    }
    if (!ready) printError('Watching for new requests. Press Ctrl+C to stop.');
    ready = true;
    await wait(350);
  }
}

async function add(library, board, jobs, sources, options) {
  const { title, summary, by, request: requestId } = options;
  const request = board.requests.find(r => r.id === requestId);
  if (requestId !== undefined) {
    if (!request) fail('That request is not waiting on this board.');
    const job = jobs[requestId];
    if (job.state === 'working' && job.tool !== (by || 'You')) fail(job.tool + ' is working on this request.');
    if (!['working', 'waiting'].includes(job.state)) fail('That request has ended. Use retry to try again.');
  }
  const parents = options.parent?.map(label => version(board, label).id) ?? [];
  const parts = new Map();
  for (const arg of options.part || []) {
    const split = arg.indexOf('=');
    const name = arg.slice(0, split).trim(), path = arg.slice(split + 1);
    if (split < 1 || !name || !path) fail('Use --part "Home=home.html" to name a part.');
    const matches = sources.filter(s => basename(s) === path);
    if (!sources.includes(path) && matches.length > 1) fail('Use the full path to choose which file to name.');
    const source = sources.includes(path) ? path : matches[0] ?? path;
    if (!sources.includes(source)) sources.push(source);
    parts.set(source, name);
  }
  const items = [];
  for (const source of sources) {
    const item = await library.importPath(board.id, source);
    if (parts.has(source)) item.part = parts.get(source);
    items.push(item);
  }
  const { events } = await library.act(board.id, 'version.add',
    { title, summary, parents, items, requestId }, { by, attempt: jobs[requestId]?.attempt });
  const saved = replay(events).versions.at(-1);
  printLine(`Added ${saved.label}  ${saved.title}`);
}

async function main() {
  const parsed = parse();
  if (parsed.help) return printLine(parsed.help);
  await Promise.all(['claude', 'openrouter'].map(read));
  const { command, args: [name, ...rest], values } = parsed;
  const library = createLibrary(values.library);
  if (command === 'new') {
    const { id } = await library.act(null, 'board.create', { title: name });
    return printLine(id);
  }
  if (command === 'boards') {
    const boards = await library.listBoards();
    if (!boards.length) printLine('No boards yet. Try node studio.mjs new "Board name".');
    for (const b of boards) printLine(`${b.id}  ${b.title}  (${b.waiting} to review)`);
    return;
  }
  const id = name === undefined ? undefined : await boardId(library, name);
  if (command === 'requests') return requests(library, id);
  if (command === 'watch') return watch(library, id);
  if (command === 'take') {
    const job = await library.claim(id, rest[0], values.by);
    return printLine(job.tool + ' took ' + job.requestId + '.');
  }
  if (command === 'retry') {
    await library.retry(id, rest[0]);
    return printLine('Waiting for another try.');
  }
  const { events, jobs } = await library.load(id);
  const board = replay(events);
  if (command === 'show') return values.json ? printLine(JSON.stringify(hideObject(board), null, 2)) : show(board, jobs);
  if (command === 'add') return add(library, board, jobs, rest, values);
  const target = version(board, rest[0]);
  await library.act(id, 'note.add', { id: target.id, text: rest[1] });
  printLine(`Added a note to ${target.label}.`);
}

main().catch(error => {
  if (error.user || error.code?.startsWith('ERR_PARSE_ARGS')) printError(error.message);
  else if (error.code === 'ENOENT') printError(`Could not find “${error.path}”. Check the path and try again.`);
  else printError('Could not read or save the files. Check the library folder and your permissions.');
  process.exitCode = 1;
});
