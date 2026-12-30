/**
 * Builds Trade Agent's screens for the master to serve at /agent (0.25.0), as apps/tutor/build.ts does the Tutor's:
 * one script and one stylesheet, bundled with esbuild. Built on first request and again when a source file changes.
 */
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconLink } from '@tp/service-kit/icons';
import { platformVersion } from '../trader/build.ts';
import type { Built } from '../tutor/build.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = join(HERE, 'src');
const PACKAGES = join(HERE, 'packages');
const TUTOR = join(HERE, '..', 'tutor');
const PKG = join(HERE, '..', '..', 'package.json');

function newest(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}

let cache: { stamp: number; built: Built } | undefined;

export async function buildAgent(): Promise<Built> {
  // The agent runs on the Tutor's platform wiring and shows its Coach panel (0.26.0), so a change there rebuilds it too.
  const stamp = Math.max(newest(SRC), newest(PACKAGES), newest(join(TUTOR, 'src', 'platform')), statSync(join(TUTOR, 'src', 'renderer', 'src', 'CoachPanel.tsx')).mtimeMs, newest(join(TUTOR, 'packages')), statSync(PKG).mtimeMs);
  if (cache && cache.stamp === stamp) return cache.built;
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
    alias: { '@ta/shared': join(PACKAGES, 'shared', 'src', 'index.ts'), '@tt/shared': join(TUTOR, 'packages', 'shared', 'src', 'index.ts'), '@tt/csip': join(TUTOR, 'packages', 'csip', 'src', 'index.ts') },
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

export const agentHtml = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Trade Agent ${platformVersion()}</title>
    ${iconLink('agent')}
    <link rel="stylesheet" href="/agent/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/agent/app.js"></script>
  </body>
</html>
`;
