import { media, resultName } from '../../app/media.js';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { append, makeEvent, find, replay } from '../../app/core.js';
import { fail, identifier, mime, segment } from '../files.mjs';
import * as fake from './fake.mjs';
import { hide, hideObject, hold } from '../keys.mjs';
import { createSpend } from '../spend.mjs';

function checkName(name) {
  if (!resultName(segment(name)))
    fail('Choose a web page, SVG, Markdown, CSV, code or plain text file.');
}

function checkSize(size) {
  if (size > 2 * 1024 ** 2) fail('Choose a file up to 2 MB.');
}

function checkText(text) {
  if (typeof text !== 'string' || text.includes('\0') || !text.isWellFormed())
    fail('Choose a file containing valid UTF-8 text.');
  checkSize(Buffer.byteLength(text));
}

// Build a new object field by field. A board item can carry arbitrary extra information.
async function input(lib, id, requestId) {
  const { events } = await lib.load(id);
  const draft = typeof requestId === 'object' && requestId;
  const board = replay(draft ? append(events, makeEvent('request.add', draft)) : events);
  const request = draft ? board.requests.at(-1) : board.requests.find(r => r.id === requestId);
  if (!request) fail('That request is no longer on this board.');
  const { type, count, instructions, from: versionIds, keep } = request;
  const notes = [], files = [], leftOut = [];
  const picks = keep.flatMap(choice => choice.picks);
  for (const versionId of versionIds) {
    identifier(versionId);
    const version = find(board, versionId);
    const chosen = itemId => !keep.length || picks.some(p => p.versionId === versionId && p.itemId === itemId);
    for (const item of version.items) {
      if (!chosen(item.id)) continue;
      try {
        const itemId = identifier(item.id);
        const name = item.file ? item.file.split('/').at(-1) : item.name || 'text.txt';
        if (item.kind !== 'file' || !['csv', 'code'].includes(media({ name: segment(name), type: item.type }).view))
          checkName(name);
        let text = item.text;
        if (item.file) {
          const saved = await lib.openFile(id, item.file);
          checkSize(saved.size);
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await saved.read());
        } else if (item.kind !== 'text') fail('Choose a version with pages, SVG, Markdown, CSV, code or plain text.');
        checkText(text);
        files.push({ versionId, itemId, part: item.part, name, text });
      } catch (err) {
        const why = err.user ? err.message : 'Could not read this file as UTF-8 text.';
        leftOut.push({ part: item.part, why });
      }
    }
    const included = files.filter(f => f.versionId === versionId);
    if (!included.length) continue;
    for (const { itemId, text } of request.notesInInstructions ? [] : version.notes) {
      if (itemId && !included.some(f => f.itemId === itemId)) continue;
      notes.push({ versionId, itemId, text });
    }
  }
  if (!files.length) fail(leftOut[0]?.why || 'Choose parts from the requested versions.');
  return hideObject({ job: { type, count, instructions, versionIds, notes, files }, leftOut });
}

export async function estimateRequest(lib, id, requestId, { plug, model, signal }) {
  const { job } = await input(lib, id, requestId);
  job.model = model;
  return { estimate: await plug.estimate(job, false, signal), usual: await plug.estimate(job, true) };
}

function record(job) {
  return { ...job, files: job.files.map(({ text, ...file }) => ({
    ...file, size: Buffer.byteLength(text), hash: createHash('sha256').update(text).digest('hex'),
  })) };
}

async function saveFiles(lib, id, files) {
  if (!Array.isArray(files) || !files.length) fail('The AI returned no files. Check the request.');
  for (const file of files) {
    checkName(file.name);
    checkText(file.text);
  }
  const items = [];
  for (const { name, text } of files) {
    const stream = Readable.from([Buffer.from(text)]);
    stream.headers = { 'content-length': Buffer.byteLength(text) };
    items.push(await lib.upload(id, name, mime(name), stream));
  }
  return items;
}

export async function runRequest(lib, id, requestId, options = {}) {
  const release = hold(options.key);
  try { return await attemptRequest(lib, id, requestId, options); }
  finally { release(); }
}

async function attemptRequest(lib, id, requestId, {
  plug = fake, signal = new AbortController().signal, key, model, maximum, retry = false, expectedAttempt,
  spend = createSpend(lib.libraryPath),
} = {}) {
  if (plug.id === fake.id && process.env.STUDIO_AI_FAKE !== '1') fail('Set STUDIO_AI_FAKE=1 to run the sample.');
  const paid = ['claude', 'openrouter'].includes(plug.id);
  const { attempt } = await lib.claim(id, requestId, {
    tool: plug.id, by: plug.name, model, retry, expectedAttempt, worker: spend.worker, pid: paid && !spend.worker ? process.pid : undefined,
  });
  const owner = { attempt, tool: plug.id, by: plug.name };
  let reservation, slot, started = false, cost, timer, seen, unreadable = false;
  // Another process can stop the same request through the shared job log.
  const cancel = new AbortController();
  if (paid) signal = AbortSignal.any([signal, cancel.signal]);
  async function checkStop(previousSize) {
    try {
      const { jobSize } = await lib.sizes(id);
      if (previousSize !== jobSize) {
        const current = (await lib.load(id)).jobs[requestId];
        if (current.attempt !== attempt || current.state !== 'working') return cancel.abort();
      }
      if (!signal.aborted) timer = setTimeout(checkStop, 300, jobSize);
    } catch { cancel.abort(); }
  }
  try {
    signal.throwIfAborted();
    const { job, leftOut } = await input(lib, id, requestId);
    if (model) job.model = model;
    const estimate = await plug.estimate(job, false, signal);
    signal.throwIfAborted();
    if (maximum != null && estimate > maximum) fail('The price went up. Open Ask to check the new price.');
    if (paid) slot = reservation = await spend.reserve(estimate, { board: id, requestId, attempt });
    const sent = record(job);
    if (leftOut.length) sent.leftOut = leftOut;
    await lib.progress(id, requestId, { ...owner, estimate, sent });
    if (paid) timer = setTimeout(checkStop, 300);
    let saved = 0;
    async function onPart(part) {
      signal.throwIfAborted();
      part = hideObject(part);
      if (saved >= job.count || typeof part?.title !== 'string') fail('Check the versions returned by the AI.');
      const items = await saveFiles(lib, id, part.files);
      signal.throwIfAborted();
      await lib.act(id, 'version.add', { title: part.title, items, requestId }, { ...owner, deferFinish: true });
      saved++;
    }
    signal.throwIfAborted();
    spend.beforeSend?.(slot);
    started = true;
    const answer = await plug.run(job, { key, signal, onPart, attempt, onBill: n => { if (Number.isNaN(n)) unreadable = true; else seen = Math.max(seen ?? 0, n); } });
    const { results } = answer;
    cost = answer.cost;
    if (reservation && cost != null) {
      await spend.settle(reservation, cost);
      reservation = null;
    }
    // A plug may stream a prefix of its final results, or return them all together.
    for (const result of results.slice(saved)) await onPart(result);
    signal.throwIfAborted();
    return await lib.finish(id, requestId, { ...owner, cost });
  } catch (err) {
    cost ??= err.cost;
    if (reservation && (!started || cost != null)) {
      try { await spend.settle(reservation, started ? cost : 0); }
      catch { err = { user: true, message: spend.worker ? 'Try again.' : 'Could not record the cost. Check spend.jsonl.', uncertain: started }; }
    }
    const current = (await lib.load(id)).jobs[requestId];
    if (current.attempt !== attempt || current.state !== 'working') return current;
    if (signal.aborted || err.name === 'AbortError') return lib.stop(id, requestId, owner);
    const error = err.user ? err.message : err.uncertain ? 'The connection was lost.' : 'The request failed. Check the files and instruction.';
    return lib.fail(id, requestId, { ...owner, error: hide(error), cost, uncertain: err.uncertain });
  } finally {
    if (slot && (seen !== undefined || unreadable)) await spend.observe?.(slot, seen ?? 0, unreadable);
    if (slot) spend.release?.(slot);
    clearTimeout(timer);
    cancel.abort();
  }
}
