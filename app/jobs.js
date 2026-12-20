// Entries are snapshots of an attempt. Board edits never rewind them.
const refuse = message => { throw Object.assign(new Error(message), { user: true, status: 409 }); };

export function waiting(e) {
  return { id: e.id, requestId: e.args.id, state: 'waiting', at: e.at, by: e.by, tool: '', attempt: 1, versionIds: [] };
}

export function jobsFor(events, entries) {
  const jobs = Object.create(null);
  for (const e of events) {
    const a = e.args;
    if (e.op === 'request.add') {
      jobs[a.id] = waiting(e);
    } else if (e.op === 'version.add' && jobs[a.requestId]) {
      const job = jobs[a.requestId];
      job.versionIds.push(a.id);
      Object.assign(job, { state: 'done', by: e.by, tool: e.by, at: e.at });
    } else if (e.op === 'request.cancel' && jobs[a.id]) {
      Object.assign(jobs[a.id], { state: 'stopped', at: e.at });
    }
  }
  for (const entry of entries) {
    if (!entry.requestId || !Number.isInteger(entry.attempt) || !['waiting', 'working', 'done', 'failed', 'stopped'].includes(entry.state))
      refuse('Check the job history.');
    // Older writers only record the answer or cancellation in board history.
    const previous = jobs[entry.requestId];
    if (entry.attempt === 1 && entry.state === 'waiting' && ['done', 'stopped'].includes(previous?.state)) continue;
    jobs[entry.requestId] = { versionIds: [], ...entry };
  }
  return jobs;
}

export function transition(job, action, options, stamp) {
  if (!job) refuse('That request is not on this board.');
  const { state, attempt, requestId, tool } = job;
  const by = options.by || options.tool || 'You';
  if (options.attempt != null && options.attempt !== attempt) refuse('That attempt has ended. Check the request again.');
  const base = { ...stamp, requestId, by, attempt };
  if (action === 'retry' && options.expectedAttempt != null &&
      (options.expectedAttempt !== attempt || state !== 'failed'))
    refuse('This request has changed. Check the board before trying again.');
  if (action === 'retry' && ['done', 'stopped', 'failed'].includes(state))
    return { ...base, state: 'waiting', tool: '', attempt: attempt + 1, versionIds: [] };
  if (action === 'claim' && state === 'waiting')
    return { ...base, state: 'working', tool: options.tool || by, versionIds: [],
      ...(options.model && { model: options.model }), ...(options.pid && { pid: options.pid }),
      ...(options.worker && { worker: options.worker }) };
  if (state === 'working' && (action === 'claim' || action === 'retry' ||
      (action !== 'stop' && (options.tool || by) !== tool))) refuse(tool + ' is working on this request.');
  if (action === 'stop' && ['working', 'waiting'].includes(state))
    return { ...job, ...base, state: 'stopped' };
  if (state !== 'working') refuse(state === 'waiting' ? 'Take this request first.' : 'This request has ended. Use retry to try again.');
  const next = { ...job, ...base };
  for (const key of ['sent', 'estimate', 'cost', 'versionIds']) {
    if (options[key] !== undefined) next[key] = options[key];
  }
  if (action === 'fail') {
    next.error = options.error || 'The request failed.';
    if (options.uncertain || options.sent) next.error += ' It may have been charged.';
    return { ...next, state: 'failed' };
  }
  if (action === 'finish') {
    if (new Set(next.versionIds).size < options.count) refuse('Save all the requested versions first.');
    return { ...next, state: 'done' };
  }
  if (action === 'progress') return next;
  refuse('Choose a valid job action.');
}
