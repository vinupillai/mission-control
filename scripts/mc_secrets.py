"""Secret loading from `.env` at the repo root.

Used by Engineer 360 (and any other feature that needs an API key).

Design choices:
  * Lazy load — `.env` is read every call, not cached. The server
    process *does* load `.env` at startup via python-dotenv, but we
    re-read here so the user can rotate the key without restarting.
  * File-mode check — warns if `.env` isn't `0600`. Other tools may
    have created it with 644; we don't auto-chmod (could surprise the
    user) but we do log a warning.
  * Minimal subprocess env — `subprocess_env_for_anthropic()` returns
    a dict with ONLY the variables the runtime CLI actually needs.
    Stops accidental leakage of the server's full environment.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Optional


REPO_ROOT = Path(__file__).resolve().parent.parent
ENV_PATH = REPO_ROOT / ".env"


def _read_env_file(path: Path) -> dict[str, str]:
    """Tiny dotenv reader. We don't import python-dotenv here to keep
    the secrets module dependency-free and so callers can use it during
    request handling without a global env mutation.

    Handles: KEY=value, KEY="value", KEY='value', leading export, blanks,
    full-line comments. Quotes are stripped from value."""
    if not path.exists():
        return {}
    out: dict[str, str] = {}
    for line in path.read_text(errors="replace").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("export "):
            s = s[len("export "):].strip()
        if "=" not in s:
            continue
        k, v = s.split("=", 1)
        k = k.strip()
        v = v.strip()
        if (v.startswith('"') and v.endswith('"')) or (v.startswith("'") and v.endswith("'")):
            v = v[1:-1]
        out[k] = v
    return out


def _check_file_mode_warn(path: Path) -> None:
    """Warn (stderr) if `.env` isn't `0600`. Don't auto-chmod — it's
    surprising. The user is the right authority on file modes."""
    if not path.exists():
        return
    try:
        mode = path.stat().st_mode & 0o777
        if mode & 0o077:
            print(
                f"WARN: {path} mode is {oct(mode)} — secrets are world-readable. "
                f"Run: chmod 600 {path}",
                file=sys.stderr,
            )
    except Exception:
        pass


def get_anthropic_key() -> Optional[str]:
    """Return the Anthropic API key from `.env` (or `None` if absent).

    Reads `.env` fresh each call so the user can rotate the key without
    restarting the server. Falls back to `os.environ` only if `.env`
    doesn't define it — covers the case where the user prefers to
    export the key in their shell."""
    _check_file_mode_warn(ENV_PATH)
    env_file = _read_env_file(ENV_PATH)
    key = env_file.get("ANTHROPIC_API_KEY")
    if key:
        return key.strip() or None
    # Last resort: shell env
    return os.environ.get("ANTHROPIC_API_KEY") or None


def has_anthropic_key() -> bool:
    return bool(get_anthropic_key())


def subprocess_env_for_anthropic() -> dict[str, str]:
    """Build a minimal env dict for spawning the runtime CLI.

    Only includes:
      * ANTHROPIC_API_KEY  — the auth credential
      * PATH               — so the binary can find Node, etc.
      * HOME               — used by the CLI for state directories
      * USER, LANG, LC_*   — terminal-friendliness, no secrets

    Does NOT inherit the server's full env. Other endpoints' future
    subprocess spawns won't accidentally see this key, and this CLI
    spawn doesn't see anything else the server has."""
    key = get_anthropic_key()
    if not key:
        raise RuntimeError("ANTHROPIC_API_KEY not in .env or shell env")
    out: dict[str, str] = {
        "ANTHROPIC_API_KEY": key,
        "PATH":              os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME":              os.environ.get("HOME", str(Path.home())),
        "USER":              os.environ.get("USER", ""),
        "LANG":              os.environ.get("LANG", "en_US.UTF-8"),
    }
    # Locale env vars — claude CLI may need them for terminal output
    for k in ("LC_ALL", "LC_CTYPE"):
        v = os.environ.get(k)
        if v:
            out[k] = v
    return out
