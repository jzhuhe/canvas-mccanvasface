import { randomUUID } from 'node:crypto';
import { append, checkNote, makeEvent, replay, resultTitle } from '../app/core.js';
import { transition, waiting } from '../app/jobs.js';
import { revisionArgs, summary } from '../app/prepare.js';
import { fail, identifier, webLink } from './files.mjs';
import { createFolder } from './saves/folder.mjs';
import { hideObject } from './keys.mjs';
export { fail };

function change(job, action, options) {
  return transition(job, action, options, { id: randomUUID(), at: new Date().toISOString() });
}

export function createLibrary(root, person) {
  const { create, edit, ...saves } = root && typeof root === 'object' ? root : createFolder(root);

  async function listBoards() {
    const boards = [];
    for (const { id } of await saves.revisions()) {
      if (person && !person.allows('read', id)) continue;
      try { boards.push(summary(await saves.load(id), person)); }
      catch { if (person) continue; boards.push({ id, title: id, updatedAt: '', versions: 0, waiting: 0, thumb: null, broken: true }); }
    }
    return boards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const jobAction = action => async (id, requestId, options = {}) => {
    if (typeof options === 'string') options = { by: options };
    if (person) options = { ...options, by: person.name };
    const result = await edit(id, ({ events, jobs }) => {
      if (person) person.job(id, events, requestId, action);
      const request = replay(events).requests.find(r => r.id === requestId);
      if (!request && ['claim', 'retry', 'finish'].includes(action)) fail('That request is not on this board.');
      if (action === 'finish') {
        const attempt = jobs[requestId]?.attempt;
        const results = events.filter(e => e.op === 'version.add' && (e.args.requestId || e.args.retryOf) === requestId
          && (e.args.attempt || 1) === attempt).map(e => e.args.id);
        if (options.versionIds?.some(id => !results.includes(id))) fail('Save all the requested versions first.');
        options = { ...options, versionIds: results };
      }
      let job = jobs[requestId];
      const after = [];
      if (action === 'claim' && options.retry) {
        job = change(job, 'retry', options);
        after.push(job);
      }
      after.push(change(job, action, { ...options, count: request?.count }));
      return { after: hideObject(after) };
    });
    return result.jobs[requestId];
  };

  async function act(id, op, args = {}, options = {}) {
    args = hideObject(args);
    options = hideObject(options);
    if (typeof op !== 'string' || !op.includes('.') && !['restore', 'undo'].includes(op)
        || !args || typeof args !== 'object' || Array.isArray(args))
      fail('Choose a valid action.');
    if (person) {
      options.by = person.name;
      args = person.clean(id, op, args, options);
    }
    const creating = op === 'board.create';
    if (creating !== (id === null)) fail('Choose a board for this action.');
    if (creating) {
      const event = makeEvent(op, args, options);
      if (person) event.actor = person.id;
      append([], event);
      id = identifier(event.args.id);
      if (id === 'new') fail('Choose another board id.');
      const data = await create(event);
      person?.created(id);
      return { id, ...data };
    }
    const result = await edit(id, async ({ events: previous, jobs, revision }) => {
      const target = person?.check(id, previous, jobs, op, args, revision);
      if (['undo', 'restore'].includes(op) && (options.requireRevision || args.revision !== undefined))
        args = revisionArgs(previous, revision, op, args);
      const before = [], after = [];
      const event = makeEvent(op, args, options);
      if (person) event.actor = person.id;
      if (target) event.target = target;
      checkNote(previous, event);
      const a = event.args;
      if (op === 'request.add') {
        if (jobs[a.id]) fail('This request needs its own id.');
        after.push(waiting(event));
      } else if (op === 'request.cancel') {
        before.push(change(jobs[a.id], 'stop', options));
      } else if (op === 'version.add' && a.requestId) {
        const board = replay(previous);
        const request = board.requests.find(r => r.id === a.requestId);
        if (request?.type === 'combine' && options.deferFinish && a.title)
          a.title = resultTitle(board, a.title.trim());
        if (!request) fail('That request is not on this board.');
        let job = jobs[a.requestId];
        // Reserve first so a second tool cannot claim the work if saving stops halfway.
        if (job.state === 'waiting') {
          job = change(job, 'claim', options);
          before.push(job);
        }
        a.attempt = job.attempt;
        const versionIds = [...job.versionIds, a.id];
        const finish = !options.deferFinish && versionIds.length >= request.count;
        after.push(change(job, finish ? 'finish' : 'progress', { ...options, versionIds, count: request.count }));
        if (job.attempt > 1 && request.status !== 'waiting') {
          // Older readers reject extra results on closed requests. Keep their original parents.
          if (a.parents?.length && (a.parents.length !== request.from.length || a.parents.some(p => !request.from.includes(p))))
            fail('This request is for other versions. Leave the originals out.');
          a.parents = request.from;
          a.round = request.round;
          a.retryOf = a.requestId;
          delete a.requestId;
        }
      }
      const events = append(previous, event);
      if (op === 'version.add') {
        for (const i of event.args.items) {
          if (i.file !== undefined) await saves.openFile(id, i.file);
          if (i.kind === 'link' || i.url != null) webLink(i.url);
        }
      }
      person?.allowsWrite(id, op);
      return { event: events.at(-1), before, after };
    });
    return { id, ...result };
  }

  return { ...saves, act, listBoards,
    claim: jobAction('claim'), finish: jobAction('finish'), stop: jobAction('stop'), fail: jobAction('fail'),
    progress: jobAction('progress'), retry: jobAction('retry') };
}
