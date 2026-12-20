import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const quick = process.argv.includes('--quick');
const files = readdirSync(import.meta.dirname).sort();
const logs = mkdtempSync(join(tmpdir(), 'studio-check-'));
const failures = [];
let passed = 0, skipped = 0, suites = 0;

function run(name, command, args) {
  process.stdout.write(name + ' ... ');
  const path = join(logs, name + '.log');
  const fd = openSync(path, 'wx');
  let result;
  try {
    result = spawnSync(command, args, {
      stdio: ['ignore', fd, fd], env: { ...process.env, STUDIO_AI_FAKE: '1', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
    });
  } finally { closeSync(fd); }
  const output = readFileSync(path, 'utf8');
  if (name.endsWith('.mjs')) {
    passed += Number(output.match(/^# pass (\d+)/m)?.[1] || 0);
    skipped += Number(output.match(/^# skipped (\d+)/m)?.[1] || 0);
  }
  console.log(result.status === 0 ? 'passed' : 'failed');
  if (result.status === 0) return true;
  const lines = output.trim().split(/\r?\n/);
  const failedTests = lines.filter(line => line.startsWith('not ok '));
  const detail = result.error?.message || [...failedTests, ...lines.slice(-3)].join('\n');
  failures.push({ name, detail });
  return false;
}

for (const file of files.filter(f => f.endsWith('.test.mjs'))) run(file, process.execPath, [join('tests', file)]);
if (!process.argv.includes('--unit')) {
  if (!run('Python and Playwright', 'python', ['-c', 'import playwright.sync_api'])) {
    const failure = failures.at(-1);
    failure.detail = (/No module named .*playwright/.test(failure.detail)
      ? 'Playwright is missing. Install Playwright for Python and Chromium.'
      : 'Python is missing or could not start Playwright. Check that python is on your PATH.') + '\n' + failure.detail;
  } else {
    const checks = quick ? ['ui_check.py'] : files.filter(f => f.endsWith('_check.py'));
    for (const file of checks) {
      if (run(file, 'python', [join('tests', file), ...(quick ? ['1440-light', '390-light'] : [])])) suites++;
    }
  }
}
console.log('Unit tests passed: %d. Skipped: %d. Browser suites passed: %d.', passed, skipped, suites);
if (failures.length) {
  for (const { name, detail } of failures) console.error('\n' + name + '\n' + detail);
  console.error('\nFailed: ' + failures.map(f => f.name).join(', ') + '\nFull output: ' + logs);
  process.exitCode = 1;
}
