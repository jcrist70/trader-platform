/**
 * Builds Trader's screens for the master to serve at /trader (0.15.0): one script and one stylesheet, bundled
 * with esbuild (already in the repo, through tsx). Built on first request and again when a source file changes.
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconLink } from '@tp/service-kit/icons';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = join(HERE, 'src');
const PKG = join(HERE, '..', '..', 'package.json');

/** The platform's version, read fresh so a new rev shows without restarting the master (0.15.4: "Live Trader <ver>"). */
export function platformVersion(): string {
  try {
    return (JSON.parse(readFileSync(PKG, 'utf8')) as { version?: string }).version ?? '';
  } catch {
    return '';
  }
}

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

export async function buildTrader(): Promise<Built> {
  const stamp = Math.max(newest(SRC), statSync(PKG).mtimeMs);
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
    alias: { '@shared': join(SRC, 'shared') },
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

export const traderHtml = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Live Trader ${platformVersion()}</title>
    ${iconLink('trader')}
    <link rel="stylesheet" href="/trader/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/trader/app.js"></script>
  </body>
</html>
`;
