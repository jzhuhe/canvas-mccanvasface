# Contributing

Thanks for helping. Small, focused changes are easiest to review.

## Get started

1. Fork and clone the repository. You need Node.js 22 or later.
2. Read [docs/GUIDE.md](docs/GUIDE.md) for where things live, and [docs/SPEC.md](docs/SPEC.md) for how the app should behave.
3. Try your change against a throwaway library, never your real boards:

```sh
node server.mjs --library ./scratch-library
```

## Check before you send

```sh
npm test
```

The browser checks (`npm run check`) also need Python, Playwright and Chrome. Run the ones for the part you changed, at phone (390 wide) and computer (1440 wide) sizes.

## Rules of the road

- No new packages in the main app. It runs on Node alone.
- Never commit a key, token or `library` folder. `.gitignore` keeps the usual ones out; check `git status` before you commit.
- Keep the words plain: buttons and messages are for people, not developers.
- Saved boards must keep working: don't rename stored fields, folders or `STUDIO_*` settings.

## Reporting a problem

Open an issue with what you did, what you expected, what happened, and your system (Windows or Mac, browser, Node version). A screenshot helps.
