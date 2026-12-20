# Local team server

Run from the project root with Node 22.13 or later and the team dependencies installed. Use an empty temporary folder. Keep one server per folder.

```powershell
$data = Join-Path $env:TEMP ("canvas-team-" + [guid]::NewGuid())
node team/server.mjs --data $data --owner owner@example.com --name Owner
```

Restart with `node team/server.mjs --data $data`. The first owner comes only from the command. Both ports bind to 127.0.0.1. The defaults are 4750 for the API and 4751 for saved pages. Change them with `--port` and `--pagePort`. Open the first address to sign in. Codes are in the local outbox. Use People to invite teammates, then Share on a board to grant access. Open your name to manage your own AI key or sign out.

Use pretend addresses at example.com and sample keys only. The AI always runs locally with sample results. Keep the sibling file `$data.unlock` outside the data folder and exclude it from backups. Losing it locks the stored keys. Anyone who can read the local outbox can sign in. Keep that folder private and exclude it from backups too.

## Public demo mode for local tests

Use a separate empty folder. Run `node team/server.mjs --demo --data <folder>`. Sign up with a name, an email and the draft terms checkbox. Read the newest code in the private `outbox` folder. No email leaves the machine. Never serve the data folder as web content.

AI starts off with a $0 overall limit. The operator sets `STUDIO_DEMO_MODELS` to up to ten comma-separated OpenRouter model IDs and `STUDIO_DEMO_KEY_FILE` to a private file outside the data folder. Restart to change either. Without both settings, people can still sign in and use boards. Enabling AI with real credentials can incur charges.

Run `node team/admin.mjs --data <folder> status` to see totals. Replace `status` with `limit 50`, `on` or `off`. The overall limit must be below $500. Spend includes held money. Unknown costs stay held permanently. Each account has $5 for life. The first 100 confirmations count forever, with up to three new accounts per visitor address in a rolling day. A crashed server's slots expire after 60 seconds.

Both listeners stay on 127.0.0.1. For a reverse proxy, set both `--publicURL https://try.example.org` and `--pageURL https://pages.example.net` to distinct origins. Preserve each Host header. Only set `STUDIO_DEMO_PROXY_HEADER` when the proxy overwrites that header with a single client IP. Use one server for interactive sessions because page tickets and event streams are local to the process.

Run `node team/demo.test.mjs` with the local pretend provider. The tests use temporary data and free ports. The programmatic options are `startTeam({ data, demo: { models, proxyHeader, publicURL, pageURL, baseURL } })`. The optional provider override `baseURL` accepts only HTTP on 127.0.0.1 with a port.

## Calling the API

Send the exact team origin in the Origin header, including the port. Use JSON except when uploading a file. All routes below start with `/api/`. See `server.test.mjs` for complete requests.

1. POST `auth/email-otp/send-verification-otp` with `email`. The reply is the same for strangers. For invited people the server writes a JSON file under `outbox`.
2. POST that file's `email` and `otp` to `auth/sign-in/email-otp`. Keep the HTTP-only session cookie for the API. GET `info` returns your name and team role. POST `auth/sign-out` ends the session.
3. The owner can GET `people` with monthly limits, POST `people` with `email`, `name` and `role`, PUT `people/:email` with a new role or DELETE `people/:email` to remove access. Roles for invitations are `view`, `comment` and `edit`.
4. POST `boards/new/act` with `{"op":"board.create","args":{"title":"First board"}}`. The creator and team owner can see it. A board owner can GET `boards/:id/access` for the effective roles or PUT `boards/:id/access` with `{"private":false}` to share with the team. Set `email` and `role` for an individual exception, including `owner` for that board, `none` to deny access or null to inherit. Set `notes` to true to show notes to viewers. DELETE `boards/:id` archives it and retains its files.
5. GET `boards/:id` for the prepared board. POST `boards/:id/act` with `op` and `args`. Use the returned `made` for new versions, requests and notes. Send `args.was` for titles, note edits and main picks, using the old title, text or main id, including null. After a conflict, show the new value and wait for the person's choice.
6. Send the current top-level `revision` for undo and restore. Before restore, POST `boards/:id/preview` with the history event id in `to`. Show `names` and pass `to` and `confirm` in the restore arguments within two minutes. The board must still be at that revision.
7. PUT or DELETE `ai/:provider/key` for your own key. The team owner sets dollar limits with PUT `ai/limit` using `email` and `limit`. The default is $5 per person per month. Only the person who made a request can run it.

## Saved pages

POST each file as bytes to `boards/:id/files?name=index.html`. For a nested file use a plain filename and add the URL-encoded relative `path`, such as `styles/base.css`. GET `boards/:id/manifest` lists your uploads on this board. Review the list before adding a version. Put the entry file's upload result in `items` and set that item's `include` to the array of approved companion file references. Everything else stays out. Leave out the entire item to omit its entry file.

POST `boards/:id/ticket` with `file`, `versionId` and `itemId`. Use `picture:true` for a still picture. Load the returned URL without credentials. The URL expires within 60 seconds unless the signed-in app keeps its frame open. The app posts the separate `renew` value to the same ticket endpoint before expiry. Each renewal checks the original session, board access and version again. Keep the URL private. Anyone with a copy can read the selected files while the original window keeps it alive. The address alone cannot extend it. Access changes cannot recall files already received.

## Checks

Run `npm --prefix team test` for the HTTP tests, `python team/pages_check.py` for Chromium and saved pictures, and `python tests/team_check.py` for the screens. Use `--ttl 5000` on the server for five-second tickets during checks. Select parts with `python tests/team_check.py 390-dark roles media`. Run `npm run check` for all suites. Each run leaves its test data in a fresh temporary folder.
