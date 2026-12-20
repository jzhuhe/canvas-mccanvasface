import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { layout, requestFrame } from '../app/canvas.js';

test('each result replaces its connected placeholder in place, even with a second request', t => {
  t.after(() => { delete globalThis.matchMedia; });
  for (const narrow of [true, false]) {
    globalThis.matchMedia = () => ({ matches: narrow });
    const parent = { id: 'a', round: 1, parents: [] };
    const requests = ['one', 'two'].map((id, i) => ({ id, from: ['a'], round: 2,
      createdAt: String(i), status: 'waiting', count: 3 }));
    const board = { versions: [parent], requests };
    const jobs = { two: { state: 'working', versionIds: [] } };
    const draw = () => layout(board, narrow ? 168 : 232, 146, 38, jobs);
    const before = draw();
    assert.equal(before.edges.length, 6);
    const width = narrow ? 390 : 1440, w = narrow ? 168 : 232;
    const { x, y, z } = requestFrame(before.positions, requests[1], width, 550, w, 146);
    for (const id of ['a', 'two', 'two:1', 'two:2']) {
      const node = before.positions.get(id);
      assert.ok(x + (node.x - w / 2) * z >= 15 && x + (node.x + w / 2) * z <= width - 15);
      assert.ok(y + node.y * z >= 15 && y + (node.y + 146) * z <= 535);
    }
    board.versions.push({ id: 'b', round: 2, parents: ['a'], createdAt: '3' });
    jobs.two.versionIds.push('b');
    const after = draw();
    assert.equal(after.edges.length, 6);
    const place = (seen, id) => { const { x, y } = seen.positions.get(id); return [x, y]; };
    assert.deepEqual(place(after, 'b'), place(before, 'two'));
    assert.deepEqual(place(after, 'two'), place(before, 'two:1'));
    jobs.two.state = 'stopped';
    assert.equal(draw().edges.length, 4);
    board.versions.pop();
    assert.equal(draw().edges.length, 3);
  }
});

test('the board reads left to right, spreads out, comes together, and gives every start its own row', t => {
  t.after(() => { delete globalThis.matchMedia; });
  for (const narrow of [true, false]) {
    globalThis.matchMedia = () => ({ matches: narrow });
    const w = narrow ? 168 : 232, h = 146, family = (k, n) => [{ id: k, round: 1, parents: [] },
      ...Array.from({ length: n }, (_, i) => ({ id: k + i, round: 2, parents: [k] })), { id: k + 'x', round: 3, parents: [k + 0] }];
    const draw = versions => layout({ versions, requests: [] }, w, h, 38), middle = (seen, id) => seen.positions.get(id).y;
    const many = draw('abcdefg'.split('').flatMap((k, i) => family(k, 2 + i % 2))), cards = [...many.positions.values()];
    assert.equal(cards.length, 31);
    for (const [i, a] of cards.entries()) {
      assert.ok(a.x - w / 2 >= many.left - 1 && a.x + w / 2 <= many.right + 1 && a.y >= -1 && a.y + h <= many.bottom + 1);
      for (const b of cards.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= w || Math.abs(a.y - b.y) >= h, a.v.id + ' covers ' + b.v.id);
    }
    for (const { parent, child } of many.edges) assert.equal(Math.round(child.x - parent.x), w + 38);
    const two = draw([...family('a', 2), ...family('b', 2)]);
    assert.ok(two.positions.get('b').y > two.positions.get('a1').y);
    // One start spreads out above and below its own line, and a combined version comes back to that line.
    const diamond = draw([{ id: 's', round: 1, parents: [] }, ...['p', 'q', 'r'].map(id => ({ id, round: 2, parents: ['s'] })), { id: 'z', round: 3, parents: ['p', 'q', 'r'] }]);
    assert.ok(middle(diamond, 'p') < middle(diamond, 's') && middle(diamond, 'r') > middle(diamond, 's'));
    assert.equal(Math.round(middle(diamond, 'z')), Math.round(middle(diamond, 's')));
    // Going back to the first version and asking again puts the new one beside it, not at the far end.
    const late = draw([{ id: 's', round: 1, parents: [] }, { id: 'p', round: 2, parents: ['s'] }, { id: 'q', round: 3, parents: ['p'] }, { id: 'new', round: 4, parents: ['s'] }]);
    assert.equal(late.positions.get('new').x, late.positions.get('p').x);
    // A dropped version gets smaller and takes less room, unless something came from it.
    const drop = (id, more = []) => draw([{ id: 's', round: 1, parents: [] }, ...['p', 'q'].map(x => ({ id: x, round: 2, parents: ['s'], status: x === id ? 'dropped' : 'open' })), ...more]);
    assert.ok(drop('q').bottom < drop().bottom && drop('q').positions.get('q').scale < 1);
    assert.equal(drop('q', [{ id: 'c', round: 3, parents: ['q'] }]).positions.get('q').scale, 1);
  }
});

// A screen that asks for a helper nobody hands it only breaks when someone presses the button.
test('every screen is handed everything it asks for', async () => {
  const read = file => readFile(new URL('../app/' + file, import.meta.url), 'utf8');
  const names = text => text.split(',').map(n => n.trim()).filter(Boolean);
  const given = new Set(names((await read('main.js')).match(/const context=\{([^}]+)\}/)[1]));
  for (const file of await readdir(new URL('../app/screens/', import.meta.url))) {
    const asked = names((await read('screens/' + file)).match(/export function create\w+\(\{([^}]+)\}\)/)[1]);
    assert.deepEqual(asked.filter(n => !given.has(n)), [], file);
  }
});
