/**
 * Finding the Python that runs trendstat (0.9.0, ADR-0008). Tried in order: TP_PYTHON, the instance's
 * config/stats.json `python`, the repo's python/.venv, ~/.venv, then python3 / python (py -3 on
 * Windows). The first with numpy, pandas, and scikit-learn wins. Paths only are reported; nothing else
 * about the machine.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PythonRuntime } from '@tp/contracts';

export const REQUIRED = ['numpy', 'pandas', 'sklearn'] as const;
const OPTIONAL = ['pyarrow', 'scipy'] as const;

/** What to do, in the words of README: a Python just for the platform, inside the repo. */
export const VENV_HINT =
  process.platform === 'win32'
    ? 'create python\\.venv with Python 3.10+ (py -3 -m venv python\\.venv) and install numpy, pandas, scikit-learn, pyarrow, scipy into it (python\\.venv\\Scripts\\pip install ...)'
    : 'create python/.venv with Python 3.10+ (python3.12 -m venv python/.venv) and install numpy, pandas, scikit-learn, pyarrow, scipy into it (python/.venv/bin/pip install ...)';

const PROBE = `import sys, json
out = {"version": sys.version.split()[0], "packages": {}}
for m in ${JSON.stringify([...REQUIRED, ...OPTIONAL])}:
    try:
        mod = __import__(m)
        out["packages"][m] = str(getattr(mod, "__version__", "?"))
    except Exception:
        out["packages"][m] = "missing"
print(json.dumps(out))`;

export interface Interpreter {
  command: string;
  /** Arguments that come before the script, e.g. ['-3'] for the Windows launcher. */
  prefix: string[];
}

export function candidates(repo: string, root: string, env: NodeJS.ProcessEnv = process.env): Interpreter[] {
  const win = process.platform === 'win32';
  const venv = (dir: string) => join(dir, win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python3');
  const list: Interpreter[] = [];
  if (env.TP_PYTHON) list.push({ command: env.TP_PYTHON, prefix: [] });
  try {
    const cfg = JSON.parse(readFileSync(join(root, 'config', 'stats.json'), 'utf8')) as { python?: string };
    if (cfg.python) list.push({ command: cfg.python, prefix: [] });
  } catch {
    /* no config */
  }
  for (const dir of [join(repo, 'python', '.venv'), join(homedir(), '.venv')]) if (existsSync(venv(dir))) list.push({ command: venv(dir), prefix: [] });
  if (win) list.push({ command: 'py', prefix: ['-3'] }, { command: 'python', prefix: [] });
  else list.push({ command: 'python3', prefix: [] }, { command: 'python', prefix: [] });
  return list;
}

const label = (i: Interpreter) => [i.command, ...i.prefix].join(' ');

export function findPython(repo: string, root: string, env: NodeJS.ProcessEnv = process.env): PythonRuntime & { interpreter?: Interpreter } {
  const tried: string[] = [];
  let best: (PythonRuntime & { interpreter?: Interpreter }) | undefined;
  for (const i of candidates(repo, root, env)) {
    tried.push(label(i));
    const r = spawnSync(i.command, [...i.prefix, '-c', PROBE], { encoding: 'utf8', timeout: 20_000, env: { PATH: env.PATH ?? '', SYSTEMROOT: env.SYSTEMROOT ?? '', HOME: env.HOME ?? '', USERPROFILE: env.USERPROFILE ?? '' } });
    if (r.status !== 0 || !r.stdout) continue;
    let probe: { version: string; packages: Record<string, string> };
    try {
      probe = JSON.parse(r.stdout.trim().split('\n').pop()!) as typeof probe;
    } catch {
      continue;
    }
    const [maj = 0, min = 0] = probe.version.split('.').map(Number);
    const missing = REQUIRED.filter((m) => probe.packages[m] === 'missing');
    const ok = (maj > 3 || (maj === 3 && min >= 10)) && missing.length === 0;
    const found = {
      ok,
      path: label(i),
      version: probe.version,
      packages: probe.packages,
      tried: [...tried],
      ...(ok ? {} : { message: maj === 3 && min < 10 ? `Python ${probe.version} is older than 3.10; ${VENV_HINT}` : `missing ${missing.join(', ')}; ${VENV_HINT}` }),
      interpreter: i,
    };
    if (ok) return found;
    best ??= found;
  }
  return best ? { ...best, tried } : { ok: false, packages: {}, tried, message: `No Python found; ${VENV_HINT}, or set TP_PYTHON.` };
}
