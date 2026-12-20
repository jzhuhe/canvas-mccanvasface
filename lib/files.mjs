import { lstat, mkdir, readFile, copyFile, readdir, constants } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { mediaType } from '../app/media.js';
import { newId } from '../app/core.js';
import { hide, hasKeys, hideStream } from './keys.mjs';

export function fail(message, status = 400) {
  throw Object.assign(new Error(hide(message)), { user: true, status });
}

export function segment(name) {
  if (typeof name !== 'string' || !name || /[\/\\:?*"<>|\x00-\x1f]|[. ]$/.test(name)
      || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name))
    fail('Rename this file first. Windows does not allow that name.');
  return name;
}

export function identifier(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) fail('Invalid id.');
  return segment(id);
}

// Check each component, including junctions on Windows.
export async function inside(root, ...parts) {
  let current = root;
  for (const part of parts) {
    current = path.join(current, segment(part));
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) fail('Links to other folders or files are not allowed.');
  }
  return current;
}

const types = {
  html:'text/html', htm:'text/html', css:'text/css', js:'text/javascript', mjs:'text/javascript',
  json:'application/json', txt:'text/plain', md:'text/markdown', url:'text/uri-list',
  jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', svg:'image/svg+xml',
  webp:'image/webp', avif:'image/avif', bmp:'image/bmp', ico:'image/x-icon', tif:'image/tiff',
  tiff:'image/tiff', heic:'image/heic', woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf',
  otf:'font/otf', wasm:'application/wasm', xml:'application/xml', webmanifest:'application/manifest+json',
};
export function mime(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return Object.hasOwn(types, ext) ? types[ext] : mediaType(ext) || 'application/octet-stream';
}

export function webLink(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url))
    fail('Use a web address starting with http:// or https://.');
  return url;
}

// index.html is always called Home, so the same page lines up across versions however it was added.
async function item(dir, name, type = '', part = /(^|\/)index\.html?$/i.test(name) ? 'Home' : path.parse(name).name) {
  const file = path.basename(dir) + '/' + name;
  const ext = path.extname(name).toLowerCase();
  type ||= mime(name);
  const kind = ext === '.url' ? 'link' : ['.html','.htm'].includes(ext) ? 'page'
    : ['.txt','.md'].includes(ext) ? 'text'
    : [type, mime(name)].some(t => t.startsWith('image/')) ? 'image' : 'file';
  const result = { id: newId('i'), part, kind, file, name, type };
  const { size } = await lstat(path.join(dir, name));
  if (kind === 'file') result.size = size;
  // Long documents stay in their file, so the history stays small and quick to read.
  if (kind === 'text' && size > 1024 ** 2) return { ...result, kind: 'file' };
  if (kind === 'page' && size < 20 * 1024 ** 2) {
    const html = await readFile(path.join(dir, name), 'utf8');
    if (/(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|@import|url\(\s*["']?\s*(?:https?:)?\/\//i.test(html.replace(/<a\b[^>]*>/gi, ''))) result.online = true;
  }
  if (kind === 'text' || kind === 'link') {
    const text = await readFile(path.join(dir, name), 'utf8');
    if (kind === 'text') result.text = text;
    else result.url = webLink((text.match(/^URL=(.*)$/im)?.[1] ?? text).trim());
  }
  return result;
}

async function allocate(board) {
  await mkdir(path.join(board, 'files'), { recursive: true });
  const dir = path.join(await inside(board, 'files'), newId('f'));
  await mkdir(dir);
  return dir;
}

export const limit = 100 * 1024 ** 2;
export async function upload(board, name, type, stream) {
  name = hide(name);
  type = hide(type);
  segment(name);
  if (Number(stream.headers['content-length']) > limit) fail('Choose a file up to 100 MB.', 413);
  const dir = await allocate(board);
  let size = 0;
  async function* chunks() {
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) fail('Choose a file up to 100 MB.', 413);
      yield chunk;
    }
  }
  await pipeline(hideStream(chunks()), createWriteStream(path.join(dir, name), { flags: 'wx' }));
  return item(dir, name, type);
}

async function copy(source, dest) {
  if (hide(path.basename(dest)) !== path.basename(dest)) fail('Remove the key from the file name first.');
  const stat = await lstat(source);
  if (stat.isFile() && hasKeys())
    return pipeline(hideStream(createReadStream(source)), createWriteStream(dest, { flags: 'wx' }));
  if (stat.isFile()) return copyFile(source, dest, constants.COPYFILE_EXCL);
  if (!stat.isDirectory()) fail('Choose a regular file or folder without shortcuts or symbolic links.');
  await mkdir(dest);
  for (const name of await readdir(source))
    await copy(path.join(source, segment(name)), path.join(dest, name));
}

export async function importPath(board, source) {
  if (/^https?:\/\//i.test(source)) {
    const url = webLink(source);
    return { id: newId('i'), part: new URL(url).hostname, kind: 'link', url };
  }
  const src = path.resolve(source);
  const name = segment(path.basename(src));
  const folder = (await lstat(src)).isDirectory();
  if (folder) {
    const relative = path.relative(src, board);
    if (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
      fail('Choose a page folder outside the library or move the library out of that folder.');
    if (!(await lstat(path.join(src, 'index.html')).catch(() => null))?.isFile())
      fail('The folder needs an index.html file.');
  }
  const dir = await allocate(board);
  await copy(src, path.join(dir, name));
  return folder ? item(dir, name + '/index.html', 'text/html') : item(dir, name);
}
