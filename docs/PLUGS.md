# Canvas McCanvasFace plugs

## Add an AI

Copy `lib/ai/fake.mjs` to `lib/ai/<name>.mjs`. Export five names.

- `id` is a short, stable string. The app uses it to identify the tool that claimed a job.
- `name` is the name people see on versions.
- `models` is an array of model names (strings).
- `estimate(job)` calculates a cost in dollars locally. It can return a number or a promise for one.
- `run(job, { key, signal, onPart })` returns a promise for the answer below. The sample needs no key and the runner leaves it undefined.

Both functions receive this same shape. Treat it as read-only.

```js
{
  type: 'branch', // or 'combine'
  count: 1,
  instructions: 'Keep the colours',
  versionIds: ['v1'],
  notes: [{ versionId: 'v1', itemId: null, text: 'Keep the title' }],
  files: [{ versionId: 'v1', itemId: 'i1', part: 'Home', name: 'index.html', text: '<h1>Hello</h1>' }]
}
```

A null `itemId` means a note on the whole version. A branch includes all its parts. If a blend names parts to keep, only those parts and their notes go along with the whole-version notes. Each file carries its name and text. Never look up a folder, follow a link or load more files. Before calling `run`, the app saves this input as `sent` on the job, replacing each file's `text` with `size` in UTF-8 bytes and `hash` as lowercase SHA-256 hex.

Canvas McCanvasFace sends file names without folders and keeps the words people chose, including links like `/home/`. It skips unsupported or unreadable parts and their notes. Whole-version notes go along when at least one part of that version goes. The app records skipped parts locally in `sent.leftOut` as `{part, why}`. If no file qualifies, the attempt fails before the estimate.

Return one result per requested version, in order.

```js
{
  results: [{ title: 'Morning', files: [{ name: 'index.html', text: '<h1>Open at six</h1>' }] }],
  usage: { input: 0, output: 0 }, // token counts
  cost: 0 // dollars
}
```

For each version available early, call `await onPart(result)` before starting the next. Include those same results first in the final array. The app saves them on arrival and skips that many when it reads the array. Each file must have a single valid name ending in `.html`, `.htm`, `.svg`, `.md` or `.txt` and contain at most 2,097,152 bytes of UTF-8 text. The same limits apply to input.

Stop work when the abort signal fires. If the connection breaks after sending, throw an error with `uncertain: true` so the app warns about a possible charge. Never retry inside the plug.

Call the runner from Node with an existing library and a waiting request.

```js
import * as plug from './lib/ai/fake.mjs';
import { runRequest } from './lib/ai/runner.mjs';

const controller = new AbortController();
const job = await runRequest(lib, boardId, requestId, { plug, signal: controller.signal });
```

The runner claims the request once. A refused claim rejects the call. Otherwise it returns the saved job (`done`, `failed` or `stopped`). Call `controller.abort()` while it runs to stop and keep saved versions. Only an explicit `lib.retry(boardId, requestId)` allows another attempt.

Set `STUDIO_AI_FAKE=1` for the sample. It normally answers immediately. Put `slow`, `fail`, `stop` or `lost connection` in the instruction to exercise each case. Use `bad file name`, `too big` or `unsupported` to check file rejection. Run `node tests/ai.test.mjs` to test with temporary boards.

## Use a saved key

Only the app's own page can call these routes. Send JSON for changes. A saved page has an isolated origin and cannot call them.

| Method and path | Input and reply |
| --- | --- |
| `GET /api/ai` | Returns `{ais, month, spend, held, limit, left}`. `held` is the part of `spend` reserved for requests still running. Each entry has `id, name, models, saved, last4, where` and an optional price error. |
| `PUT /api/ai/:name/key` | Send `{key}` once for `claude` or `openrouter`. Returns `{saved, last4, where}`. |
| `DELETE /api/ai/:name/key` | Forget the key. Check any error about a remaining system copy. |
| `PUT /api/ai/limit` | Send `{limit}` in US dollars. The default is 5. Zero stops paid requests. |

For a saved request, append one of these operations to `/api/boards/:id/requests/:request`.

- `GET /estimate?ai=claude&model=claude-sonnet-5-5` returns the usual price as `usual` and the reservation amount as `estimate` with the monthly totals. It does not claim the request.
- `POST /run` takes `{ai, model, maximum}`. The first model is the default. Pass the quoted estimate as `maximum` to refuse a price increase. The response is the final job. Watch the existing board stream for changes while it works.
- `POST /stop` stops the current attempt. Saved versions remain.
- `POST /retry` takes the same body as run. Pass the failed attempt number as `expectedAttempt` to reject stale confirmations from another window.

Spending belongs to the UTC month when the app reserved it. All boards in a library share the limit. The estimate allows one input token per UTF-8 byte, room for message formatting and 16,000 output tokens per version, capped at 64,000 per answer and the model’s output limit. The usual price uses the same input and 10,000 output tokens per version within that cap. The app saves each complete version as it arrives. After 90 seconds without new text, the app reports a lost connection. POST a proposed request as {ai, model, draft} to /api/boards/:id/requests/estimate to see both prices without saving. A reported cost replaces the reservation. Otherwise the app uses the final usage and known rates when available. An unknown charge stays reserved, including after a crash. OpenRouter prices refresh on key save and stay in memory for up to 24 hours. Claude's dated rates are in `lib/ai/claude.mjs`.

Run `node tests/paid.test.mjs` to exercise both providers on loopback with temporary boards. Only a test process with `STUDIO_AI_FAKE=1` can supply a loopback `testBaseURL` to `startServer`. Fake mode blocks the real provider addresses.

## Add a place to save boards

Make a module under `lib/saves/` that returns a plain object of async functions. Pass it to `createLibrary(myStore)` in `lib/library.mjs`. A folder name still selects `createFolder(root)` from `lib/saves/folder.mjs`. The server accepts the object as its `library` option. The command line uses the same library.

### Read and write

- `load(id)` returns `{events, jobs, revision, damaged?, lost?}`. Events are oldest first, each `{id, op, args, at, by}` as made by `app/core.js`. Use `jobsFor(events, entries)` in `app/jobs.js` to get the latest job per request id. If a line is unreadable, include the number skipped in `damaged` and give `lost` as an array of `{line, at}`, counting from 1. Times are ISO strings, or null for an unknown time on a damaged line.
- `create(event)` starts a board with `event.args.id` and returns the same shape as `load`. Refuse duplicate ids.
- `edit(id, work)` takes the board lock, gets a fresh snapshot and awaits `work(snapshot)` once. The library checks the action and returns `{event?, before?, after?}`. If it throws, write nothing. Append the job entries in `before`, then the board event, then the job entries in `after`. This records a claim before its answer. Return the updated snapshot while still holding the lock. Always release the lock.
- `revision` must increase on every saved change and survive restarts. The folder counts board records including damaged ones, plus all saved job entries. Keep job history when undoing or restoring. Follow the folder's format checks and backup rules when reading older boards.
- `sizes(id)` returns `{size, jobSize}` for the board and job logs. Use byte counts or cheap counters that change on append. `revisions()` returns an array of `{id, size, jobSize}` for all boards. Use `{id, size: -1}` for a broken board.

Each entry in `before` or `after` is a snapshot of one attempt. Store it unchanged. In this example the job is still running.

```js
{
  id: 'j1', requestId: 'r1', state: 'working', at: '2026-12-20T12:00:00.000Z',
  by: 'Sample AI', tool: 'fake', attempt: 1, versionIds: []
}
```

The states are `waiting`, `working`, `done`, `stopped` and `failed`. An entry can also carry `sent` as described above, `estimate` and `cost` in dollars, and an `error` string. The `jobs` object in a snapshot maps each request id to the latest entry.

### Files and the command line

- `importPath(id, source)` copies a file or page folder, or accepts a web address. `upload(id, name, type, stream)` accepts a Node request stream. Both return an item `{id, part, kind, name?, file?, type?, text?, url?, online?}`. Use the name, link and size checks in `lib/files.mjs`. File references are relative to the board.
- `openFile(id, file)` returns `{size, type, read, stream}` with size in bytes and a MIME type. `read()` resolves to a Buffer. `stream()` returns a Node readable stream. `openPhoto(id, file, url)` takes a local page URL and returns the same shape for its picture, or null if unavailable.
- `filePath(id, file)` returns the checked location the command line can print. Keep all path checks inside the plug. The folder also exposes `libraryPath`, `boardDir(id)` and `logPath(id)` for local maintenance and tests.
- `markSeen(id?)` records when a tool checked one board or all boards. `info()` returns `{mode: 'local', libraryPath, command, aiSeen: {all, boards}}`. The command runs the app with this library. `all` is the last check time or null, and `boards` maps board ids to check times.

Run `npm test` to check the plug locally. The test in `tests/library.test.mjs` shows how to inject a plug and check that rejected actions never reach storage.
