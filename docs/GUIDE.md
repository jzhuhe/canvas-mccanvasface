# A first change to Canvas McCanvasFace

A board is the history of one project. Each card is a version. A version holds parts such as a home page and a photo.
Start with [README](../README.md) to use the app, [SPEC](SPEC.md) for expected behaviour and [PLUGS](PLUGS.md) to connect storage or an AI.

<!-- Keep folder and file names (including studio.mjs), `STUDIO_*` settings, storage keys, saved-page messages, `data-studio` attributes, request headers, password-store entries and board contents unchanged so existing commands, boards, drafts, choices and keys still work. -->

## Find the code

Run commands from the project root with Node 20 or later. Use a fresh temporary folder for experiments.
For example, in PowerShell run `node server.mjs --library "$env:TEMP/studio-$([guid]::NewGuid())"`.
Open the printed address with `/?demo` to try sample boards. Reloading resets the demo.

| File | What to look for |
| --- | --- |
| `package.json`, `Start Canvas McCanvasFace.cmd` | Commands for Node and the Windows launcher. The launcher uses the real library. |
| `server.mjs` | Serves the app, board requests, files and live updates on this computer. |
| `studio.mjs` | Terminal commands for people and AI tools. |
| `lib/library.mjs` | Checks each change and coordinates board history with AI work. |
| `lib/saves/folder.mjs` | Locks one board at a time, reads and appends logs, upgrades old boards and stores files. |
| `lib/files.mjs`, `lib/photos.mjs` | Check names, links, sizes and file types, and make still pictures of pages for cards. |
| `lib/ai/runner.mjs`, `lib/ai/fake.mjs` | Choose input and save results. The fake AI supplies predictable test answers. |

Inside `app/` the files are plain JavaScript, HTML and CSS.

| File | What to look for |
| --- | --- |
| `index.html`, `styles.css` | Choose the store, start the app and style the screens. |
| `main.js` | Start and stop the app, read addresses, handle live changes, show dialogs and connect screens. |
| `config.js`, `ui.js` | App name and saved page rules, then controls, thumbnails and Markdown. |
| `drafts.js` | Keep unfinished text and files between visits and separate the drafts in different windows. |
| `canvas.js`, `share.js` | Draw cards and their connections. Share previews show a viewer's choices in the demo. |
| `core.js` | Make and check events. Replay them to rebuild a board. Compare text and combine parts. |
| `jobs.js`, `prepare.js` | Track AI attempts and shape the data a screen can receive. |
| `store-http.js` | Send requests to the local server and listen for a newer revision. |
| `store-memory.js`, `sample.js` | Offer the same operations in a tab and supply the example boards and results. |
| `screens/boards.js` | List, create and rename boards. Choose appearance. |
| `screens/board.js` | Show the canvas, selection, actions, review panel and preview of an earlier board. |
| `screens/version.js` | View parts, pictures and pages, edit details and notes, mark work reviewed. |
| `screens/compare.js` | Line up two versions and combine choices from several. |
| `screens/ask.js` | Ask for branches or a blend, show waiting cards, copy or cancel a request. |
| `screens/history.js` | List changes and confirm a restore if more work arrived. |
| `screens/add.js` | Add files, links or text, edit a copy and save a version. |

## Follow a press on Save version

1. In `screens/add.js`, `edit` uploads chosen files through `store.addFiles`. Save calls `addVersion` with the title, parents and parts.
2. In `main.js`, `act` sends `version.add` through `store-http.js` to `POST /api/boards/:id/act`.
3. The server calls `lib/library.mjs`. Under the folder lock, it reads the latest history. `core.js` checks the change and fixes the round and label.
4. The folder appends one line to `events.jsonl`. The parts point to saved copies. The server calls `saved` in `prepare.js` to return the board, revision and new version id (`made`).
5. `act` accepts a current reply. `finish` reveals the card. Other windows learn the revision through the stream, load the board and redraw. The demo does this in memory.

## Four promises

- Keep the originals. Never overwrite saved work or reuse a label. Undo and restore append changes. Keep the old log when upgrading it.
- Undo never buys twice. Attempts live in `jobs.jsonl`, outside board history. Claim once under the lock. Only an explicit retry starts another attempt.
- Only prepared board data leaves the server. Use `prepare` and its helpers for board replies and history. Never send raw events. The AI gets chosen words and file names without local folder paths.
- The free app has no packages or build step. Use Node built-ins and relative browser imports with extensions. Keep imports free of cycles.

## Three small changes

### Change some words

To change “New board” to “Create a board”, open `screens/boards.js`. Change the button in `library` and the new-board dialog title in `rename`.
Keep “Rename board” for existing boards. Find the old phrase in `tests/*_check.py` and update the matching selectors.
Check both the empty and populated list, open the dialog and create a board.

### Add a field to a version

Suppose each version needs an optional caption.

1. In `screens/add.js`, put a caption field beside Summary. Include it in draft loading, change detection, saving and Start fresh. Pass `caption: caption.input.value` alongside `summary` to `addVersion`.
2. In the `version.add` rule in `core.js`, beside `summary`, use `caption: String(a.caption || '').trim()`. Old events now give an empty caption. Leave their files alone.
3. In `viewer` in `screens/version.js`, add `v.caption && para(v.caption)` beside the summary. Decide whether viewers may see it before including it in a shared preview.
4. In `tests/core.test.mjs`, replay one version without a caption and one with `' Dawn '`. Expect `''` and `'Dawn'`. Check both stores in `tests/server.test.mjs` and reload a saved board.

### Add a screen

Suppose `#/b/<id>/titles` should show every version title.

1. Create `app/screens/titles.js` with this small screen.

   ```js
   import {el} from '../ui.js'
   export function createTitlesScreen({app,screen,back}) {
     function titles() {
       screen.append(back(), ...app.board.versions.map(v=>el('p','',v.title)))
     }
     return {titles}
   }
   ```
2. In `main.js`, import the function from `./screens/titles.js` and add `createTitlesScreen(context)` to `Object.assign(screens, ...)`.
   Each screen receives the same context. Read changing values from `app` when drawing. Use `screens` to call another screen.
3. In `render`, after the missing-version check, add `else if(app.path[2]==='titles') screens.titles()`.
   Add `button('Titles',()=>go(base()+'/titles'))` to the board tools. Keep the existing viewer restrictions.
4. Add `screens/titles.js` to `docs/demo-files.json`. Check the button, a direct address, Back and a title changed in another window.

## Check your work

- `npm test` runs all `tests/*.test.mjs` with temporary boards and the fake AI. Run one file with `node tests/demo.test.mjs` to check the demo imports.
- `npm run check` adds every `tests/*_check.py` browser suite. It needs Python, Playwright, Chromium and Chrome. `npm run check -- --quick` limits browser checks to light mode at 390 and 1440 pixels.
- `tests/check.mjs` reports failures and prints the temporary log folder. `tests/old/core-format-1.js` checks that the older reader still works. Keep it unchanged.
