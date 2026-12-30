/**
 * `pnpm desk` — open the desk in your browser, signed in (0.4.0).
 *
 *   pnpm desk [--mode dev|prod] [--print]
 *   pnpm trader [--mode dev|prod] [--print]     Live Trader: Trader v01's screens on the platform (0.15.0)
 *   pnpm tutor  [--mode dev] [--print]          Tutor: tradeTutor v01's screens on the replay and the simulator (0.16.1)
 *   pnpm agent  [--mode dev] [--print]          Trade Agent: tradeAgent v01's screens and agent on the replay and the simulator (0.25.1)
 *   pnpm stat   [--mode dev|prod] [--print]     tradeStat: the stored days, the record's trades, trendstat's studies (0.17.0)
 *
 * Reads the master's token from the instance's credential store and opens
 * http://127.0.0.1:<port>/desk#t=<token>, plus the order engine's port and token when it runs. The token travels only in the URL fragment, which browsers never
 * send to a server, and the page keeps it in that tab's session storage. --print shows the URL instead
 * of opening it.
 */
import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import type { Mode } from '@tp/contracts';
import { instanceRoot, openSecretStore, readServiceRecord, resolveMode } from '@tp/instance';

const argv = process.argv.slice(2);
const modeIdx = argv.indexOf('--mode');
const mode: Mode = resolveMode({ TP_MODE: modeIdx >= 0 ? argv[modeIdx + 1] : 'dev' });
const root = instanceRoot(mode, process.env);

const rec = readServiceRecord(root, 'master');
if (!rec) {
  console.error(`The ${mode.toUpperCase()} master is not running. Start it with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:master'}`);
  process.exit(1);
}
const health = await fetch(`http://127.0.0.1:${rec.port}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
if (!health?.ok) {
  console.error(`The ${mode.toUpperCase()} master's run record says port ${rec.port}, but nothing answers there. Start it with: ${mode === 'dev' ? 'pnpm dev' : 'pnpm start:master'}`);
  process.exit(1);
}
const token = openSecretStore(mode, root, process.env).get('token.master');
if (!token) {
  console.error('The master has no token yet; it makes one on its first start. Start it, then run pnpm desk again.');
  process.exit(1);
}
// The order engine is reached directly by the page (ADR-0001); pass its port and token too when it runs.
const engine = readServiceRecord(root, 'order-engine');
const engineToken = engine ? openSecretStore(mode, root, process.env).get('token.order-engine') : undefined;
// tradeStat also calls the stats service (its port and token.stats) for trendstat's studies.
const stats = readServiceRecord(root, 'stats');
const statsToken = stats ? openSecretStore(mode, root, process.env).get('token.stats') : undefined;
const app0 = argv.includes('--app') ? argv[argv.indexOf('--app') + 1] : undefined;
const frag = new URLSearchParams({ t: token, ...(engine && engineToken ? { op: String(engine.port), ot: engineToken } : {}), ...(app0 === 'stat' && stats && statsToken ? { sp: String(stats.port), st: statsToken } : {}) });
const app = argv.includes('--app') ? argv[argv.indexOf('--app') + 1] : undefined;
const page = app === 'trader' || app === 'tutor' || app === 'stat' || app === 'agent' ? app : 'desk';
if (page === 'tutor' && mode === 'prod') {
  console.error('The tutor practises on replayed sessions, which run in DEV only: pnpm tutor (without --mode prod).');
  process.exit(2);
}
// Through /signin, so this browser stays signed in for the community's Tools links (0.18.5).
const url = `http://127.0.0.1:${rec.port}/signin#${frag}&to=${page}`;
if (argv.includes('--print')) {
  console.log(url);
  process.exit(0);
}
const plat = platform();
const [cmd, args] = plat === 'darwin' ? ['open', [url]] : plat === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true });
child.on('error', () => {
  console.error('Could not open a browser. Run pnpm desk --print and open the URL yourself.');
  process.exit(1);
});
child.unref();
const missing = page === 'stat' ? (stats ? '' : '  (the stats service is not running, so Studies are off: pnpm dev starts it)') : engine ? '' : '  (the order engine is not running, so the account and ledger are empty)';
console.log(`Opened the ${mode.toUpperCase()} ${page === 'trader' ? 'Live Trader' : page === 'tutor' ? 'Tutor' : page === 'stat' ? 'Trade Stats' : page === 'agent' ? 'Trade Agent' : 'desk'} at http://127.0.0.1:${rec.port}/${page}${missing}`);
