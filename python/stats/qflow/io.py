"""
Storage helpers. Prefers parquet; falls back to compressed pickle if no
parquet engine is installed so the pipeline still runs.
"""
from __future__ import annotations

from pathlib import Path

import pandas as pd

try:  # pragma: no cover
    import pyarrow  # noqa: F401
    _ENGINE = "pyarrow"
except ImportError:  # pragma: no cover
    try:
        import fastparquet  # noqa: F401
        _ENGINE = "fastparquet"
    except ImportError:
        _ENGINE = None


def _swap(path: Path, ext: str) -> Path:
    return path.with_suffix(ext)


def write_df(df: pd.DataFrame, path: Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if _ENGINE:
        out = _swap(path, ".parquet")
        df.to_parquet(out, engine=_ENGINE, index=True)
    else:
        out = _swap(path, ".pkl.gz")
        df.to_pickle(out, compression="gzip")
    return out


def read_df(path: Path) -> pd.DataFrame:
    path = Path(path)
    pq, pk = _swap(path, ".parquet"), _swap(path, ".pkl.gz")
    if pq.exists():
        return pd.read_parquet(pq)
    if pk.exists():
        return pd.read_pickle(pk, compression="gzip")
    raise FileNotFoundError(f"no bars at {pq} or {pk}")


def exists(path: Path) -> bool:
    path = Path(path)
    return _swap(path, ".parquet").exists() or _swap(path, ".pkl.gz").exists()


def load_symbol(bars_dir: Path, symbol: str) -> pd.DataFrame:
    """Concatenate every daily bar file for a symbol into one frame."""
    d = Path(bars_dir) / symbol
    if not d.exists():
        raise FileNotFoundError(f"no directory {d} -- run pull.py first")
    files = sorted([p for p in d.iterdir()
                    if p.suffix in (".parquet", ".gz")])
    if not files:
        raise FileNotFoundError(f"no bar files in {d}")
    frames = []
    for f in files:
        frames.append(read_df(f.with_suffix("")) if f.suffix == ".parquet"
                      else pd.read_pickle(f, compression="gzip"))
    df = pd.concat(frames).sort_index()
    df = df[~df.index.duplicated(keep="last")]
    df["symbol"] = symbol
    return df
