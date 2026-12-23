"""
trader-platform's own code (0.17.0), not trendstat's: the list of trendstat's modules for tradeStat's
Studies page, read from the source without running any of it.

    python -m tpstats.modules        -> prints one JSON object

For each qflow module (and tpstats.marks): its docstring, its command-line options from the argparse calls
(flags, type, default, choices, help), and what it reads, from the names it uses: 1-minute bars, raw
prints, the trader's ledgers. Data-fetching modules (pull, diagnose) are listed as refused.
"""
from __future__ import annotations

import ast
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
REFUSED = {"qflow.pull": "fetches market data itself; inside the platform the data comes from the store",
           "qflow.diagnose": "fetches market data itself; inside the platform the data comes from the store"}
LIBRARY = {"accounting", "config", "cv", "decide", "env", "features", "hmm", "io", "labels", "manifest",
           "registry", "session", "frozen", "indicators_lib", "correlations"}


def lit(node):
    try:
        return ast.literal_eval(node)
    except Exception:
        if isinstance(node, ast.Name):
            return node.id
        if isinstance(node, ast.Attribute):
            return ast.unparse(node)
        try:
            return ast.unparse(node)
        except Exception:
            return None


def options(tree):
    out = []
    for n in ast.walk(tree):
        if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "add_argument"):
            continue
        names = [a.value for a in n.args if isinstance(a, ast.Constant) and isinstance(a.value, str)]
        if not names:
            continue
        o = {"names": names, "positional": not names[0].startswith("-")}
        for k in n.keywords:
            if k.arg in ("type",):
                o["type"] = lit(k.value)
            elif k.arg in ("default", "choices", "help", "action", "required", "nargs", "metavar", "dest"):
                v = lit(k.value)
                if isinstance(v, (str, int, float, bool, list, tuple)) or v is None:
                    o[k.arg] = list(v) if isinstance(v, tuple) else v
        out.append(o)
    return out


def describe(path: Path, name: str):
    src = path.read_text(encoding="utf-8")
    tree = ast.parse(src)
    doc = ast.get_docstring(tree) or ""
    opts = options(tree)
    reads = []
    if "BARS_DIR" in src or "load_symbol" in src or "load_bars" in src:
        reads.append("bars")
    if "raw_trades" in src or "RAW_DIR" in src or "raw_quotes" in src:
        reads.append("raw prints")
    if "ledger" in src.lower() and name not in ("qflow.ledgers",):
        reads.append("ledgers")
    runnable = "__main__" in src or any(o for o in opts)
    return {
        "module": name,
        "summary": doc.strip().splitlines()[0] if doc.strip() else "",
        "doc": doc.strip(),
        "options": opts,
        "reads": reads,
        "runnable": bool(runnable) and path.stem not in LIBRARY,
        **({"refused": REFUSED[name]} if name in REFUSED else {}),
    }


def main():
    mods = []
    for p in sorted((HERE / "qflow").glob("*.py")):
        if p.stem.startswith("_"):
            continue
        try:
            mods.append(describe(p, f"qflow.{p.stem}"))
        except SyntaxError as e:
            mods.append({"module": f"qflow.{p.stem}", "summary": f"unreadable: {e}", "doc": "", "options": [], "reads": [], "runnable": False})
    mods.append(describe(HERE / "tpstats" / "marks.py", "tpstats.marks"))
    print(json.dumps({"modules": mods}))


if __name__ == "__main__":
    main()
