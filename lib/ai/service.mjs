import { fail, identifier } from '../files.mjs';
import * as keys from '../keys.mjs';
import { createSpend } from '../spend.mjs';
import { estimateRequest, runRequest } from './runner.mjs';
import { createClaude, estimate as samplePrice } from './claude.mjs';
import { createOpenRouter } from './openrouter.mjs';
import * as fake from './fake.mjs';

export async function createAI(lib, testBaseURL, account) {
  const options = { baseURL: testBaseURL };
  const offline = !!account || process.env.STUDIO_AI_FAKE === '1' && !testBaseURL;
  const providers = account?.demo ? [account.demo] : offline ? [
    { ...createClaude(), run: fake.run },
    { ...fake, id: 'openrouter', name: 'OpenRouter', models: ['sample', 'sample-fast'],
      estimate: (job, usual) => samplePrice({ ...job, model: 'claude-sonnet-5-5' }, usual) },
  ] : [createClaude(options), createOpenRouter(options)];
  const spend = account?.spend ?? createSpend(lib.libraryPath);
  const vault = account?.keys ?? keys;
  const active = account?.active ?? new Map();
  if (!account) for (const plug of providers) await vault.read(plug.id);
  if (offline && !account?.demo) providers.push(fake);

  function provider(id) {
    const plug = providers.find(p => p.id === id);
    if (!plug) fail('Choose an AI from the list.');
    return plug;
  }

  async function info() {
    if (account?.demo) {
      const status = spend.status();
      const { id, name, models } = account.demo;
      const enabled = status.enabled && !!models.length && !!vault.read(id);
      const offers = enabled && await account.demo.offers().catch(() => null);
      const exhausted = status.left === 0 || status.left < (offers?.minimum ?? 0);
      return { ...status, enabled, exhausted, ais: [{ id, name, models, names:offers?.names, saved: enabled }] };
    }
    const ais = [];
    for (const plug of providers) {
      const { id, name, models } = plug;
      if (plug === fake) {
        ais.push({ id, name, models, saved: false, last4: null, where: 'Sample' });
        continue;
      }
      const key = await vault.read(id);
      let error;
      if (key && plug.refresh) {
        try { await plug.refresh(key); }
        catch { error = 'Could not load prices. Check your key and connection.'; }
      }
      ais.push({ id, name, models: error ? [] : models, saved: !!key,
        last4: key?.slice(-4) ?? null, where: vault.where(id), error });
    }
    const boards = new Map();
    const totals = await spend.status(async ({ board, requestId, attempt }) => {
      if (!boards.has(board)) boards.set(board, await lib.load(board).catch(() => null));
      const job = boards.get(board)?.jobs[requestId];
      if (job?.state !== 'working' || job.attempt !== attempt) return false;
      return alive(job.pid);
    });
    return { ais, ...totals };
  }

  async function settings(method, parts, body) {
    const [, , id, action] = parts;
    if (!id && method === 'GET') return info();
    if (parts.length === 3 && id === 'limit' && method === 'PUT') return spend.setLimit(body.limit);
    if (parts.length === 4 && action === 'key' && id !== fake.id) {
      const plug = provider(id);
      if (method === 'DELETE') await vault.forget(id);
      else if (method === 'PUT') {
        await vault.save(id, body.key);
        await plug.refresh?.(await vault.read(id), true);
      } else fail('Choose Save or Forget.');
      const last4 = await vault.last4(id);
      return { saved: !!last4, last4, where: vault.where(id) };
    }
    fail('Page not found.', 404);
  }

  function alive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (err) { return err.code !== 'ESRCH'; }
  }

  // A dead worker can never finish its claim. Leave its reservation in place.
  async function recover(id, data) {
    let changed = false;
    for (const job of Object.values(data.jobs)) {
      if (job.state !== 'working') continue;
      if (!account?.demo && (!Number.isSafeInteger(job.pid) || job.pid <= 0)) continue;
      if (account && !account.owns(data.events, job.requestId)) continue;
      if (account?.demo ? !job.worker || !spend.alive(job.worker) : !alive(job.pid)) {
        try {
          await lib.fail(id, job.requestId, { tool: job.tool, by: job.by, attempt: job.attempt,
            error: 'The app closed during this request.', uncertain: !!job.sent });
        } catch (failure) { if (failure.status !== 409) throw failure; }
        changed = true;
      }
    }
    return changed ? lib.load(id) : data;
  }

  async function request(method, parts, body) {
    const [, , id, , requestId, action] = parts;
    const preview = parts.length === 5 && requestId === 'estimate' && method === 'POST';
    if (!preview && (parts.length !== 6 || !(method === 'GET' && action === 'estimate'
        || method === 'POST' && ['run', 'stop', 'retry'].includes(action)))) fail('Page not found.', 404);
    const slot = identifier(id) + '/' + identifier(requestId);
    if (account && !preview) account.check(id, (await lib.load(id)).events, requestId);
    if (action === 'stop') {
      const task = active.get(slot);
      if (!task) return lib.stop(id, requestId);
      task.controller.abort();
      return task.result;
    }
    const plug = provider(body.ai ?? account?.demo?.id);
    const key = plug === fake ? undefined : await vault.read(plug.id);
    if (account?.demo && (!key || !plug.models.length)) fail('Demo AI is switched off.', 409);
    if (!key && plug !== fake) fail('Save a key for this AI first.');
    const release = key ? keys.hold(key) : () => {};
    const controller = new AbortController();
    let unwatch;
    try {
      unwatch = spend.watch?.(controller);
      await plug.refresh?.(key);
      const model = body.model ?? plug.models[0];
      if (!plug.models.includes(model)) fail('Choose a model from the list.');
      if (preview || action === 'estimate') {
        const prices = await estimateRequest(lib, id, preview ? body.draft || {} : requestId, { plug, model, signal: controller.signal });
        const status = await spend.status();
        if (account?.demo) status.exhausted = status.left === 0 || status.left < plug.catalog().minimum;
        return { ...prices, ...status };
      }
      await recover(id, await lib.load(id));
      if (active.has(slot)) fail(active.get(slot).name + ' is working on this request.', 409);
      const result = runRequest(lib, id, requestId, { plug, model, spend, key, maximum: body.maximum,
        retry: action === 'retry', expectedAttempt: body.expectedAttempt, signal: controller.signal });
      active.set(slot, { controller, result, name: plug.name });
      try { return await result; }
      finally { active.delete(slot); }
    } finally { unwatch?.(); release(); }
  }

  return { settings, request, recover };
}
