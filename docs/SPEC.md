# Canvas McCanvasFace specification

Canvas McCanvasFace keeps a visual history of a project on one computer. Each card is a version. People branch, compare, pick, drop, combine and go back.
See the [guide](GUIDE.md) for the file map and [plug contracts](PLUGS.md) for other stores or AI tools.

## Ground rules

- The free app uses Node 22 or later, plain ES modules and CSS. It needs no packages or build step. Keep the name in `app/config.js`.
- The seven modules under `app/screens/` share one app state through `main.js`. Use relative imports with extensions.
- Keep saved parts intact. Branch to change their contents. Record edits to titles, summaries, notes, review marks and choices as new events.
- Show plain English errors. Only errors marked `user: true` are safe to show directly.
- Saved pages open offline in a sandbox. A person can allow HTTPS resources for a page in the local viewer. The demo stays offline.

## Saved boards

Choose the library with `--library <path>`, then `STUDIO_LIBRARY`, then `./library`. The server and terminal use `lib/library.mjs` and the same folder store.

Each board has its own folder and write lock. Two writers must keep both changes.

- `events.jsonl` holds one board change per line. Format 2 starts with `format: 2` in the creation arguments. Versions and requests keep their round. Versions keep their label, even after undo. Never reuse a label.
- Opening format 1 upgrades it in memory. On the first write, keep `events-format-1.jsonl`, check that replay gives the same board and switch logs by rename under the lock. Leave the original intact if the check fails. A newer format opens for reading only.
- `files/<fileId>/<original name>` holds a copy. A page and its resources share a file id.
- `jobs.jsonl` records each step in an AI attempt. Both logs grow by appending. Every saved change advances the revision.

## AI requests

A request records the person's instructions on the board. Its job goes from waiting to working, then done, stopped or failed. Only one tool can claim it under the lock.
For old boards, results count as done and cancellation counts as stopped. Other unanswered requests start waiting.
Undo and restore leave jobs alone. Only an explicit retry starts another attempt. If a connection fails after sending, warn about a possible charge and never retry automatically.

`lib/ai/runner.mjs` sends chosen HTML, SVG, Markdown or plain text files up to 2 MB each, with relevant notes.
The app adds names and ids without computer paths. Preserve user text such as `/home/`.
Record names, sizes and hashes in `sent` and skipped parts as `sent.leftOut` entries with `part` and `why`.
Omit notes on skipped parts. Fail before calling the AI if no usable part remains.
The sample plug requires `STUDIO_AI_FAKE=1`. Jobs can record estimates and costs. Library-wide spending limits, real keys and team sign-in are outside the current app.

## Browser stores and HTTP

`store-http.js` uses the routes below. `store-memory.js` gives the demo the same board replies.
Only board data prepared by `app/prepare.js` reaches the browser. Raw events stay in the store.

| Store call | Route under `/api` | Result |
| --- | --- | --- |
| `info()` | GET `/info` | Mode, library path, command and last AI checks where available |
| `listBoards()` | GET `/boards` | Newest first, with id, title, last change, counts and thumbnail |
| `load(id, since)` | GET `/boards/:id` | Board, revision, canUndo, undoText, jobs and any damaged line details |
| `act(id, op, args, since)` | POST `/boards/:id/act` | Same reply plus board id and `made`, the new version, note or request id, otherwise null |
| `history(id)` | GET `/boards/:id/history` | Story lines with event ids, newest last |
| `at(id, point)` | GET `/boards/:id/at/:event` | Earlier board, number of newer versions and recent changes |
| `subscribe(id, fn, revision)` | GET `/boards/:id/stream?after=…` | Revision notices including terminal writes. Returns a stop function |
| `addFiles(id, files)` | POST `/boards/:id/files?name=…&type=…` | One upload per file, up to 100 MB. Returns parts for the editor |

Send `{op,args}` for a change. Use a null id and route id `new` to create a board. Undo and restore require the displayed revision. A stale revision returns 409.
The optional `X-Studio-Since` header supplies the previous history length. The reply adds the current length, restore flag and ids of added versions.
A part has an id, part name, kind (image, page, text, link or file) and optional name, type, file, text, url and source.
`fileUrl(id,item)` points to `/files/:boardId/<fileId>/<path>`. The matching `/photos/` route serves a still preview when available.

Bind to 127.0.0.1 on port 4747 or the next free port. Reject nonlocal hosts and writes with a foreign origin. Keep file access inside the selected folder.

## Command line (how an AI tool uses it)
```
node studio.mjs boards
node studio.mjs new "Board name"
node studio.mjs show <board>                      versions, main, notes, statuses, waiting requests, in plain text; --json for data
node studio.mjs requests [<board>]                what the person asked for: from which versions, which parts to keep, instructions, notes on those versions, and full paths to their files
node studio.mjs take <board> <request> --by "<tool>"    claim before starting
node studio.mjs retry <board> <request>                explicitly start another attempt
node studio.mjs add <board> <files or folder...> --title "..." [--summary "..."] [--parent 1B]... [--request <id>] [--by "Claude Code"] [--part "Home=home.html"]...
node studio.mjs note <board> <version> "text"
node studio.mjs watch [<board>]                   prints a line for each new request, until stopped
```
`<board>` is an id or a title; versions are labels such as `2B`. `.html` = page, images = image, `.md`/`.txt` = text, `.url` or an http address = link, anything else = file. A folder with index.html = one page. Windows paths with spaces work.

## Screens
**Boards.** Title, New board, one row or tile per board with a picture of its main or newest version, versions count, "N to review", last change. Empty state explains the one first step.

**Board (full screen).** Dotted canvas. Thin top bar: back arrow, title (tap to rename), and "N to review" or "All reviewed", which opens the review panel. One small bar bottom right: Add, Undo, History, Dropped on/off with count, zoom, Fit. No hamburger.
- Rounds run top to bottom. Each card: picture (or text, or page preview), label ("2B"), title, review mark, notes count, Main or Picked mark. Dropped cards are grey and stay in place.
- Lines join each version to every parent. A combined version has one line from each original and says "From 2A and 2C".
- Choose a card: its whole history lights up, the rest dims a little, and a small action bar offers Open, Pick, Drop, Branch, Compare, Combine, Make main. Shift-click, or Select on a phone, chooses several.
- Free pan past every edge, wheel and pinch zoom, Fit. Works by touch. Keyboard: Tab reaches cards, Enter opens, Escape closes, arrow keys step through parts.
- Drop files anywhere to add a version; with a card chosen they become a branch of it. Paste works too.

**Version.** Every part down the page at a readable size, with its name and a Reviewed tick; click a picture for full size; pages are live in a frame with phone and computer widths. Beside it (below on a phone): label, title, summary, "From" with links to the originals, per-part sources if combined, notes (add, quick notes, edit, remove, mic), and the same actions. Next and previous version. "Mark all reviewed".

**Branch.** Two choices. *Ask my AI*: how many (1 to 5) and what to change. *Do it myself*: starts as a copy; change text, replace, add, rename or remove parts; save as a new version.

**Compare.** Two versions side by side, lined up by part, scrolling together. Text shows words added and removed. Swap either side. From here: Pick either, or Combine these. On a phone: one at a time with a switch that keeps your place.

**Combine.** Lists every part. For each, choose which original to take it from, with pictures to choose by; text may take both. A running preview of the result. *Save combined version* makes it straight away from the chosen parts. *Ask my AI to blend them* sends the choices with an instruction, for when parts need to become one design. Both originals stay.

**Review panel.** By version and by part: not reviewed, partly, reviewed. Parts show which one is in main. Click to go there. "Next to review" button.

**History.** Every change with date and time, newest first, in plain sentences. Choose one to see the board as it was, marked clearly, with "Back to now" and "Go back to this point". Going back is itself a change, so it can be undone.

**Waiting requests.** A dashed card under the originals, in place at once: what was asked, Cancel, and Copy for my AI (a ready prompt naming the command to run). If no AI tool has read requests recently, say so plainly; never pretend something is working.

## Demo mode
`store-memory.js` starts from a bundled sample, keeps changes in the page only, and has Start again. *Ask my AI* returns prepared sample versions after a moment, labelled "Sample result". Share is a local preview. It grants no access to another person.

The embedded demo needs the files in `docs/demo-files.json`, relative to `app/`. Preserve subfolders when copying. The host supplies its own HTML. Run `node tests/demo.test.mjs` after changing imports.

## Look
Calm, plain and fast. The work on the cards is the only colourful thing. Light and dark, following the computer with a switch. Square or barely rounded corners (3px), hairline lines, system fonts (`"Segoe UI Variable", "SF Pro Text", system-ui`). One accent colour, used for the chosen card and its history, and for Main. Text contrast of at least 4.5 to 1, touch targets 44px on a phone, visible keyboard focus, reduced motion respected.
Never: small uppercase labels above headings, hover glow, press bounce, gradient blobs, sparkle icons, arrows on every button, pills everywhere, invented numbers.
Words on screen: plain English. Say version, branch, combine, main, note. Not commit, merge, node, artifact, repo.

## Decisions after the design review (these win over anything above)
1. **Status on a card is one of:** Main (filled accent tag), Picked (outlined tag), Dropped (greyed picture, label still readable), or nothing. Not reviewed is only a small accent dot; it goes once reviewed.
2. **Action bar.** One card chosen: Open, Branch, Pick, Drop, Note, More (Make main, Compare with, Combine with, Select several). Two or more chosen: Compare (exactly two), Combine, Pick, Drop, Done. "Compare with" and "Combine with" put the board in choose-another mode with one line of instruction and Cancel.
3. **Phone, 390 px.** The action bar is docked full width at the bottom (52px plus safe area) and replaces the bottom-right bar while a card is chosen. Long press starts choosing several. No zoom buttons on touch; pinch instead. Bottom-right bar: Add, Undo, History, Dropped, Fit, 44px each. Cards are about 168px wide.
4. **Top bar:** back arrow, title, and "3 to review" (or "All reviewed"), which opens the review panel. Light or dark, Start again (demo) and the library folder live on the Boards screen.
5. **Review panel** opens on what is not reviewed, grouped by version, with a switch to All and a switch between By version and By part. "Next to review" is fixed at the top.
6. **Version screen on a phone:** fixed bottom bar with Previous, Next, Notes (count) and Actions. Notes open in a half-height sheet over the work. A page preview ignores touch until you tap "Use this page", so it never traps scrolling.
7. **History preview** shows a banner: "Viewing the board from 2:14pm" with Back to now, and Go back to this point with the line "Nothing is deleted. You can undo this."
8. **Add** says what it will do: "Add a new starting version", or "Branch from 2B" when a card is chosen.
9. **Branch** opens on Ask my AI, with "Edit it myself" as a plain second choice.
10. **Combine under 768px:** one row per part with tappable pictures from each original (and Both for text), a Choose / Preview switch, fixed footer with Save combined version and Ask my AI to blend.
11. **Cards never hold live frames.** A page shows its picture if the version has an image for the same part, otherwise a still, scaled, non-interactive preview loaded only when on screen. Titles are one line. "From 2A and 2C" is one small line on combined cards.
12. **Waiting card:** "Waiting for your AI" if a tool read requests in the last 2 minutes (`/api/info` gives `aiSeen`, for all boards or for one), otherwise "No AI is listening. Copy this for your AI." Buttons: Copy, Cancel.
