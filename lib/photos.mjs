// Pictures of saved pages for the cards, taken once by the Chrome or Edge already on this computer.
// The page is opened through the app's own server, so the same offline rules apply.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { inside } from './files.mjs';

const run = promisify(execFile);
const places = {
  win32: [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap((p) => [path.join(p, 'Google/Chrome/Application/chrome.exe'), path.join(p, 'Microsoft/Edge/Application/msedge.exe')]),
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'],
}[process.platform] || [];

let browser, profile; // one browser folder for as long as the app runs, not one for every picture
async function find() {
  for (const p of places) if (await access(p).then(() => true, () => false)) return p;
  return null;
}

const busy = new Map();
let line = Promise.resolve();

// Returns the path of the picture, or null when no browser is here or the page would not draw.
export async function photo(boardDir, file, url, selection = '') {
  const out = path.join(boardDir, 'photos', file.split('/')[0] + '-' + createHash('sha1').update(file + selection).digest('hex').slice(0, 10) + '.png');
  if (await stat(out).then((s) => s.size > 0, () => false)) return out;
  if (!busy.has(out)) {
    const job = line.then(async () => {
      browser ??= await find();
      if (!browser) return null;
      await mkdir(path.dirname(out), { recursive: true });
      await inside(boardDir, 'photos');
      profile ??= await mkdtemp(path.join(tmpdir(), 'studio-photo-'));
      await run(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--disable-background-networking', '--disable-sync', '--disable-component-update', '--hide-scrollbars', '--mute-audio',
        // Everything but the local server goes to a proxy that is not there, so nothing can leave this computer.
        '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>;' + new URL(url).host,
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--user-data-dir=' + profile, '--window-size=1280,800', '--virtual-time-budget=3000', '--screenshot=' + out, url],
      { timeout: 20000, windowsHide: true });
      return out;
    }).catch(() => { profile = null; return null; }).finally(() => busy.delete(out));
    busy.set(out, job);
    line = job;
  }
  const done = await busy.get(out);
  return done && await stat(done).then((s) => s.size > 0, () => false) ? done : null;
}
