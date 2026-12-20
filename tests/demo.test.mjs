import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { posix as path } from 'node:path';
import { startStudio } from '../app/main.js';

test('the embedded demo lists every imported file once and has no circular imports', async () => {
  assert.equal(typeof startStudio, 'function');
  const files = new Set(['styles.css']);
  const visiting = new Set();
  async function visit(file) {
    assert.ok(!visiting.has(file), 'Circular import through ' + file);
    if (files.has(file)) return;
    visiting.add(file);
    const source = await readFile('app/' + file, 'utf8');
    const imports = /(?:^\s*(?:import|export)\s*(?:[^'";]*?\bfrom\s*)?|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm;
    for (const [, name] of source.matchAll(imports)) {
      assert.match(name, /^\.\.?\//, file);
      assert.ok(path.extname(name), file + ' imports ' + name + ' without an extension');
      const next = path.join(path.dirname(file), name);
      assert.ok(!next.startsWith('../'), next);
      await visit(next);
    }
    visiting.delete(file);
    files.add(file);
  }
  for (const entry of ['main.js', 'store-memory.js', 'sample.js']) await visit(entry);
  await readFile('app/styles.css');
  const manifest = JSON.parse(await readFile('docs/demo-files.json', 'utf8'));
  assert.deepEqual(manifest.sort(), [...files].sort());
});
