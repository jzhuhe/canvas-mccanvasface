# Canvas McCanvasFace

When you make something with AI, the good version gets lost in old chats and files called "final".
Canvas McCanvasFace keeps every version on one board, with a line back to the one it came from.

**Try it in your browser first:** [the demo](https://claude.ai/artifact/LzstL8QgSp3AQD1nXZoS4n) (sample boards, nothing to install).

![A board that starts from one website, branches out to a poster, video, sound, slides, menu and dashboard, and comes back together](docs/images/board.png)

## How it works

Every piece of work goes round in rounds:

1. **One card.** Start with one thing, such as a website.
2. **Branch out.** Ask for changes, or turn it into other things: a poster, a video, slides. Each answer is a new card.
3. **Open and comment.** Click a card twice to open it full size. Type or dictate what should change in **Changes for the next version**.
4. **Drop, Refine, Export.** Drop the ones you don't want (they go grey and stay on the board). Refine sends your changes to your AI for the next round. Export downloads the files.
5. **Come back together.** Choose **…** then **Select several** (or Shift-click on a computer), pick the cards, and press **Refine** to combine them into one version that holds every piece.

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

**See sample boards first.** A new install starts empty. Add `/?demo` to the address (http://127.0.0.1:4747/?demo) to look round sample boards with ready-made answers. Nothing there is saved; reloading resets it.

**Where your boards are.** They are saved in a `library` folder inside the folder you started the app from. The first screen shows the exact path. Back that folder up to keep everything.

**Updating.** Download the new version (or `git pull`) and keep your `library` folder. Boards from older versions are upgraded when you open them.

## Bring your own AI key

The app works without a key: you can add files yourself, or let Claude Code or Codex do the work (see below). To have Refine ask an AI directly:

1. Get a key from [OpenRouter](https://openrouter.ai) or, for Claude, from [Anthropic](https://console.anthropic.com).
2. On the app's first screen (your list of boards), choose **Connect an AI**, pick **OpenRouter** or **Claude**, and paste the key once.

The key is saved in your computer's own password store (Windows Credential Manager, the Mac Keychain, or `secret-tool` on Linux), never in this folder and never in the repository. You pay the AI company for what you use. The monthly limit on that screen is the most the app will spend in a month; when it is reached, Refine stops asking the AI until you raise it or the month ends.

## Let Claude Code or Codex do the work

1. Open a card, press **Refine**, set **Who makes them** to **Claude Code or Codex**, and press **Create versions**. A waiting card appears on the board.
2. Press **Copy** on the waiting card. It copies an instruction with the full paths filled in.
3. Open Claude Code or Codex anywhere and paste it. The new versions appear on the board by themselves.

If you would rather type it, run these from the app's folder (the folder that holds `library`):

```sh
node studio.mjs requests
node studio.mjs take "<board>" "<request id>" --by "Claude Code"
node studio.mjs add "<board>" "<file or folder>" --title "<short title>" --request "<request id>" --by "Claude Code"
```

`node studio.mjs watch` prints new requests as they arrive. From another folder, add `--library "<path to your library>"` to each command.

## Add versions from the terminal

Make two small pages to try it, then:

```sh
echo "<h1>First draft</h1>" > home.html
echo "<h1>Larger pictures</h1>" > second.html
node studio.mjs new "My website"
node studio.mjs add "My website" home.html --title "First draft"
node studio.mjs add "My website" second.html --title "Larger pictures" --parent 1A
node studio.mjs show "My website"
```

`new` prints the new board's id. Give each board its own name: commands find a board by its name. A folder with an `index.html` inside works too, for pages with their own pictures.

In the app, **Add** starts a new first version. To make the next version by hand, press **Refine** and then **Edit it myself**.

## For a team (early)

The `team` folder is an early version of one shared server with sign-in. Today it is for trying on your own computer with sample AI answers, not for real team use. It needs `npm install` inside `team` first. See [team/README.md](team/README.md).

## Help and contact

- Something broken or confusing? [Open an issue](https://github.com/jzhuhe/canvas-mccanvasface/issues) and say what you did, what you expected and what happened.
- Questions, or permission for commercial use: [get in touch with Jason](https://www.linkedin.com/in/jason-zhu-he/).
- [How the code is laid out](docs/GUIDE.md), [what the app should do](docs/SPEC.md), [connecting storage or an AI](docs/PLUGS.md), [contributing](CONTRIBUTING.md).

## Licence

Canvas McCanvasFace is **source available**, not open source. Under the [PolyForm Noncommercial License 1.0.0](LICENSE) you can use, change and share it for personal, research, teaching and other non-commercial purposes, as long as you keep the credit to Jason Zhu He in the Required Notice lines. Using it commercially needs written permission: [get in touch](https://www.linkedin.com/in/jason-zhu-he/) first.
