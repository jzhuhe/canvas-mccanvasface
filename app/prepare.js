import { cover } from './media.js';
import { canUndo, find, replay, reviewSummary, story } from './core.js';

export const owner = { name: 'You', role: 'owner' };

// Only the store knows which history line a revision refers to.
export function revisionArgs(events, revision, op, args) {
  if (op !== 'restore' && op !== 'undo') return args;
  if (args.revision !== revision) {
    const next = op === 'undo' ? 'press Undo' : 'go back';
    throw Object.assign(new Error('This board changed a moment ago. Look at the change, then ' + next + ' again.'),
      { user: true, status: 409 });
  }
  return { ...(op === 'restore' ? { to: args.to } : {}), seen: events.at(-1).id };
}

export function prepare(events, jobs, person = owner, { revision = events.length, lost, at, history, since } = {}) {
  if (person.project) return person.project(events, jobs, { revision, lost, at, history, since });
  if (history) return story(events);
  const current = replay(events);
  const last = events.at(-1);
  const data = { board: current, revision, canUndo: canUndo(events),
    undoText: last.op === 'undo' ? story(events).at(-1).text : '', jobs };
  // The open screen asks which versions actually arrived, even across several edits and undos.
  if (Number.isSafeInteger(since) && since >= 0) {
    data.historyLength = events.length;
    data.restored = last.op === 'restore';
    data.added = since ? events.slice(since).filter(e => e.op === 'version.add').map(e => e.args.id) : [];
  }
  if (lost?.length) Object.assign(data, { damaged: lost.length, lost });
  if (at) {
    data.board = replay(events, at);
    data.newer = current.versions.filter(v => !find(data.board, v.id)).length;
    data.changed = last.id !== at;
    data.historyLength = events.length;
    data.recent = story(events).slice(-5).map(({ by, text }) => ({ by, text }));
  }
  return data;
}

export function prepared({ events, jobs, revision, lost }, options, person = owner) {
  return prepare(events, jobs, person, { revision, lost, ...options });
}

export function saved(data, since, person) {
  const { op, args } = data.events.at(-1);
  const made = op === 'note.add' ? args.noteId : ['version.add', 'request.add'].includes(op) ? args.id : null;
  return { ...prepared(data, { since }, person), id: data.id, made };
}

export function summary(data, person) {
  const { board: b } = prepared(data, {}, person);
  const v = find(b, b.mainId) || b.versions.at(-1);
  const thumb = cover(v) ?? null;
  return { id: b.id, title: b.title, updatedAt: b.updatedAt, versions: b.versions.length,
    waiting: reviewSummary(b).waiting.length, thumb, ...(person?.boardRole && thumb && { thumbVersion: v.id }) };
}
