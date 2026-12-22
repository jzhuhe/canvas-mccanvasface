// The rules of a board, shared by the server, the command line and the browser.
// A board is an append-only list of events. The current board is those events replayed in order,
// so nothing is ever lost and any earlier point can be shown or brought back.

export const KINDS = ['image', 'page', 'text', 'link', 'file'];
export const STATUSES = ['open', 'picked', 'dropped'];
export const QUICK_NOTES = ['Best colour', 'Best layout', 'Latest content', 'Needs work'];

let last = 0;
export function newId(prefix) {
  const t = Date.now();
  last = t > last ? t : last + 1;
  return `${prefix}-${last.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function letter(n) {
  let s = '';
  for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(65 + (i % 26)) + s;
  return s;
}

const blank = () => ({ id: '', title: '', mainId: null, createdAt: '', updatedAt: '', versions: [], requests: [] });
const fail = (message) => { throw Object.assign(new Error(message), { user: true }); };
const clone = (x) => JSON.parse(JSON.stringify(x));

export const find = (board, id) => board.versions.find((v) => v.id === id) || null;
const need = (board, id) => find(board, id) || fail('That version is not on this board.');
const needRequest = (board, id) => board.requests.find((r) => r.id === id) || fail('That request is not on this board.');

export function latestRound(board) {
  return board.versions.reduce((m, v) => Math.max(m, v.round), 0);
}

// Which round a new version belongs to. Going back to an old version starts a fresh round,
// so the board always reads downwards in time.
export function suggestRound(board, parentIds) {
  const latest = latestRound(board);
  if (!parentIds.length) return Math.max(1, latest);
  const from = Math.max(...parentIds.map((id) => need(board, id).round));
  return latest - from === 1 ? latest : latest + 1;
}

// The same for something new. When every version of the newest round was dropped, that round is over.
// The answer is saved with the change, so the labels of boards saved before this rule never move.
export function nextRound(board, parentIds) {
  const latest = latestRound(board), round = suggestRound(board, parentIds);
  const over = board.versions.every((v) => v.round !== latest || v.status === 'dropped');
  return parentIds.length && round === latest && over ? latest + 1 : round;
}

function markAll(v) { v.reviewed = v.items.map((i) => i.id); }

const modern = new WeakSet();
const handlers = {
  'board.create'(b, a, ev) {
    if (a.format >= 2) modern.add(b);
    if (b.id) fail('This board already exists.');
    if (!String(a.title || '').trim()) fail('Give the board a name.');
    Object.assign(b, { id: a.id, title: a.title.trim(), createdAt: ev.at });
  },
  'board.rename'(b, a) {
    if (!String(a.title || '').trim()) fail('Give the board a name.');
    b.title = a.title.trim();
  },
  'version.add'(b, a, ev) {
    if (!a.id || find(b, a.id)) fail('This version needs its own id.');
    const r = a.requestId ? needRequest(b, a.requestId) : null;
    if (r && r.status !== 'waiting') fail('This request is already finished or was cancelled.');
    let parents = [...new Set(a.parents || [])];
    if (r) {
      if (parents.length && (parents.length !== r.from.length || parents.some((id) => !r.from.includes(id)))) {
        fail('This request is for other versions. Leave out the originals to fill them in automatically.');
      }
      parents = [...r.from];
    }
    parents.forEach((id) => need(b, id));
    const items = (a.items || []).map((i) => {
      if (!KINDS.includes(i.kind)) fail(`Unsupported part type "${i.kind}".`);
      return { from: null, ...clone(i), part: String(i.part || '').trim() || 'Main' };
    });
    if (!items.length) fail('Add at least one picture, page, text or link.');
    if (new Set(items.map((i) => i.id)).size !== items.length || items.some((i) => !i.id)) fail('Each part needs its own id.');
    const latest = latestRound(b);
    const floor = parents.length ? Math.max(...parents.map((id) => need(b, id).round)) + 1 : 1;
    const savedLabel = modern.has(b) && a.label;
    const round = savedLabel && a.round ? a.round :
      Math.min(latest + 1, Math.max(floor, Number(r?.round || a.round) || suggestRound(b, parents)));
    const label = savedLabel || `${round}${letter(b.versions.filter((v) => v.round === round).length)}`;
    b.versions.push({
      id: a.id, parents, round, label, title: String(a.title || '').trim() || `Version ${label}`,
      summary: String(a.summary || '').trim(), by: ev.by, status: 'open', items, reviewed: [], notes: [],
      createdAt: ev.at, updatedAt: ev.at,
    });
    if (r) {
      r.resultIds.push(a.id);
      if (r.resultIds.length >= r.count) r.status = 'done';
    }
  },
  'version.edit'(b, a, ev) {
    const v = need(b, a.id);
    if (a.title !== undefined) v.title = String(a.title).trim() || v.title;
    if (a.summary !== undefined) v.summary = String(a.summary).trim();
    v.updatedAt = ev.at;
  },
  'version.status'(b, a, ev) {
    if (!STATUSES.includes(a.status)) fail('Choose open, picked or dropped.');
    const list = (a.ids || [a.id]).map((id) => need(b, id));
    if (a.status === 'dropped' && list.some((v) => v.id === b.mainId)) fail('This is the main version. Make another version main before you drop it.');
    for (const v of list) {
      v.status = a.status;
      if (a.status !== 'open') markAll(v);
      v.updatedAt = ev.at;
    }
  },
  'main.set'(b, a, ev) {
    if (a.id === null) { b.mainId = null; return; }
    const v = need(b, a.id);
    b.mainId = v.id;
    if (v.status === 'dropped') v.status = 'picked';
    markAll(v);
    v.updatedAt = ev.at;
  },
  'review.set'(b, a) {
    const v = need(b, a.id);
    const ids = (a.itemIds || v.items.map((i) => i.id)).filter((id) => v.items.some((i) => i.id === id));
    v.reviewed = a.on ? [...new Set([...v.reviewed, ...ids])] : v.reviewed.filter((id) => !ids.includes(id));
  },
  'note.add'(b, a, ev) {
    const v = need(b, a.id);
    const text = String(a.text || '').trim();
    if (!text) fail('Write a note first.');
    if (a.itemId && !v.items.some((i) => i.id === a.itemId)) fail('That part is not in this version.');
    v.notes.push({ id: a.noteId, text, itemId: a.itemId || null, by: ev.by, at: ev.at });
  },
  'note.edit'(b, a) {
    const n = need(b, a.id).notes.find((x) => x.id === a.noteId) || fail('That note is not here.');
    if (!String(a.text || '').trim()) fail('Write a note first.');
    n.text = a.text.trim();
  },
  'note.hide'(b, a) {
    const v = need(b, a.id);
    v.notes = v.notes.filter((x) => x.id !== a.noteId);
  },
  'request.add'(b, a, ev) {
    const from = [...new Set(a.from || [])];
    from.forEach((id) => need(b, id));
    if (a.type === 'combine' && from.length < 2) fail('Choose at least two versions to combine.');
    if (a.type === 'branch' && from.length !== 1) fail('Choose one version to branch from.');
    if (!['branch', 'combine'].includes(a.type)) fail('Choose branch or combine.');
    b.requests.push({
      id: a.id, type: a.type, from, count: Math.min(5, Math.max(1, Number(a.count) || 1)),
      instructions: String(a.instructions || '').trim(), keep: clone(a.keep || []), round: (modern.has(b) && a.round) || a.inRound || suggestRound(b, from),
      ...(a.notesInInstructions && { notesInInstructions: true }),
      ...(a.ai && { ai: String(a.ai), model: String(a.model || '') }),
      status: 'waiting', resultIds: [], by: ev.by, createdAt: ev.at,
    });
  },
  'request.cancel'(b, a) {
    const r = needRequest(b, a.id);
    if (r.status !== 'waiting') fail('This request is already finished.');
    r.status = 'cancelled';
  },
};

// Make an event from an action. Ids and time are fixed here so replays always match.
export function makeEvent(op, args = {}, { by = 'You', at = new Date().toISOString() } = {}) {
  const a = clone(args);
  if (op === 'board.create') { a.id ||= newId('b'); a.format = 2; }
  if (op === 'version.add') {
    a.id ||= newId('v');
    a.items = (a.items || []).map((i) => ({ ...i, id: i.id || newId('i') }));
  }
  if (op === 'note.add') a.noteId ||= newId('n');
  if (op === 'request.add') a.id ||= newId('r');
  return { id: newId('e'), at, by, op, args: a };
}

// Walk the events once. Each point in time is a chain of the events that still count there, so going back
// is only a change of chain and stays quick however often it is used. steps is what Undo walks back through.
function walk(events) {
  const points = new Map(), undone = new Map();
  let now = null;
  const steps = []; // { point, id of the event that made it }
  for (const ev of events) {
    if (ev.op === 'restore') {
      if (!points.has(ev.args.to)) fail('That point is not in the history.');
      now = points.get(ev.args.to);
      steps.push({ point: now, id: ev.id });
    } else if (ev.op === 'undo') {
      if (ev.target) {
        const later = [];
        let p = now;
        while (p && p.ev.id !== ev.target) { later.push(p.ev); p = p.before; }
        if (!p?.before || !ev.actor || p.ev.actor !== ev.actor) fail('That change is no longer here.');
        now = p.before;
        for (const change of later.reverse()) now = { ev: change, before: now };
        undone.set(ev.id, ev.target);
        points.set(ev.id, now);
        continue;
      }
      if (steps.length < 2) fail('There is nothing to undo.');
      undone.set(ev.id, steps.pop().id);
      now = steps[steps.length - 1].point;
    } else {
      now = { ev, before: now };
      steps.push({ point: now, id: ev.id });
    }
    points.set(ev.id, now);
  }
  return { points, now, steps, undone };
}

export function activeEvents(events, at) {
  const { points, now } = walk(events);
  const result = [];
  for (let p = at ? points.get(at) : now; p; p = p.before) result.push(p.ev);
  return result.reverse();
}

function build(point) {
  const list = [], b = blank();
  for (let p = point; p; p = p.before) list.push(p.ev);
  for (const ev of list.reverse()) apply(b, ev);
  return b;
}

function apply(b, ev) {
  (handlers[ev.op] || fail(`Unknown board action "${ev.op}".`))(b, ev.args, ev);
  b.updatedAt = ev.at;
}

// Replay events into a board. upTo = the id of the last event to include; leave out for now.
export function replay(events, upTo) {
  const { points, now } = walk(events);
  if (upTo && !points.has(upTo)) fail('That point is not in the history.');
  const b = build(upTo ? points.get(upTo) : now);
  const at = upTo ? events.find((e) => e.id === upTo) : events[events.length - 1];
  if (at) b.updatedAt = at.at;
  return b;
}

// Saving only: refuse to write over a note that changed since the person opened it.
export function checkNote(events, ev) {
  if (ev.op !== 'note.edit' || ev.args.was === undefined) return;
  const now = find(replay(events), ev.args.id)?.notes.find((n) => n.id === ev.args.noteId);
  if (now && now.text !== ev.args.was) fail('This note was changed in another window. Copy your words, then press Cancel edit to see the new note.');
}

export function checkFormat(events) {
  if (events[0]?.args.format > 2) fail('This board was saved by a newer version. Update the app to change it.');
}

// Freeze the values at each original point, including branches no longer visible.
export function upgrade(events) {
  if (!events.length || events[0].args.format >= 2) return events;
  const { points } = walk(events);
  let b = blank();
  return events.map(ev => {
    if (ev.op === 'undo' || ev.op === 'restore') b = build(points.get(ev.id));
    else apply(b, ev);
    const args = { ...ev.args };
    if (ev.op === 'board.create') args.format = 2;
    if (ev.op === 'version.add') {
      const { round, label } = b.versions.at(-1);
      Object.assign(args, { round, label });
    }
    if (ev.op === 'request.add') args.round = args.inRound = b.requests.at(-1).round;
    return { ...ev, args };
  });
}

// Check an event against the board and return the longer list. Throws a plain-English error if it is not allowed.
export function append(events, ev) {
  checkFormat(events);
  if (ev.op === 'undo' && ev.args.seen !== events[events.length - 1]?.id) {
    fail('This board changed a moment ago. Look at the change, then press Undo again.');
  }
  if (ev.op === 'restore' && ev.args.seen !== undefined) {
    const { seen, ...args } = ev.args;
    if (seen !== events[events.length - 1]?.id) fail('This board changed a moment ago. Look at the change, then go back again.');
    ev = { ...ev, args };
  }
  if (ev.op === 'version.add' || ev.op === 'request.add') {
    events = upgrade(events);
    const b = replay(events), args = { ...ev.args };
    ev = { ...ev, args };
    if (ev.op === 'request.add') {
      if (events.some(e => e.op === 'request.add' && e.args.id === args.id)) fail('This request needs its own id.');
      args.round = args.inRound = args.inRound || nextRound(b, args.from || []);
      apply(b, ev);
    } else {
      delete args.label;
      if (!args.requestId && !args.round) args.round = nextRound(b, args.parents || []);
      apply(b, ev);
      args.round = b.versions.at(-1).round;
      // An older version can still append versions without a saved label.
      const used = new Set(events.filter(e => e.op === 'version.add')
        .map(e => e.args.label || replay(events, e.id).versions.at(-1).label));
      let n = 0;
      do { args.label = String(args.round) + letter(n++); } while (used.has(args.label));
    }
    return [...events, ev];
  }
  const next = [...events, ev];
  replay(next);
  return next;
}

export const canUndo = (events) => walk(events).steps.length > 1;

// The whole history as plain sentences, oldest first: [{ id, at, by, text }]
export function story(events) {
  const { points, undone } = walk(events), said = new Map();
  let b = blank();
  return events.map((ev) => {
    if (ev.op === 'restore' || ev.op === 'undo') b = build(points.get(ev.id));
    else apply(b, ev);
    const text = undone.has(ev.id) ? 'Undid: ' + said.get(undone.get(ev.id)).replace(/^./, (c) => c.toLowerCase()) : describe(ev, b);
    said.set(ev.id, text);
    return { id: ev.id, at: ev.at, by: ev.by, text };
  });
}

export function reviewState(v) {
  const done = v.items.filter((i) => v.reviewed.includes(i.id)).length;
  return { done, total: v.items.length, state: done === 0 ? 'new' : done === v.items.length ? 'reviewed' : 'part' };
}

// Counts for the header and the review panel. Dropped versions do not need a review.
export function reviewSummary(board) {
  const live = board.versions.filter((v) => v.status !== 'dropped');
  const parts = new Map();
  for (const v of live) for (const i of v.items) {
    const p = parts.get(i.part) || { part: i.part, total: 0, done: 0, entries: [], mainVersionId: null };
    const reviewed = v.reviewed.includes(i.id);
    p.total++; if (reviewed) p.done++;
    if (board.mainId === v.id) p.mainVersionId = v.id;
    p.entries.push({ versionId: v.id, label: v.label, itemId: i.id, reviewed });
    parts.set(i.part, p);
  }
  return {
    versions: live.length,
    reviewedVersions: live.filter((v) => reviewState(v).state === 'reviewed').length,
    waiting: live.filter((v) => reviewState(v).state !== 'reviewed').map((v) => v.id),
    parts: [...parts.values()],
  };
}

export function ancestors(board, id) {
  const seen = new Set();
  const walk = (x) => (find(board, x)?.parents || []).forEach((p) => { if (!seen.has(p)) { seen.add(p); walk(p); } });
  walk(id);
  return [...seen];
}

// Distinguish generated titles without changing names people type or older boards.
export function resultTitle(board, title, numbered = false) {
  const used = new Set(board.versions.map(v => v.title));
  if (!numbered && !used.has(title)) return title;
  let option = 1;
  while (used.has(`Option ${option} · ${title}`)) option++;
  return `Option ${option} · ${title}`;
}

// Items for a combined version. choices: [{part, picks:[{versionId,itemId}]}]. Every chosen item remembers its source.
export function combineItems(board, choices) {
  return choices.flatMap((c) => c.picks.map((p) => {
    const i = need(board, p.versionId).items.find((x) => x.id === p.itemId) || fail('That part is not in this version.');
    return { ...clone(i), id: newId('i'), part: c.part, from: { versionId: p.versionId, itemId: p.itemId } };
  }));
}

export function copyItems(v) {
  return v.items.map((i) => ({ ...clone(i), id: newId('i'), from: { versionId: v.id, itemId: i.id } }));
}

// Word by word changes between two texts: [{type:'same'|'added'|'removed', text}]
export function diffWords(a, b) {
  const x = String(a).split(/(\s+)/).filter(Boolean), y = String(b).split(/(\s+)/).filter(Boolean);
  if (x.length * y.length > 4e6) return [{ type: 'removed', text: a }, { type: 'added', text: b }];
  const t = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = [];
  const push = (type, text) => { const l = out[out.length - 1]; if (l && l.type === type) l.text += text; else out.push({ type, text }); };
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { push('same', x[i]); i++; j++; }
    else if (j >= y.length || (i < x.length && t[i + 1][j] >= t[i][j + 1])) push('removed', x[i++]);
    else push('added', y[j++]);
  }
  return out;
}

// One plain sentence per event, for the history list. board = the board after the event.
export function describe(ev, board) {
  const a = ev.args, v = a.id ? find(board, a.id) : null, name = v ? v.label : 'a version';
  const names = (ids) => (ids || []).map((id) => find(board, id)?.label).filter(Boolean).join(' and ');
  switch (ev.op) {
    case 'board.create': return 'Started the board';
    case 'board.rename': return `Renamed the board to ${a.title}`;
    case 'version.add': {
      const from = v?.parents || [];
      return !from.length ? `Added ${name}` : from.length > 1 ? `Combined ${names(from)} into ${name}` : `Branched ${name} from ${names(from)}`;
    }
    case 'version.edit': return a.title === undefined ? `Changed the summary of ${name}` : a.summary === undefined ? `Renamed ${name}` : `Changed the title and summary of ${name}`;
    case 'version.status': {
      const who = a.ids ? names(a.ids) : name;
      return a.status === 'open' ? `Put ${who} back to undecided` : `${a.status === 'picked' ? 'Picked' : 'Dropped'} ${who}`;
    }
    case 'main.set': return a.id ? `Made ${name} the main version` : 'Cleared the main version';
    case 'review.set': return `${a.on ? 'Reviewed' : 'Marked as not reviewed:'} ${a.itemIds && a.itemIds.length < (v?.items.length || 0) ? 'part of ' : ''}${name}`;
    case 'note.add': return `Added a note to ${name}`;
    case 'note.edit': return `Changed a note on ${name}`;
    case 'note.hide': return `Took a note off ${name}`;
    case 'request.add': return a.type === 'combine' ? `Asked the AI to combine ${names(a.from)}` : `Asked the AI for new versions of ${names(a.from)}`;
    case 'request.cancel': return 'Cancelled a request to the AI';
    case 'restore': return 'Went back to an earlier point';
    default: return ev.op;
  }
}
