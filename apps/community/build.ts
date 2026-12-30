/**
 * Builds the community's screens (0.18.0, ADR-0026) for the community service to serve on the home network:
 * one script and one stylesheet, bundled with esbuild (through tsx) on first request and again when a source
 * file changes. The platform's own screens, from the community prototype on the design canvas.
 */
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformVersion } from '../trader/build.ts';
import { iconLink } from '@tp/service-kit/icons';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = join(HERE, 'src');
const PKG = join(HERE, '..', '..', 'package.json');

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

export async function buildCommunity(): Promise<Built> {
  // The strategies' words and results are Trade Agent's (0.28.0), so a change there rebuilds this too.
  const stamp = Math.max(newest(SRC), newest(join(HERE, '..', 'agent', 'packages', 'strategies')), newest(join(HERE, '..', 'agent', 'src', 'platform')), statSync(PKG).mtimeMs);
  if (cache && cache.stamp === stamp) return cache.built;
  const esbuild = createRequire(createRequire(import.meta.url).resolve('tsx/package.json'))('esbuild') as typeof import('esbuild');
  const t0 = Date.now();
  const r = await esbuild.build({
    entryPoints: [join(SRC, 'web.tsx')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    write: false,
    outdir: '/out',
    loader: { '.css': 'css' },
    define: { 'process.env.NODE_ENV': process.env.TP_NO_MINIFY === '1' ? '"development"' : '"production"', __TP_VERSION__: JSON.stringify(platformVersion()) },
    minify: process.env.TP_NO_MINIFY !== "1",
    logLevel: 'silent',
  });
  const js = r.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
  const css = r.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
  cache = { stamp, built: { js, css, builtAt: new Date().toISOString(), ms: Date.now() - t0 } };
  return cache.built;
}

export const communityHtml = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="color-scheme" content="dark" />
    <title>Community ${platformVersion()}</title>
    ${iconLink('community')}
    <link rel="stylesheet" href="/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`;
