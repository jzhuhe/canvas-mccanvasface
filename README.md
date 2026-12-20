# Canvas McCanvasFace

When you make something with AI, the good version gets lost in old chats and files called "final".
Canvas McCanvasFace keeps every version on one board, with a line back to the one it came from.

**Try it in your browser first:** [the demo](https://claude.ai/artifact/LzstL8QgSp3AQD1nXZoS4n) (sample boards, nothing to install).

![A board that starts from one website, branches out to a poster, video, sound, slides, menu and dashboard, and comes back together](docs/images/board.png)

## How it works

Every piece of work goes round in rounds:

1. **One card.** Start with one thing, such as a website.
2. **Branch out.** Ask for changes, or turn it into other things: a poster, a video, slides. Each answer is a new card.
3. **Pick.** Click a card twice to open it full size. Type or dictate what should change in **Changes for the next version**.
4. **Drop, Refine, Export.** Drop the ones you don't want (they go grey and stay on the board). Refine sends your changes to your AI for the next round. Export downloads the files.
5. **Come back together.** Select several cards and Refine them into one version that holds every piece.

![A version opened full size, with the changes box beside it](docs/images/open-a-card.png)

## Run it on your computer

You need [Node.js](https://nodejs.org) 22 or later. Nothing else to install.

**Windows**

1. Download this repository (green **Code** button, then **Download ZIP**) and unzip it, or run `git clone`.
2. Double-click `Start Canvas McCanvasFace.cmd`. The app opens in your browser. Close the black window to stop it.

**Mac or Linux**

```sh
git clone https://github.com/jzhuhe/canvas-mccanvasface.git
cd canvas-mccanvasface
npm start
```

Open the address it prints (usually http://127.0.0.1:4747). Press Ctrl+C to stop.

Your boards are saved in a `library` folder next to the app. Back it up to keep everything.

## Bring your own AI key

The app works without a key: you can add files yourself, or let Claude Code or Codex do the work (see below). To have Refine ask an AI directly:

1. Get a key from [OpenRouter](https://openrouter.ai) or [Anthropic](https://console.anthropic.com).
2. On the app's first screen (your list of boards), choose **Connect an AI** and paste the key once.

The key is saved in your computer's own password store (Windows Credential Manager or the Mac Keychain), never in this folder and never in the repository. You pay the AI company for what you use. You can set a monthly spending limit in the app.

## Let Claude Code or Codex do the work

Open a card, choose **Refine**, set **Who makes them** to **Claude Code or Codex**, and create the request. Then open Claude Code or Codex in this folder and paste:

> Run `node studio.mjs requests`. For each waiting request, run `node studio.mjs take "<board>" "<request id>" --by "<tool>"` with your name (Claude Code or Codex). Only continue if you took it. Read the instructions and notes. Keep the chosen parts and save each result in a new file or folder. For each version, run `node studio.mjs add "<board>" "<file or folder>" --title "<short title>" --request "<request id>" --by "<tool>"` using the board and request from the output. Leave the originals alone.

`node studio.mjs watch` prints new requests as they arrive.

## Add versions from the terminal

```sh
node studio.mjs new "My website"
node studio.mjs add "My website" home.html --title "First draft"
node studio.mjs add "My website" second.html --title "Larger pictures" --parent 1A
node studio.mjs show "My website"
```

A folder with an `index.html` inside works too, for pages with their own pictures.

## For a team

The `team` folder runs one shared server with sign-in for a small team. It needs `npm install` inside `team` first. See [team/README.md](team/README.md).

## Help and changes

- [How the code is laid out](docs/GUIDE.md), [what the app should do](docs/SPEC.md), [connecting storage or an AI](docs/PLUGS.md)
- [Contributing](CONTRIBUTING.md)

## Licence

Canvas McCanvasFace is **source available**, not open source. Under the [PolyForm Noncommercial License 1.0.0](LICENSE) you can use, change and share it for personal, research, teaching and other non-commercial purposes, as long as you keep the credit to Jason Zhu He in the Required Notice lines. Using it commercially needs written permission: get in touch first.
