"""
Minimal .env loader. No dependency.

Reads KEY=VALUE lines from a .env file at the project root and puts them in
os.environ. Existing environment variables always win, so an explicit `export`
still overrides the file.

Strips surrounding quotes and trailing whitespace, which is the single most
common cause of "the key is definitely set but auth still fails" -- a stray
space or a smart quote from copy/paste travels into the HTTP header and gets
rejected at the proxy before Alpaca ever sees it.
"""
from __future__ import annotations

import os
from pathlib import Path

# Straight and curly quote characters that should never be part of a key.
_QUOTES = "\"'\u2018\u2019\u201c\u201d"


def load_env(path: Path | str | None = None, override: bool = False) -> dict:
    """Load .env into os.environ. Returns the keys it set."""
    if path is None:
        path = Path(__file__).resolve().parent.parent / ".env"
    path = Path(path)
    loaded = {}
    if not path.exists():
        return loaded

    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.lower().startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = clean_value(v)
        if not k:
            continue
        if override or k not in os.environ:
            os.environ[k] = v
            loaded[k] = v
    return loaded


def clean_value(v: str) -> str:
    """Strip whitespace and any flavour of surrounding quote."""
    v = v.strip()
    while len(v) >= 2 and v[0] in _QUOTES and v[-1] in _QUOTES:
        v = v[1:-1].strip()
    # strip any remaining stray quote chars at the ends
    v = v.strip("".join(_QUOTES)).strip()
    return v


def describe(value: str | None) -> str:
    """Safe description of a credential: length and shape, never the value."""
    if value is None:
        return "NOT SET"
    bad = [c for c in value if not (c.isalnum() or c in "-_")]
    desc = f"len={len(value)} starts={value[:4]!r} ends={value[-2:]!r}"
    if bad:
        desc += f"  !! contains non-alphanumeric: {sorted(set(bad))!r}"
    if value != value.strip():
        desc += "  !! leading/trailing whitespace"
    return desc


# Accepted names, in priority order. ALPACA_* is checked FIRST on purpose: a
# stale APCA_* pair sitting in the shell should not beat the .env pair.
KEY_NAMES = ["ALPACA_KEY", "ALPACA_API_KEY", "ALPACA_KEY_ID",
             "ALPACA_API_KEY_ID", "APCA_API_KEY_ID"]
SECRET_NAMES = ["ALPACA_SECRET", "ALPACA_API_SECRET", "ALPACA_SECRET_KEY",
                "ALPACA_API_SECRET_KEY", "APCA_API_SECRET_KEY"]


def _first(names):
    """Return (cleaned_value, name_it_came_from) for the first name set."""
    for n in names:
        v = os.environ.get(n)
        if v and clean_value(v):
            return clean_value(v), n
    return None, None


def get_credentials(with_source: bool = False):
    """
    Load .env, then find credentials under ANY accepted name.

    Different Alpaca SDKs and examples spell these differently. Reading only
    one spelling means a correct .env is ignored and whatever stale value is in
    the shell gets used instead -- which fails as a 401 with nothing pointing
    at the name mismatch as the cause.
    """
    load_env()
    key, kname = _first(KEY_NAMES)
    sec, sname = _first(SECRET_NAMES)
    if with_source:
        return key, sec, kname, sname
    return key, sec


def get_setting(names, default=None):
    v, _ = _first(names if isinstance(names, (list, tuple)) else [names])
    return v if v else default


def get_feed() -> str:
    return (get_setting(["ALPACA_DATA_FEED", "APCA_DATA_FEED"], "sip")
            or "sip").strip().lower()
