import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { fail } from '../lib/files.mjs';

const dollar = 1e9, lifetime = dollar;

export function immediate(db, work) {
  let started = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    started = true;
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (started) db.exec('ROLLBACK');
    if (busy(error)) fail('Try again.', 503);
    throw error;
  }
}

export function initLedger(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER DEFAULT 0, cap INTEGER DEFAULT 0
      CHECK(cap>=0 AND cap<500000000000), generation INTEGER DEFAULT 0, confirmed INTEGER DEFAULT 0);
    INSERT OR IGNORE INTO demo(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS workers(id TEXT PRIMARY KEY, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY, person TEXT NOT NULL, reserved INTEGER NOT NULL CHECK(reserved>=0),
      cost INTEGER CHECK(cost>=0), worker TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS byPerson ON ledger(person);
  `);
  if (db.prepare("SELECT 1 FROM pragma_table_info('ledger') WHERE name='pid'").get()) {
    db.exec('ALTER TABLE ledger RENAME COLUMN pid TO worker; UPDATE ledger SET worker=NULL');
  }
  db.exec('CREATE INDEX IF NOT EXISTS running ON ledger(worker) WHERE worker IS NOT NULL');
}

const silence = 60000;

export function heartbeat(db) {
  const id = randomUUID();
  const refresh = db.prepare('INSERT OR REPLACE INTO workers VALUES(?,?)');
  refresh.run(id, Date.now());
  const pending = new Set();
  function release(slot) {
    try {
      db.prepare('UPDATE ledger SET worker=NULL WHERE worker=? AND id=?').run(id, slot);
      pending.delete(slot);
    } catch (error) {
      if (!busy(error)) throw error;
      pending.add(slot);
    }
  }
  let timer;
  function beat() {
    try {
      refresh.run(id, Date.now());
      for (const slot of pending) release(slot);
    }
    catch (error) { if (!busy(error)) throw error; }
    timer = setTimeout(beat, 5000).unref();
  }
  timer = setTimeout(beat, 5000).unref();
  return { id, release, stop: () => clearTimeout(timer) };
}

export function busy(error) {
  return error.code === 'ERR_SQLITE_ERROR' && [5,6].includes(error.errcode & 255);
}

function units(amount) {
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(Math.ceil(amount * dollar)))
    fail('Check the dollar amount.');
  const nearest = Math.round(amount * dollar);
  return nearest / dollar === amount ? nearest : Math.ceil(amount * dollar);
}

const most = 9e6; // dollars: the largest amount the ledger can hold exactly

export function ledger(db, person = null, server) {
  // A cost must be recorded even when the database is busy for a while.
  async function sure(work) {
    for (let tries = 1;; tries++) {
      try { return immediate(db, work); }
      catch (error) {
        if (error.status !== 503 || tries === 6) throw error; // 503 is how immediate() says busy
        await delay(250);
      }
    }
  }
  const worker = server?.id;
  const settings = () => db.prepare('SELECT * FROM demo').get();
  const off = () => db.exec('UPDATE demo SET enabled=0, generation=generation+1');
  function totals(id) {
    return db.prepare(`SELECT coalesce(sum(coalesce(cost,reserved)),0) AS total,
      coalesce(sum(reserved) FILTER(WHERE cost IS NULL),0) AS held,
      count(worker) AS active FROM ledger` + (id ? ' WHERE person=?' : '')).get(...(id ? [id] : []));
  }
  function reap() {
    // A dead process releases its slot only. Unknown charges count forever.
    db.prepare('DELETE FROM workers WHERE seen<=?').run(Date.now() - silence);
    db.exec('UPDATE ledger SET worker=NULL WHERE worker IS NOT NULL AND worker NOT IN (SELECT id FROM workers)');
  }
  function check(generation) {
    const state = settings();
    if (!state.enabled || !state.cap || generation !== undefined && state.generation !== generation)
      fail('Demo AI is switched off.', 409);
    return state;
  }
  let generation;
  return {
    worker,
    alive: id => !!db.prepare('SELECT 1 FROM workers WHERE id=? AND seen>?').get(id, Date.now() - silence),
    status: () => immediate(db, () => {
      reap();
      const { cap, enabled, confirmed } = settings();
      const { total, held, active } = totals(person);
      const limit = person ? lifetime : cap;
      return { spend: total / dollar, held: held / dollar, limit: limit / dollar,
        left: Math.max(0, limit - total) / dollar, active, enabled: !!enabled && (!person || !!cap), ...(!person && { confirmed }) };
    }),
    setLimit(value) {
      if (person || !/^\d+(\.\d{1,9})?$/.test(String(value)) || Number(value) >= 500)
        fail('Choose a limit from $0 to less than $500.');
      db.prepare('UPDATE demo SET cap=?').run(units(Number(value)));
    },
    switch(on) {
      if (person) fail('Operator only.', 403);
      if (on) db.exec('UPDATE demo SET enabled=1');
      else off();
    },
    watch(controller) {
      generation = check().generation;
      const timer = setInterval(() => {
        try { check(generation); } catch { controller.abort(); }
      }, 200);
      return () => clearInterval(timer);
    },
    beforeSend(id) {
      check(generation);
      if (!db.prepare('SELECT 1 FROM ledger WHERE id=? AND worker=?').get(id, worker)) fail('Try again.', 503);
    },
    reserve: estimate => immediate(db, () => {
      const { cap } = check(generation);
      const amount = units(estimate);
      if (!db.prepare("SELECT 1 FROM people WHERE id=? AND role='edit' AND confirmed IS NOT NULL").get(person))
        fail('Sign in again.', 403);
      reap();
      if (!worker || !db.prepare('SELECT 1 FROM workers WHERE id=?').get(worker)) fail('Try again.', 503);
      const own = totals(person), all = totals(null);
      if (own.total >= lifetime || amount > lifetime - own.total || !cap || amount > cap - all.total)
        fail('This request would exceed the demo budget.', 409);
      if (own.active >= 2 || all.active >= 6) fail('Too many requests running. Try again later.', 429);
      const id = randomUUID();
      db.prepare('INSERT INTO ledger VALUES(?,?,?,NULL,?,?)').run(id, person, amount, worker, Date.now());
      return id;
    }),
    settle: (id, cost) => sure(() => {
      const amount = units(Math.min(cost, most));
      const row = db.prepare('UPDATE ledger SET cost=? WHERE person=? AND id=? AND cost IS NULL RETURNING reserved')
        .get(amount, person, id);
      if (!row) fail('Check the reservation.');
      if (amount > row.reserved) off();
    }),
    // Any amount the AI company named on the way. More than was set aside, or unreadable: count the worst and stop.
    observe: (id, seen, unreadable) => sure(() => {
      const row = db.prepare('SELECT reserved,cost FROM ledger WHERE id=?').get(id);
      if (!row) return;
      const amount = units(Math.min(seen, most));
      if (amount > row.reserved && amount > (row.cost ?? 0)) db.prepare('UPDATE ledger SET cost=? WHERE id=?').run(amount, id);
      if (unreadable || amount > row.reserved) off();
    }),
    release: server?.release,
  };
}
