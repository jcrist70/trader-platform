/**
 * Portability guard (ADR-0009): the repository must run unchanged on macOS and Windows. These checks fail
 * the rev when a POSIX-only pattern comes back, so a Windows machine never finds it first.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { REPO } from './helpers.ts';

const SKIP = new Set(['node_modules', 'proofs', 'specs', '.git']);
function sources(dir = REPO): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mjs|js)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}
const files = sources().map((p) => ({ path: relative(REPO, p).replaceAll('\\', '/'), text: readFileSync(p, 'utf8') }));

test('package scripts use no shell-specific syntax', () => {
  const scripts = (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  for (const [name, cmd] of Object.entries(scripts)) {
    assert.doesNotMatch(cmd, /(^|\s)[A-Z_]+=\S/, `${name}: VAR=value does not work in Windows shells; use tools/run.mjs`);
    assert.doesNotMatch(cmd, /\b(rm|cp|mv|export)\s|&&|\|\||;|\$\w/, `${name}: POSIX shell command or operator`);
    assert.doesNotMatch(cmd, /\s[\w./-]*\*[\w./-]*(\s|$)/, `${name}: unquoted glob (Windows shells do not expand it)`);
  }
});

test('file paths come from fileURLToPath, never URL.pathname', () => {
  const bad = files.filter((f) => /import\.meta\.url\)\.pathname/.test(f.text)).map((f) => f.path);
  assert.deepEqual(bad, [], 'URL.pathname gives /C:/… on Windows');
});

test('no process is stopped only with a POSIX signal', () => {
  // Sending SIGTERM to a child does not let it clean up on Windows. Services are stopped by closing stdin.
  const bad = files.filter((f) => /\.kill\(\s*['"]SIGTERM['"]\s*\)/.test(f.text)).map((f) => f.path);
  assert.deepEqual(bad, []);
});

test('no hard-coded POSIX paths or separators in code', () => {
  const bad = files
    .filter((f) => !f.path.startsWith('tests/'))
    .filter((f) => /['"`]\/(tmp|usr|var|etc|Users|home)\//.test(f.text) || /['"`]~\//.test(f.text))
    .map((f) => f.path);
  assert.deepEqual(bad, []);
});

test('renames of shared files go through replaceFile (retries while Windows holds the target)', () => {
  const bad = files
    .filter((f) => f.path.startsWith('packages/') || f.path.startsWith('services/'))
    .filter((f) => /\brenameSync\(/.test(f.text.replace(/export function replaceFile[\s\S]*?\n}\n/, '')))
    .map((f) => f.path);
  assert.deepEqual(bad, []);
});

test('the repository pins LF line endings so a Windows checkout is byte-identical', () => {
  const attrs = readFileSync(join(REPO, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\* text=auto eol=lf$/m);
});
