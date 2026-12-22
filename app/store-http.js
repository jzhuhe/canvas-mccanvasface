export function createHttpStore(team) {
  const known = new Map();
  const pending = new Map();
  const streams = new Map();
  const board = id => '/api/boards/' + encodeURIComponent(id);

  async function request(url, options) {
    let response;
    try { response = await fetch(url, options); }
    catch { throw Object.assign(new Error('Check that the local server is running.'), { user: true }); }
    const result = await response.json();
    if (team && response.status === 404 && url === '/api/info') team.signedOut();
    if (!response.ok) throw Object.assign(new Error(result.error), { user: true, status: response.status, clash: result.clash });
    return result;
  }

  const send = (path, method, data) => request(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });

  function connect(id, entry) {
    const after = known.has(id) ? '?after=' + known.get(id) : '';
    const source = entry.source = new EventSource(board(id) + '/stream' + after);
    source.onmessage = async event => {
      // The write response already contains all changes through its own revision.
      if (pending.has(id)) await Promise.allSettled([...pending.get(id)]);
      // Counted as seen only once load has it, so a refresh that fails is not forgotten.
      if (entry.source !== source || streams.get(id) !== entry) return;
      if (Number(event.data) <= (known.get(id) ?? 0)) return;
      entry.listeners.forEach(listener => listener());
    };
    // A host can end a healthy stream. Resume from the last board actually loaded.
    source.onerror = () => {
      if (streams.get(id) !== entry || entry.source !== source || entry.retry) return;
      team?.checkAccess(id);
      if (team?.demoServer || source.readyState === 2) {
        source.close();
        entry.retry = setTimeout(() => {
          entry.retry = null;
          if (streams.get(id) === entry) connect(id, entry);
        }, 2000);
      }
    };
  }

  function subscribe(id, fn, revision) {
    if (revision !== undefined) known.set(id, revision);
    let entry = streams.get(id);
    if (!entry) {
      streams.set(id, entry = { listeners: new Set() });
      connect(id, entry);
    }
    entry.listeners.add(fn);
    return () => {
      if (!entry.listeners.delete(fn) || entry.listeners.size) return;
      clearTimeout(entry.retry);
      entry.source.close();
      streams.delete(id);
    };
  }

  async function load(id, since, suffix = '') {
    const subscription = streams.get(id);
    const result = await request(board(id) + suffix, {
      headers: since === undefined ? {} : { 'X-Studio-Since': String(since) }
    });
    if (streams.get(id) === subscription) known.set(id, Math.max(known.get(id) ?? 0, result.revision));
    return result;
  }

  return {
    team,
    request, send,
    ai: () => request('/api/ai'),
    saveKey: (ai, key) => send('/api/ai/' + ai + '/key', 'PUT', { key }),
    removeKey: ai => send('/api/ai/' + ai + '/key', 'DELETE'),
    setLimit: limit => send('/api/ai/limit', 'PUT', { limit }),
    estimate: (id, draft) => send(board(id) + '/requests/estimate', 'POST', { ai: draft.ai, model: draft.model, draft }),
    retryPrice: (id, rid, settings) => request(board(id) + '/requests/' + encodeURIComponent(rid) + '/estimate?' + new URLSearchParams(settings)),
    job: (id, request, action, data) => send(board(id) + '/requests/' + encodeURIComponent(request) + '/' + action, 'POST', data),
    info: () => request('/api/info'),
    listBoards: () => request('/api/boards'),
    load,
    history: id => request(board(id) + '/history'),
    at: (id, point) => load(id, undefined, '/at/' + encodeURIComponent(point)),
    async act(id, op, args, since) {
      const headers = { 'Content-Type': 'application/json' };
      if (since !== undefined) headers['X-Studio-Since'] = String(since);
      const write = request(board(id ?? 'new') + '/act', {
        method: 'POST', headers,
        body: JSON.stringify({ op, args })
      });
      if (!pending.has(id)) pending.set(id, new Set());
      const writes = pending.get(id);
      writes.add(write);
      try {
        const result = await write;
        known.set(result.id, Math.max(known.get(result.id) ?? 0, result.revision));
        return result;
      } finally {
        writes.delete(write);
        if (!writes.size) pending.delete(id);
      }
    },
    async addFiles(id, files) {
      const items = [];
      for (const file of files) {
        const query = new URLSearchParams({ name: file.name, type: file.type });
        items.push(await request(board(id) + '/files?' + query, { method: 'POST', body: file }));
      }
      return items;
    },
    fileUrl: (id, item) => item.file
      ? '/files/' + [id, ...item.file.split('/')].map(encodeURIComponent).join('/') : '',
    subscribe
  };
}
