"""
Manifests: every artifact declares what produced it, and mismatches stop runs.

PRIORITY 7 -- what was wrong
----------------------------
Datasets and models carried no record of the configuration that built them.
`build.py` wrote dataset_*.parquet with barriers, costs and session rules taken
from whatever CFG happened to hold at the time; `train.py` then read them under
a possibly different CFG and applied the current cost assumption to returns
that already had a different one baked in. Nothing detected that.

The same applied to the model artifact: it stored feature names but not the
feature VERSION, the label policy or the data range, so a model trained under
one definition could be scored against features computed under another.

And validate.py printed warnings. A warning does not stop a pipeline; a
non-zero exit status does.

WHAT THIS PROVIDES
------------------
    stamp()     attach a manifest to anything written
    require()   assert compatibility before using it, raising on mismatch
    fingerprint of the feature code itself, so an edit to features.py
                invalidates datasets built before it

Use require() at every boundary: build -> train, train -> live, live -> shadow.
"""
from __future__ import annotations

import hashlib
import json
import platform
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

SCHEMA = 4          # bump when the manifest itself changes


def _hash_files(paths) -> str:
    h = hashlib.sha256()
    for p in sorted(paths):
        p = Path(p)
        if p.exists():
            h.update(p.read_bytes())
    return h.hexdigest()[:16]


def feature_fingerprint(root: Path | None = None) -> str:
    """Hash of the code that defines features and labels."""
    root = root or Path(__file__).parent
    return _hash_files([root / "features.py", root / "labels.py",
                        root / "session.py"])


def git_rev() -> str:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL, text=True).strip()
    except Exception:
        return "nogit"


@dataclass
class Manifest:
    kind: str                      # dataset | model | report
    created: str = field(default_factory=lambda:
                         datetime.now(timezone.utc).isoformat(timespec="seconds"))
    schema: int = SCHEMA
    symbols: list = field(default_factory=list)
    data_start: str = ""
    data_end: str = ""
    sessions: int = 0
    rows: int = 0
    session_tz: str = "America/New_York"
    session_rule: str = "RTH 09:30-16:00 ET, half days honoured"
    feature_version: str = ""
    label_policy: dict = field(default_factory=dict)
    cost_model: dict = field(default_factory=dict)
    exit_policy: dict = field(default_factory=dict)
    cv_policy: dict = field(default_factory=dict)
    config_id: str = ""
    git: str = field(default_factory=git_rev)
    python: str = field(default_factory=lambda: sys.version.split()[0])
    notes: str = ""

    def identity(self) -> str:
        """What must match for two artifacts to be compatible."""
        core = {k: getattr(self, k) for k in
                ("schema", "session_tz", "session_rule", "feature_version",
                 "label_policy", "cost_model", "exit_policy")}
        return hashlib.sha256(
            json.dumps(core, sort_keys=True, default=str).encode()
        ).hexdigest()[:16]

    def to_json(self) -> str:
        d = asdict(self)
        d["identity"] = self.identity()
        return json.dumps(d, indent=2, default=str)


def path_for(target) -> Path:
    t = Path(target)
    return t.with_suffix(t.suffix + ".manifest.json")


def stamp(target, man: Manifest) -> Path:
    p = path_for(target)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(man.to_json())
    return p


def load(target) -> dict | None:
    p = path_for(target)
    if not p.exists():
        return None
    return json.loads(p.read_text())


def require(target, *, expect: Manifest, fields=None, strict=True) -> dict:
    """
    Assert an artifact is compatible with what is about to use it.

    fields   which manifest fields must match. Defaults to the identity set.
    strict   raise on mismatch. Set False only to inspect.
    """
    got = load(target)
    if got is None:
        msg = (f"NO MANIFEST for {target}. It was produced before manifests "
               f"existed, or by a run that did not stamp. Rebuild it.")
        if strict:
            raise FileNotFoundError(msg)
        return {"ok": False, "reason": msg}

    if fields is None:
        if got.get("identity") == expect.identity():
            return {"ok": True, "manifest": got}
        fields = ["schema", "feature_version", "label_policy", "cost_model",
                  "exit_policy", "session_rule"]

    diffs = {}
    exp = json.loads(expect.to_json())
    for f in fields:
        if got.get(f) != exp.get(f):
            diffs[f] = {"artifact": got.get(f), "expected": exp.get(f)}
    if diffs:
        lines = [f"MANIFEST MISMATCH for {target}:"]
        for k, v in diffs.items():
            lines.append(f"  {k}\n    artifact: {v['artifact']}"
                         f"\n    expected: {v['expected']}")
        lines.append("\n  Rebuild the artifact, or change the configuration "
                     "back. Do not proceed -- the cached data does not mean "
                     "what the current configuration says it means.")
        msg = "\n".join(lines)
        if strict:
            raise ValueError(msg)
        return {"ok": False, "reason": msg, "diffs": diffs}
    return {"ok": True, "manifest": got}


# ----------------------------------------------------------------------------
def dataset_manifest(symbols, index, cfg, extra=None) -> Manifest:
    from .session import session_id
    sid = session_id(index)
    return Manifest(
        kind="dataset", symbols=list(symbols),
        data_start=str(pd.DatetimeIndex(index).min()),
        data_end=str(pd.DatetimeIndex(index).max()),
        sessions=int(len(set(sid))), rows=int(len(index)),
        feature_version=feature_fingerprint(),
        label_policy={"pt_atr": cfg.labels.pt_atr,
                      "sl_atr": cfg.labels.sl_atr,
                      "max_bars": cfg.labels.max_bars,
                      "ambiguous": cfg.labels.ambiguous,
                      "atr_window": cfg.labels.atr_window,
                      "event_method": cfg.events.method,
                      "h_sigma": cfg.events.h_sigma},
        cost_model={"note": "costs are NOT baked into labels in v4; "
                            "they are applied by qflow.accounting"},
        notes=extra or "")
