/**
 * Builds the tutor's screens for the master to serve at /tutor (0.16.1), as apps/trader/build.ts does Trader's: one script and one stylesheet, bundled
 * with esbuild (already in the repo, through tsx). Built on first request and again when a source file changes.
 */
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = join(HERE, 'src');
const PACKAGES = join(HERE, 'packages');
const PKG = join(HERE, '..', '..', 'package.json');
export { platformVersion } from '../trader/build.ts';
import { platformVersion } from '../trader/build.ts';
import { iconLink } from '@tp/service-kit/icons';


export interface Built {
  js: string;
  css: string;
  builtAt: string;
  ms: number;
}

function newest(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}

let cache: { stamp: number; built: Built } | undefined;

export async function buildTutor(): Promise<Built> {
  // What it takes from Trade Agent (0.39.0): how the chart says the time, and how the strategy editor is opened.
  const agent = ['src/renderer/src/chartTimeEt.ts', 'src/platform/editorLink.ts'].map((f) => statSync(join(HERE, '..', 'agent', f)).mtimeMs);
  const stamp = Math.max(newest(SRC), newest(PACKAGES), ...agent, statSync(PKG).mtimeMs);
  if (cache && cache.stamp === stamp) return cache.built;
  // esbuild comes with tsx; resolve it from there so no separate install is needed.
  const esbuild = createRequire(createRequire(import.meta.url).resolve('tsx/package.json'))('esbuild') as typeof import('esbuild');
  const t0 = Date.now();
  const r = await esbuild.build({
    entryPoints: [join(SRC, 'platform', 'web.tsx')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    write: false,
    outdir: '/out',
    alias: { '@tt/shared': join(PACKAGES, 'shared', 'src', 'index.ts'), '@tt/csip': join(PACKAGES, 'csip', 'src', 'index.ts') },
    loader: { '.css': 'css' },
    define: { 'process.env.NODE_ENV': '"production"', __TP_VERSION__: JSON.stringify(platformVersion()) },
    minify: true,
    logLevel: 'silent',
  });
  const js = r.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
  const css = r.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
  cache = { stamp, built: { js, css, builtAt: new Date().toISOString(), ms: Date.now() - t0 } };
  return cache.built;
}

export const tutorHtml = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Tutor ${platformVersion()}</title>
    ${iconLink('tutor')}
    <link rel="stylesheet" href="/tutor/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/tutor/app.js"></script>
  </body>
</html>
`;
