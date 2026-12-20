import { setTimeout as delay } from 'node:timers/promises';
import { fail } from '../files.mjs';

export const id = 'fake';
export const name = 'Sample AI';
export const models = ['sample'];
export const estimate = () => 0;

export async function run(job, { signal, onPart, attempt = 1 } = {}) {
  if (process.env.STUDIO_AI_FAKE !== '1') fail('Set STUDIO_AI_FAKE=1 to run the sample.');
  const words = attempt === 1 ? job.instructions : job.instructions.replace(/\b(fail|disconnect) once\b/gi, '');
  const results = [];
  for (let n = 1; n <= job.count; n++) {
    signal?.throwIfAborted();
    if (/\bendless\b/i.test(words)) await delay(600000, undefined, { signal }); // only Stop ends it
    if (/\bslow\b/i.test(words)) await delay(/\bvery slow\b/i.test(words) ? 8000 : 200, undefined, { signal });
    if (/\bstop\b/i.test(words)) throw new DOMException('Stopped', 'AbortError');
    if (/\b(lost connection|connection lost|disconnect)\b/i.test(words))
      throw Object.assign(new Error('Connection lost.'), { uncertain: true });
    if (/\bfail\b/i.test(words)) fail('The sample failed. Check the instruction before trying again.');
    const file = { name: 'index.html', text: '<!doctype html><h1>Sample ' + n + '</h1>' };
    if (/\bbad (file )?name\b/i.test(words)) file.name = '../outside.html';
    if (/\btoo big\b/i.test(words)) file.text = 'é'.repeat(1024 ** 2 + 1);
    if (/\bunsupported\b/i.test(words)) file.name = 'slides.pptx';
    const part = { title: 'Sample ' + n, files: [file] };
    await onPart?.(part);
    results.push(part);
  }
  return { results, usage: { input: 0, output: 0 }, cost: 0 };
}
