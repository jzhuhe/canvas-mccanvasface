import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../app/core.js';

const item = (part, text) => ({ part, kind: 'text', text });
function start() {
  let ev = [];
  const go = (op, args) => { const e = C.makeEvent(op, args); ev = C.append(ev, e); return e.args.id; };
  go('board.create', { title: 'Test' });
  const undo = () => go('undo', { seen: ev.at(-1).id });
  return { go, undo, get events() { return ev; }, get board() { return C.replay(ev); } };
}

test('branch, combine and labels', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one'), item('Price', 'p1')] });
  const b = s.go('version.add', { items: [item('Home', 'two')] });
  const c = s.go('version.add', { parents: [a], items: C.copyItems(C.find(s.board, a)) });
  const d = s.go('version.add', { parents: [b], items: [item('Home', 'x')] });
  assert.deepEqual(s.board.versions.map((v) => v.label), ['1A', '1B', '2A', '2B']);
  const items = C.combineItems(s.board, [
    { part: 'Home', picks: [{ versionId: d, itemId: C.find(s.board, d).items[0].id }] },
    { part: 'Price', picks: [{ versionId: c, itemId: C.find(s.board, c).items[1].id }] }]);
  const m = s.go('version.add', { parents: [c, d], items });
  const v = C.find(s.board, m);
  assert.deepEqual(v.parents, [c, d]);
  assert.equal(v.label, '3A');
  assert.equal(v.items[1].from.versionId, c);
  assert.deepEqual(new Set(C.ancestors(s.board, m)), new Set([a, b, c, d]));
  const back = s.go('version.add', { parents: [b], items: [item('Home', 'again')] });
  assert.equal(C.find(s.board, back).label, '4A', 'going back to an old version starts a fresh round');
});

test('undo steps back repeatedly and a new action works after it', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  s.go('version.status', { id: a, status: 'picked' });
  s.go('note.add', { id: a, text: 'Best colour' });
  s.undo();
  assert.equal(C.find(s.board, a).notes.length, 0);
  assert.equal(C.find(s.board, a).status, 'picked');
  s.undo();
  assert.equal(C.find(s.board, a).status, 'open');
  s.go('version.status', { id: a, status: 'dropped' });
  s.undo();
  assert.equal(C.find(s.board, a).status, 'open');
  s.undo();
  assert.equal(s.board.versions.length, 0);
  assert.equal(C.canUndo(s.events), false);
});

test('main cannot be dropped, and making a dropped version main brings it back', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  const b = s.go('version.add', { items: [item('Home', 'two')] });
  s.go('main.set', { id: a });
  assert.throws(() => s.go('version.status', { id: a, status: 'dropped' }), /main version/);
  s.go('version.status', { id: b, status: 'dropped' });
  s.go('main.set', { id: b });
  assert.equal(C.find(s.board, b).status, 'picked');
});

test('review counts by version and by part', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one'), item('Price', 'p')] });
  s.go('version.add', { items: [item('Home', 'two')] });
  s.go('review.set', { id: a, itemIds: [C.find(s.board, a).items[0].id], on: true });
  assert.equal(C.reviewState(C.find(s.board, a)).state, 'part');
  const r = C.reviewSummary(s.board);
  assert.equal(r.waiting.length, 2);
  assert.deepEqual(r.parts.map((p) => [p.part, p.done, p.total]), [['Home', 1, 2], ['Price', 0, 1]]);
});

test('requests finish when all versions arrive', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  const r = s.go('request.add', { type: 'branch', from: [a], count: 2, instructions: 'bolder' });
  s.go('version.add', { parents: [a], requestId: r, items: [item('Home', 'x')] });
  assert.equal(s.board.requests[0].status, 'waiting');
  s.go('version.add', { parents: [a], requestId: r, items: [item('Home', 'y')] });
  assert.equal(s.board.requests[0].status, 'done');
  assert.throws(() => s.go('request.add', { type: 'combine', from: [a] }), /at least two/);
});

test('word changes', () => {
  assert.deepEqual(C.diffWords('a red cat', 'a blue cat').map((x) => x.type), ['same', 'removed', 'added', 'same']);
});

test('undo treats going back as one step', () => {
  const s = start();
  for (const title of ['B', 'C']) s.go('board.rename', { title });
  s.go('restore', { to: s.events[1].id });
  assert.equal(s.board.title, 'B');
  s.go('board.rename', { title: 'D' });
  const seen = [];
  for (let i = 0; i < 4; i++) { s.undo(); seen.push(s.board.title); }
  assert.deepEqual(seen, ['B', 'C', 'B', 'Test']);
});

test('undo is refused when someone else changed the board first', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  const seen = s.events.at(-1).id;
  s.go('note.add', { id: a, text: 'from another window' });
  assert.throws(() => s.go('undo', { seen }), /changed a moment ago/);
  assert.equal(C.find(s.board, a).notes.length, 1);
});

test('a long history with many returns stays quick', () => {
  const s = start();
  for (let i = 0; i < 40; i++) { s.go('board.rename', { title: 'T' + i }); s.go('restore', { to: s.events.at(-2).id }); s.undo(); }
  const t = performance.now();
  assert.equal(C.story(s.events).length, 121);
  s.board;
  assert.ok(performance.now() - t < 100);
});

test('a request only takes its own originals, its own number, and nothing once cancelled', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  const b = s.go('version.add', { items: [item('Home', 'two')] });
  const r = s.go('request.add', { type: 'branch', from: [a], count: 1 });
  assert.throws(() => s.go('version.add', { parents: [b], requestId: r, items: [item('Home', 'x')] }), /other versions/);
  const v = s.go('version.add', { requestId: r, items: [item('Home', 'x')] });
  assert.deepEqual(C.find(s.board, v).parents, [a]);
  assert.throws(() => s.go('version.add', { requestId: r, items: [item('Home', 'y')] }), /already finished/);
  const r2 = s.go('request.add', { type: 'branch', from: [b], count: 1 });
  s.go('request.cancel', { id: r2 });
  assert.throws(() => s.go('version.add', { requestId: r2, items: [item('Home', 'y')] }), /cancelled/);
});

test('asking the AI leaves the originals undecided and not reviewed', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  s.go('request.add', { type: 'branch', from: [a], count: 2, instructions: 'x' });
  const v = C.find(s.board, a);
  assert.equal(v.status, 'open');
  assert.equal(C.reviewState(v).state, 'new');
});

test('several versions change in one step, and the history names what was undone', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  const b = s.go('version.add', { items: [item('Home', 'two')] });
  s.go('version.status', { ids: [a, b], status: 'dropped' });
  s.undo();
  assert.deepEqual(s.board.versions.map((v) => v.status), ['open', 'open']);
  assert.deepEqual(C.story(s.events).slice(-2).map((e) => e.text), ['Dropped 1A and 1B', 'Undid: dropped 1A and 1B']);
});

test('a branch starts the next round once every version of the newest one is dropped', () => {
  const s = start();
  const add = (...parents) => s.go('version.add', { parents, items: [item('Home', 'x')] });
  const label = (id) => C.find(s.board, id).label;
  const one = add(), two = add(one), three = add(two), four = add(three);
  assert.equal(label(add(three)), '4B', 'round 4 is still open');
  s.go('version.status', { ids: [four], status: 'dropped' });
  assert.equal(label(add(three)), '4C', 'one version of round 4 is left');
  s.go('version.status', { ids: s.board.versions.filter((v) => v.round === 4).map((v) => v.id), status: 'dropped' });
  assert.equal(label(add(three)), '5A');
  s.undo();
  s.go('request.add', { type: 'branch', from: [three], count: 1 });
  assert.equal(s.board.requests[0].round, 5);
});

test('boards saved before that rule keep their labels', () => {
  const ev = (id, op, args) => ({ id, at: '2026-12-18T12:00:00.000Z', by: 'You', op, args });
  const add = (id, ...parents) => ev('e' + id, 'version.add', { id, parents, items: [{ id: 'i' + id, ...item('Home', 'x') }] });
  const events = [ev('e0', 'board.create', { id: 'b', title: 'Old' }), add('a'), add('b', 'a'),
    ev('e1', 'version.status', { ids: ['b'], status: 'dropped' }), add('c', 'a')];
  assert.deepEqual(C.replay(events).versions.map((v) => v.label), ['1A', '2A', '2B']);
  events.push(ev('e2', 'request.add', { id: 'r', type: 'branch', from: ['a'], round: 9 }));
  assert.equal(C.replay(events).requests[0].round, 2, 'a round in an old request was never used');
});

test('going back is refused when something arrived in between, and the check is not saved', () => {
  const s = start();
  const point = s.events.at(-1).id;
  s.go('version.add', { items: [item('Home', 'one')] });
  const seen = s.events.at(-1).id;
  s.go('version.add', { items: [item('Home', 'two')] });
  assert.throws(() => s.go('restore', { to: point, seen }), /changed a moment ago/);
  s.go('restore', { to: point, seen: s.events.at(-1).id });
  assert.equal(s.board.versions.length, 0);
  assert.deepEqual(s.events.at(-1).args, { to: point });
  s.undo();
  assert.equal(s.board.versions.length, 2);
});

test('an edit to a note that changed in another window is refused', () => {
  const s = start();
  const a = s.go('version.add', { items: [item('Home', 'one')] });
  s.go('note.add', { id: a, noteId: 'n1', text: 'first' });
  s.go('note.edit', { id: a, noteId: 'n1', text: 'from window two', was: 'first' });
  assert.throws(() => C.checkNote(s.events, C.makeEvent('note.edit', { id: a, noteId: 'n1', text: 'from window one', was: 'first' })), /Cancel edit/);
  assert.equal(C.find(s.board, a).notes[0].text, 'from window two');
});
