import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSpend } from '../lib/spend.mjs';

const folder = () => mkdtemp(join(tmpdir(), 'studio-spend-'));

test('two boards share the last dollar and settlement replaces only its own reservation', async () => {
  const root = await folder();
  const first = createSpend(root), second = createSpend(root);
  assert.equal((await first.status()).limit, 5);
  const id = await first.reserve(4);
  const both = await Promise.allSettled([first.reserve(0.75), second.reserve(0.75)]);
  assert.equal(both.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(both.find(r => r.status === 'rejected').reason.message, /\$0\.25 left/);
  assert.equal((await createSpend(root).status()).spend, 4.75);
  assert.equal((await first.status()).held, 4.75);
  await second.settle(id, 0.1);
  assert.equal((await first.status()).held, 0.75);
  assert.equal((await first.status()).spend, 0.85);
  await assert.rejects(first.settle(id, 0));
  await assert.rejects(first.reserve(-1));
  await assert.rejects(first.reserve(Infinity));
  await assert.rejects(second.setLimit('0'));
  await first.setLimit(0);
  await assert.rejects(second.reserve(0.000000001), /\$0 left/);
});

test('late costs stay with the original month and damaged ledgers block new sends', async () => {
  const root = await folder();
  const settings = join(root, 'settings.json');
  await writeFile(settings, '{"other":true}');
  let now = new Date('2026-12-31T23:59:59Z');
  const book = createSpend(root, () => now);
  await book.setLimit(0.30);
  assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), { other: true, limit: 0.30 });
  const id = await book.reserve(0.1);
  await book.reserve(0.2);
  assert.equal((await book.status()).left, 0);
  now = new Date('2027-01-01T00:00:00Z');
  await book.settle(id, 0.01);
  assert.equal((await book.status()).spend, 0);
  await book.reserve(0.30);
  await appendFile(join(root, 'spend.jsonl'), '{"type":');
  await assert.rejects(book.reserve(0.01));
});
