import { activeEvents, find, letter, replay, story } from '../app/core.js';
import { fail, identifier } from '../lib/files.mjs';

export const roles = ['view', 'comment', 'edit', 'owner'];
const rules = {
  app: -1, public: -1, account: 0, key: 0, read: 0, live: 0, act: 0, ticket: 0, picture: 0,
  'review.set': 0, undo: 0, 'note.add': 1, 'note.edit': 1, 'note.hide': 1,
  'board.create': 2, 'board.rename': 2, 'version.add': 2, 'version.edit': 2,
  'version.status': 2, 'main.set': 2, 'request.add': 2, 'request.cancel': 2,
  history: 2, request: 2, upload: 2, manifest: 2,
  restore: 3, preview: 3, archive: 3, share: 3, people: 3, limit: 3,
};

export function may(person, action, board) {
  if (typeof action !== 'string' || !Object.hasOwn(rules, action)) return false;
  if (rules[action] === -1) return true;
  if (!person || !roles.includes(person.role)) return false;
  const role = board?.role ?? person.role;
  return roles.indexOf(role) >= rules[action];
}

export function missing() { fail('Board or file not found.', 404); }
export function denied() { fail('Ask the owner for access.', 403); }

function lastOwn(active, person, board) {
  return active.findLast(e => e.actor === person.id && e.op !== 'board.create' && person.allows(e.op, board.id)
    && (person.allows('history', board.id) || (find(board, e.args.id) && find(board, e.args.id).status !== 'dropped')));
}

function touches(e) {
  const a = e.args;
  switch (e.op) {
    case 'board.rename': return ['title'];
    case 'main.set': return ['main', ...(a.id ? ['status/' + a.id] : [])];
    case 'version.status': return (a.ids || [a.id]).map(id => 'status/' + id);
    case 'version.edit': return ['title', 'summary'].filter(k => k in a).map(k => k + '/' + a.id);
    case 'review.set': return ['ticks/' + e.actor + '/' + a.id];
    case 'request.cancel': return ['request/' + a.id];
    default: return a.noteId ? ['note/' + a.noteId] : [];
  }
}

function undoLabel(event, board) {
  if (!event) return 'Undo';
  const { op, args:a } = event;
  const ids = a.ids || a.from || [a.id];
  const labels = ids.length > 3 ? ids.length + ' versions' : ids.map(id => find(board,id)?.label).filter(Boolean).join(', ');
  const action = {
    'board.rename':'board rename', 'version.add':'new version ' + labels,
    'version.edit':'edit to ' + labels, 'main.set':labels ? 'choice of ' + labels + ' as main' : 'main version change',
    'version.status':({ picked:'pick of ', dropped:'drop of ', open:'status change to ' })[a.status] + labels,
    'note.add':'note on ' + labels, 'note.edit':'note edit on ' + labels, 'note.hide':'note removal on ' + labels,
    'request.add':'request from ' + labels, 'request.cancel':'request cancellation',
    'review.set':'review change on ' + labels,
  };
  return 'Undo your ' + action[op];
}

function undo(active, person, board, jobs) {
  const target = lastOwn(active, person, board);
  if (!target) fail('There is nothing of yours to undo.');
  const a = target.args, changed = touches(target);
  if (target.op === 'request.add' && jobs[a.id]?.state === 'working')
    fail('Stop this request before undoing it.', 409);
  for (const e of active.slice(active.indexOf(target) + 1)) {
    const b = e.args;
    const depends = target.op === 'version.add' && (b.id === a.id || b.ids?.includes(a.id)
      || b.parents?.includes(a.id) || b.from?.includes(a.id) || b.items?.some(i => i.from?.versionId === a.id))
      || target.op === 'request.add' && [b.requestId, b.retryOf, b.id].includes(a.id)
      || touches(e).some(key => changed.includes(key));
    if (depends) fail(e.by + ' built on this change. ' + (target.op === 'version.add'
      ? 'Drop the version instead.' : 'Open the latest version and make a new change instead.'), 409);
  }
  return target.id;
}

export function affected(events, to) {
  if (!events.some(e => e.id === to)) fail('Choose a point in the history.');
  const kept = new Set(activeEvents(events, to).map(e => e.id));
  return [...new Set([...activeEvents(events).filter(e => !kept.has(e.id)),
    ...events.slice(events.findIndex(e => e.id === to) + 1)].map(e => e.by))];
}

function clash(active, board, op, a) {
  const main = op === 'main.set', title = op === 'version.edit';
  const current = main ? board.mainId : title ? find(board, a.id)?.title : board.title;
  if (a.was === current && current !== undefined) return;
  const last = active.findLast(e => e.op === op && (!title || e.args.id === a.id && e.args.title !== undefined)
    || title && e.op === 'version.add' && e.args.id === a.id || op === 'board.rename' && e.op === 'board.create');
  const value = main ? find(board, current)?.label || 'no main version' : current;
  if (current === undefined) missing();
  const by = last?.by || 'The owner';
  throw Object.assign(new Error(by + ' set it to “' + value + '”. Check it and choose again.'),
    { user:true, status:409, clash:{ by, current, value } });
}

export function checkChange(person, id, events, jobs, op, a, revision) {
  person.allowsWrite(id, op);
  const active = activeEvents(events), board = replay(events);
  if (op === 'undo') return undo(active, person, board, jobs);
  if (op === 'restore') person.confirm(id, a, revision);
  if (op === 'board.rename' || op === 'main.set' || op === 'version.edit' && a.title !== undefined)
    clash(active, board, op, a);
  if (op.startsWith('note.') || op === 'review.set') {
    const v = find(board, a.id);
    if (!v || v.status === 'dropped' && !person.allows('history', id)) missing();
    if (op === 'note.edit' || op === 'note.hide') {
      const author = active.find(e => e.op === 'note.add' && e.args.id === a.id && e.args.noteId === a.noteId);
      if (!v.notes.some(n => n.id === a.noteId) || author?.actor !== person.id)
        fail('Only the writer can change this note.', 403);
      if (op === 'note.edit' && typeof a.was !== 'string') fail('Check the original note first.', 409);
    }
  }
  if (op === 'version.add') {
    for (const item of a.items) {
      if (!item.file || !item.from) continue;
      const source = find(board, item.from.versionId)?.items.find(i => i.id === item.from.itemId);
      if (!source || source.file !== item.file) missing();
      // A copy can narrow the selection, never expand it.
      item.name = source.name;
      if (source.include) {
        const selected = new Set([source.file, ...(item.include || source.include.map(i => i.file))]);
        item.include = source.include.filter(i => selected.has(i.file));
        if (item.include.length !== selected.size) missing();
      } else delete item.include;
    }
  }
  if (op === 'request.cancel' || op === 'version.add' && a.requestId)
    person.job(id, events, op === 'request.cancel' ? a.id : a.requestId, 'claim');
}

// What each action may carry. Anything else a person sends is left out of the board's history.
const fields = {
  'board.create': ['title'], 'board.rename': ['title', 'was'],
  'version.add': ['title', 'summary', 'parents', 'requestId', 'items'],
  'version.edit': ['id', 'title', 'summary', 'was'], 'version.status': ['id', 'ids', 'status'],
  'main.set': ['id', 'was'], 'review.set': ['id', 'on', 'itemIds'],
  'note.add': ['id', 'text', 'itemId'], 'note.edit': ['id', 'noteId', 'text', 'was'], 'note.hide': ['id', 'noteId'],
  'request.add': ['type', 'from', 'count', 'instructions', 'keep', 'notesInInstructions', 'ai', 'model'],
  'request.cancel': ['id'], undo: ['revision', 'seen'], restore: ['to', 'confirm', 'revision', 'seen'],
};

export function clean(person, id, op, args, options) {
  person.allowsWrite(id, op);
  args = Object.fromEntries((fields[op] || []).filter(k => args?.[k] !== undefined).map(k => [k, args[k]]));
  if (JSON.stringify(args).length > (op === 'version.add' ? 2 * 1024 ** 2 : 40000))
    fail('This is too long. Add it as a file instead.', 413);
  const a = JSON.parse(JSON.stringify(args, (k, v) =>
    ['actor','by','at','createdAt','updatedAt','author','time','timestamp','retryOf','attempt','label','format'].includes(k) ? undefined : v));
  if (op === 'version.add') {
    if (a.requestId && !options.deferFinish) fail('Run the request to add a result.');
    a.items = a.items.map(i => {
      const item = {};
      for (const k of ['kind','part','name','type','file','url','text']) {
        if (i[k] != null) {
          if (typeof i[k] !== 'string') fail('Check the version parts.');
          item[k] = i[k];
        }
      }
      if (i.id) item.id = identifier(i.id);
      if (i.from) item.from = { versionId: identifier(i.from.versionId), itemId: identifier(i.from.itemId) };
      if (item.file && item.from && Array.isArray(i.include))
        item.include = i.include.map(entry => typeof entry === 'string' ? entry : entry?.file);
      if (item.file && !item.from && !options.deferFinish) person.files(id, item, i.include);
      return item;
    });
  }
  return a;
}

export function project(person, events, jobs, { revision, history, at, lost }) {
  const board = replay(events, at), active = activeEvents(events, at);
  const full = person.allows('history', board.id);
  if ((at || history) && !full) denied();
  if (history) {
    const privateTicks = new Set(events.filter(e => e.op === 'review.set' && e.actor !== person.id).map(e => e.id));
    return story(events).filter((_, n) => !privateTicks.has(events[n].id) && !privateTicks.has(events[n].target));
  }
  const own = lastOwn(active, person, board);
  const data = { board, role: person.boardRole(board.id), revision, canUndo: !!own, undoText: '' };
  if (full) {
    data.jobs = jobs;
    data.historyLength = events.length;
    if (at) data.changed = events.at(-1).id !== at;
    if (lost?.length) Object.assign(data, { lost, damaged: lost.length });
    if (at) data.newer = replay(events).versions.filter(v => !find(board, v.id)).length;
  } else {
    delete board.requests;
    board.versions = board.versions.filter(v => v.status !== 'dropped');
  }
  if (!person.forTicket && !at && own) {
    try { undo(active, person, board, jobs); }
    catch (error) {
      if (!error.user) throw error;
      data.canUndo = false;
      data.undoReason = error.message;
    }
  }
  if (!own) data.undoReason = 'There is nothing of yours to undo.';
  const rounds = new Map();
  for (const v of board.versions) {
    v.reviewed = [];
    if (full) continue;
    if (!rounds.has(v.round)) rounds.set(v.round, { number: rounds.size + 1, count: 0 });
    const round = rounds.get(v.round);
    const label = round.number + letter(round.count++);
    if (v.title === 'Version ' + v.label) v.title = 'Version ' + label;
    v.round = round.number;
    v.label = label;
    if (!person.notes(board.id)) v.notes = [];
    const visible = p => !!find(board, p);
    if (v.parents.some(p => !visible(p)) || v.items.some(i => i.from && !visible(i.from.versionId)))
      v.origin = "From a version that isn't shared";
    v.parents = v.parents.filter(visible);
    for (const item of v.items) {
      if (item.from && !visible(item.from.versionId)) item.from = null;
      if (!person.forTicket) delete item.include;
    }
  }
  data.undoLabel = undoLabel(own, board);
  const dropped = new Set();
  for (const { op, args: a, actor, by } of active) {
    if (op === 'main.set') {
      board.mainBy = by;
      const v = find(board, a.id);
      if (v && dropped.delete(a.id)) v.statusBy = by;
    }
    if (op === 'version.status') for (const id of a.ids || [a.id]) {
      const v = find(board, id);
      if (v) v.statusBy = by;
      if (a.status === 'dropped') dropped.add(id);
      else dropped.delete(id);
    }
    if (actor !== person.id) continue;
    if (op === 'note.add') {
      const note = find(board, a.id)?.notes.find(n => n.id === a.noteId);
      if (note) note.mine = true;
    }
    if (op === 'review.set' || op === 'main.set' || op === 'version.status' && a.status !== 'open') {
      for (const id of op === 'version.status' ? a.ids || [a.id] : [a.id]) {
        const v = find(board, id);
        if (!v) continue;
        const ids = v.items.map(i => i.id).filter(i => op !== 'review.set' || !a.itemIds || a.itemIds.includes(i));
        v.reviewed = op === 'review.set' && !a.on ? v.reviewed.filter(i => !ids.includes(i)) : [...new Set([...v.reviewed, ...ids])];
      }
    }
  }
  return data;
}
