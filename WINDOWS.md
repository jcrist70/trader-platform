# First run on Windows

The platform runs the same on Windows as on macOS (ADR-0009). This is the first-run checklist.

## 1. Prerequisites

| Need | How | Check |
|---|---|---|
| Node.js 22.4 or later | Install the LTS from <https://nodejs.org> (the installer adds it to PATH) | `node --version` |
| pnpm 10 | `npm install -g pnpm@10` | `pnpm --version` |
| git (optional) | <https://git-scm.com> | `git --version` |
| Python 3.10 or later, for the stats service | Install from <https://www.python.org> (tick *Add python.exe to PATH*), then `py -3 -m pip install -r python\stats\requirements.txt` | `py -3 --version` |

If PowerShell says *"running scripts is disabled on this system"* when you type `pnpm`, run this once and open a new PowerShell window:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## 2. Get the repository

Use a short local path outside OneDrive. OneDrive and some backup tools hold files open while syncing, which slows file replacement and can make the first run fail.

```powershell
mkdir C:\dev
cd C:\dev
git clone <your trader-platform repo URL>
cd trader-platform
```

If you copy the folder instead of cloning, leave `node_modules` behind; it holds macOS binaries.

## 3. Install and record the rev

```powershell
pnpm install
pnpm rev
```

`pnpm rev` should end with `rev <version>: PASS`. It adds a Windows run to `proofs/manifest.json` and writes `proofs/revs/<version>/`. Send back `proofs/revs/<version>/SUMMARY.md`, or commit the proofs and push.

## 4. Run it

```powershell
pnpm dev
```

Open <http://127.0.0.1:47510/>. The DEV status page lists the master and the order engine. Ctrl-C stops both cleanly.

The instance folders (configuration, logs) are in `%LOCALAPPDATA%\trader-platform\` (`dev`, `prod`). Recordings and what is built from them are in `%USERPROFILE%\trader-platform-data` (`pnpm data` shows where).

## Credentials

Keys go in Windows Credential Manager, not in files:

```powershell
pnpm secrets import C:\path\to\TRADER-v01\.env --broker paper-1 --data alpaca
pnpm secrets list
```

To see the items, open Control Panel, then Credential Manager, then Windows Credentials, and look for entries containing `trader-platform.dev`.

## If something goes wrong

| You see | Cause | Do |
|---|---|---|
| `… is not allowed to use port 47510 … reserved by Hyper-V, WSL, or Docker` | Windows reserves port ranges at boot | Run `netsh interface ipv4 show excludedportrange protocol=tcp`, pick ports outside those ranges, and set them: `$env:TP_PORT_MASTER=48510; $env:TP_PORT_ORDER_ENGINE=48520` |
| `… cannot use port … another program is already listening on it` | Another copy is running, or another program uses the port | Stop it, or set the port as above |
| `master is already running in this instance` | A copy of that service is running in this mode | Stop it; a copy that crashed does not block a restart |
| `the OS credential store module (@napi-rs/keyring) could not be loaded` | `pnpm install` has not run since 0.3.0, or was run on another machine and the folder copied | Run `pnpm install` in this folder |
| `node_modules/tsx is missing` | `pnpm install` has not run in this folder | Run `pnpm install` |
| `needs Node 22.4 or later` | Older Node on PATH | Install the current LTS and open a new window |
| A step fails with `EBUSY` or `EPERM` | Antivirus or an indexer held a file | Run `pnpm rev` again; if it repeats, exclude the repo folder from real-time scanning and send the `SUMMARY.md` |
| Windows Firewall asks about Node | Should not happen: services bind to 127.0.0.1 only | Choose *Cancel*; nothing needs network access |

The first run after install is slower while Defender scans `node_modules`.
