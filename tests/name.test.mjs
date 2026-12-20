import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { NAME } from '../app/config.js';

// Match only the compatibility identifiers, never a whole line of surrounding copy.
function visible(file, line) {
  if (file === 'lib/keys.mjs')
    line = line.replace(/'(?:--label=)?Studio ' \+ name|'application', 'Studio'/g, '');
  if (file === 'lib/keychain.js') line = line.replace("$('Studio'), $.kSecAttrService", '');
  if (file === 'lib/credentials.ps1')
    line = line.replace(/StudioCredentials|UserName = "Studio"|'Studio (?:claude|openrouter|test)'/g, '');
  return line
    .replace(/STUDIO_\*|studio-(?=\$)/g, '')
    .replace(/\b(?:STUDIO_[A-Z_]+|studio\.mjs|[xX]-[sS]tudio-[sS]ince|startStudio|studioFrames)\b/g, '')
    .replace(/\b(?:data-studio(?:-root|-frames)?|studio-(?:appearance|window|ai|here|ask|link|(?:hide|draft|model|photo)-))(?=['"`\]>])/g, '')
    .replace(/class="studio standalone"|classList\.add\('studio'\)|^\s*\.studio(?=\[| )/g, '');
}

test('public words use the current name and screens take it from config', async () => {
  const files = (await readdir('.')).filter(f => /\.(cmd|md|mjs)$/.test(f));
  for (const dir of ['app', 'lib', 'docs']) {
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(((entry.parentPath ?? entry.path) + '/' + entry.name).replaceAll('\\', '/'));
    }
  }
  const errors = [];
  for (const file of files) {
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/studio/i.test(visible(file, line)) ||
          (file.startsWith('app/') && file !== 'app/config.js' &&
          !/^app\/(terms|privacy)\.html$/.test(file) && /mccanvasface/i.test(line)))
        errors.push(file + ':' + (i + 1) + ' ' + line.trim());
    });
  }
  assert.deepEqual(errors, []);
  assert.equal(NAME, 'Canvas McCanvasFace');
});

test('both Windows launchers start the same server and show the current title', async () => {
  const current = await readFile(`Start ${NAME}.cmd`, 'utf8');
  assert.equal(current, await readFile('Start Studio.cmd', 'utf8'));
  assert.ok(current.includes('title ' + NAME));
  assert.ok(current.includes('node server.mjs --library "%~dp0library" --open'));
});
