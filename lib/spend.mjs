import { randomUUID } from 'node:crypto';
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail, inside } from './files.mjs';
import { locked } from './saves/folder.mjs';

// Count billionths of a dollar. Round reservations up and available money down.
const scale = 1e9;
function units(value, round = Math.ceil) {
  const amount = round(value * scale);
  if (typeof value !== 'number' || value < 0 || !Number.isSafeInteger(amount))
    fail('Choose a valid amount in US dollars.');
  return amount;
}

export function createSpend(root, now = () => new Date()) {
  async function read(name, fallback) {
    try { return await readFile(await inside(root, name), 'utf8'); }
    catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
  }

  function transact(work) {
    if (!root) fail('This library does not support paid requests.');
    return locked(root, async () => {
      const settings = JSON.parse(await read('settings.json', '{}'));
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) fail('Check settings.json.');
      const limit = settings.limit === undefined ? 5 : settings.limit;
      const cap = units(limit, Math.floor);
      const at = now().toISOString(), month = at.slice(0, 7);
      const lines = await read('spend.jsonl', '');
      const calls = new Map();
      for (const line of lines.split('\n')) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        const prior = calls.get(row.id);
        if (row.type === 'reserve' && !prior && row.id && /^\d{4}-\d\d-/.test(row.at)) {
          calls.set(row.id, { month: row.at.slice(0, 7), amount: units(row.estimate), job: row.job });
        } else if (row.type === 'settle' && prior && !prior.settled) {
          prior.amount = units(row.cost);
          prior.settled = true;
        } else fail('Check spend.jsonl before making a paid request.');
      }
      let total = 0;
      for (const call of calls.values()) if (call.month === month) total += call.amount;
      const left = Math.max(0, cap - total) / scale;
      const status = { month, spend: total / scale, limit, left };
      const append = row => appendFile(join(root, 'spend.jsonl'),
        (lines && !lines.endsWith('\n') ? '\n' : '') + JSON.stringify({ ...row, at }) + '\n', { flush: true });
      return work({ settings, calls, status, remaining: cap - total, append });
    }, '.spend-locks');
  }

  return {
    async status(running) {
      const { status, calls } = await transact(({ status, calls }) => ({ status, calls }));
      // Unknown charges still count towards the limit, even when the job has ended.
      let held = 0;
      for (const call of calls.values()) {
        if (call.month !== status.month || call.settled) continue;
        if (!running || (call.job && await running(call.job))) held += call.amount;
      }
      return { ...status, held: held / scale };
    },
    setLimit: limit => transact(async ({ settings, status }) => {
      const cap = units(limit, Math.floor);
      const temp = join(root, 'settings.' + randomUUID());
      await writeFile(temp, JSON.stringify({ ...settings, limit }) + '\n', { flag: 'wx', flush: true });
      await rename(temp, join(root, 'settings.json'));
      return { ...status, limit, left: Math.max(0, cap - Math.round(status.spend * scale)) / scale };
    }),
    reserve: (estimate, job) => transact(async ({ status, remaining, append }) => {
      if (units(estimate) > remaining || status.limit === 0 && estimate > 0)
        fail('The most this request could cost is more than your monthly limit allows. $' + status.left + ' left. Raise the limit or choose a cheaper model.', 409);
      const id = randomUUID();
      await append({ id, type: 'reserve', estimate, job });
      return id;
    }),
    settle: (id, cost) => transact(async ({ calls, append }) => {
      const call = calls.get(id);
      if (!call || call.settled) fail('Check the reservation before recording this cost.');
      units(cost);
      await append({ id, type: 'settle', cost });
    }),
  };
}
