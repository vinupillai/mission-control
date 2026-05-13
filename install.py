#!/usr/bin/env python3
"""
Mission Control — cross-platform installer.

    git clone <repo> mission-control
    cd mission-control
    python3 install.py

Works on macOS, Linux, and Windows. Idempotent: re-running upgrades deps
and rebuilds the UI; never destroys data, .env, or existing symlinks
pointing elsewhere.

What `install.py` does, in order:
    1. Verify prerequisites (Python ≥ 3.10, Node ≥ 22 unless --skip-ui).
    2. Create the data dir (~/.mission-control by default).
    3. Scaffold .env from .env.example (chmod 600 on POSIX).
    4. Install Python deps from scripts/requirements.txt.
    5. Build the UI bundle (npm install + npm run build).
    6. Drop an `mc` launcher onto PATH (symlink on POSIX, .bat on Windows).
    7. Warm the rates cache from LiteLLM upstream so first-load shows
       real prices, not $0.

After install completes, run `mc serve` (or `python scripts/cli.py serve`
if mc isn't on PATH) to start the dashboard at http://127.0.0.1:8765/.

For persistent auto-start, see docs/operations/auto-start.md — it's a
per-OS advanced topic, not part of the default install path.

Flags:
    --skip-ui      Don't build the frontend (api-only setup).
    --skip-deps    Don't run pip / npm install (dirs + symlink + .env only).
    --bin-dir DIR  Where to install the `mc` launcher (default: ~/.local/bin
                   on POSIX; %USERPROFILE%\\AppData\\Local\\Programs on Windows).
    -h | --help    Print this help.
"""
from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Optional

REPO_ROOT = Path(__file__).resolve().parent
IS_WINDOWS = platform.system() == "Windows"
IS_TTY = sys.stdout.isatty()


# ── output helpers ──────────────────────────────────────────────────────────
class _C:
    """ANSI colour codes — disabled when stdout isn't a TTY or on legacy Windows."""
    if IS_TTY and (not IS_WINDOWS or os.environ.get("WT_SESSION")):
        OK = "\033[32m"
        WARN = "\033[33m"
        ERR = "\033[31m"
        DIM = "\033[2m"
        BOLD = "\033[1m"
        RESET = "\033[0m"
    else:
        OK = WARN = ERR = DIM = BOLD = RESET = ""


def ok(msg: str) -> None:
    print(f"{_C.OK}\u2713{_C.RESET} {msg}")


def warn(msg: str) -> None:
    print(f"{_C.WARN}!{_C.RESET} {msg}")


def err(msg: str) -> None:
    print(f"{_C.ERR}\u2717{_C.RESET} {msg}", file=sys.stderr)


def step(msg: str) -> None:
    print(f"\n{_C.BOLD}\u25b8 {msg}{_C.RESET}")


def hint(msg: str) -> None:
    print(f"  {_C.DIM}{msg}{_C.RESET}")


# ── prereq checks ───────────────────────────────────────────────────────────
def check_python() -> None:
    step("Prerequisites")
    if sys.version_info < (3, 10):
        err(f"python ≥ 3.10 required (found {sys.version_info.major}.{sys.version_info.minor})")
        hint("macOS-shipped 3.9 lacks PEP 585 / PEP 604 syntax. Use brew, pyenv, or python.org.")
        sys.exit(1)
    ok(f"python {sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}  ({sys.executable})")


def check_node(skip_ui: bool) -> None:
    if skip_ui:
        return
    node = shutil.which("node")
    if not node:
        err("node not found on PATH (re-run with --skip-ui to skip the frontend)")
        hint("install Node ≥ 22 from https://nodejs.org/ or via your platform's package manager")
        sys.exit(1)
    npm = shutil.which("npm")
    if not npm:
        err("npm not found on PATH")
        sys.exit(1)
    try:
        version = subprocess.check_output([node, "--version"], text=True).strip()
        major = int(version.lstrip("v").split(".")[0])
    except (subprocess.CalledProcessError, ValueError):
        warn("could not parse node version; continuing")
        return
    if major < 22:
        warn(f"node {version} — Vite expects ≥ 22; build may still work but is unsupported")
    else:
        ok(f"node {version}  ({node})")


# ── data dir ────────────────────────────────────────────────────────────────
def setup_data_dir() -> Path:
    step("Data directory")
    data_dir = Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control"))
    data_dir.mkdir(parents=True, exist_ok=True)
    ok(f"data dir   {data_dir}")
    return data_dir


# ── .env scaffold ───────────────────────────────────────────────────────────
def setup_env_file() -> None:
    step("Environment file")
    env_path = REPO_ROOT / ".env"
    example_path = REPO_ROOT / ".env.example"
    if env_path.exists():
        ok(".env present (left untouched)")
        _try_chmod(env_path, 0o600)
        return
    if example_path.exists():
        shutil.copy2(example_path, env_path)
        _try_chmod(env_path, 0o600)
        ok(".env scaffolded from .env.example")
        return
    hint(".env.example missing — skipping scaffold (Mission Control still works without .env)")


def _try_chmod(path: Path, mode: int) -> None:
    """chmod 600 on POSIX; no-op on Windows (NTFS ACLs handle this differently)."""
    if IS_WINDOWS:
        return
    try:
        path.chmod(mode)
    except OSError:
        warn(f"couldn't chmod {oct(mode)} {path}")


# ── Python deps ─────────────────────────────────────────────────────────────
def install_python_deps(skip_deps: bool) -> None:
    if skip_deps:
        return
    step("Python dependencies")
    if not _has_pip():
        err("python3 -m pip not available")
        hint("install pip first: python -m ensurepip --upgrade")
        sys.exit(1)
    req = REPO_ROOT / "scripts" / "requirements.txt"
    if not req.exists():
        err(f"requirements file missing: {req}")
        sys.exit(1)

    in_venv = bool(os.environ.get("VIRTUAL_ENV")) or hasattr(sys, "real_prefix") or sys.prefix != sys.base_prefix

    pip_base = [sys.executable, "-m", "pip", "install"]
    if not in_venv:
        pip_base += ["--user"]

    # Try without --break-system-packages first; only escalate on PEP 668 errors.
    try:
        subprocess.run(pip_base + ["--upgrade", "pip"], check=False, capture_output=True)
        result = subprocess.run(pip_base + ["-r", str(req)], capture_output=True, text=True)
    except FileNotFoundError as e:
        err(f"pip invocation failed: {e}")
        sys.exit(1)

    if result.returncode == 0:
        ok("installed into venv" if in_venv else "installed (user-site)")
        return

    # PEP 668 retry path — externally-managed env on brew / Debian / recent Pythons.
    if "externally-managed-environment" in (result.stderr or ""):
        hint("PEP 668 externally-managed env — retrying with --break-system-packages")
        retry = subprocess.run(
            pip_base + ["--break-system-packages", "-r", str(req)],
            capture_output=True,
            text=True,
        )
        if retry.returncode == 0:
            ok("installed (user-site, --break-system-packages)")
            return
        sys.stderr.write(retry.stderr or "")
        sys.exit(1)

    sys.stderr.write(result.stderr or "")
    sys.exit(1)


def _has_pip() -> bool:
    try:
        return subprocess.run(
            [sys.executable, "-m", "pip", "--version"],
            capture_output=True,
        ).returncode == 0
    except FileNotFoundError:
        return False


# ── UI build ────────────────────────────────────────────────────────────────
def build_ui(skip_ui: bool) -> None:
    if skip_ui:
        return
    step("Frontend")
    ui_dir = REPO_ROOT / "ui"
    if not ui_dir.is_dir():
        warn(f"{ui_dir} not found — skipping UI build")
        return
    npm = shutil.which("npm")
    if not npm:
        err("npm not on PATH")
        sys.exit(1)

    if (ui_dir / "node_modules").is_dir():
        hint("node_modules present — running npm ci to keep lockfile authoritative")
        rc = subprocess.run([npm, "ci"], cwd=str(ui_dir)).returncode
        if rc != 0:
            hint("npm ci failed — falling back to npm install")
            subprocess.run([npm, "install"], cwd=str(ui_dir), check=True)
    else:
        subprocess.run([npm, "install"], cwd=str(ui_dir), check=True)

    subprocess.run([npm, "run", "build"], cwd=str(ui_dir), check=True)
    dist = ui_dir / "dist"
    if dist.is_dir():
        size = _humansize(_dirsize(dist))
        ok(f"ui/dist built  {size}")


def _dirsize(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


def _humansize(bytes_: int) -> str:
    size = float(bytes_)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024:
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


# ── mc launcher ─────────────────────────────────────────────────────────────
def install_mc_launcher(bin_dir: Optional[str]) -> None:
    step("CLI")
    if IS_WINDOWS:
        _install_mc_windows(bin_dir)
    else:
        _install_mc_posix(bin_dir)


def _install_mc_posix(bin_dir: Optional[str]) -> None:
    target_dir = Path(bin_dir) if bin_dir else (Path.home() / ".local" / "bin")
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / "mc"
    source = REPO_ROOT / "bin" / "mc"
    if not source.exists():
        err(f"bin/mc not found at {source}")
        return
    if target.is_symlink():
        current = target.resolve()
        if current == source.resolve():
            ok(f"mc already symlinked  {target}")
        else:
            warn(f"{target} points to a different mc ({current}) — leaving it alone")
            hint(f"remove it manually if you want this clone's mc on PATH:  rm {target}")
    elif target.exists():
        warn(f"{target} exists and is not a symlink — leaving it alone")
    else:
        target.symlink_to(source)
        ok(f"symlinked  {target} -> {source}")
    _warn_if_not_on_path(target_dir)


def _install_mc_windows(bin_dir: Optional[str]) -> None:
    target_dir = Path(bin_dir) if bin_dir else (Path.home() / "AppData" / "Local" / "Programs" / "mission-control")
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / "mc.bat"
    cli_path = REPO_ROOT / "scripts" / "cli.py"
    # Windows .bat launcher that just dispatches to the Python CLI.
    target.write_text(
        f"@echo off\r\n"
        f'"{sys.executable}" "{cli_path}" %*\r\n',
        encoding="utf-8",
    )
    ok(f"wrote launcher  {target}")
    _warn_if_not_on_path(target_dir)


def _warn_if_not_on_path(directory: Path) -> None:
    path_entries = [Path(p) for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    if directory in path_entries:
        return
    warn(f"{directory} is not on $PATH — add it to use the `mc` command")
    if IS_WINDOWS:
        hint(f"powershell: setx PATH \"%PATH%;{directory}\"")
    else:
        hint(f'add to your shell rc:  export PATH="{directory}:$PATH"')


# ── rates warm-fetch ────────────────────────────────────────────────────────
def warm_rates_cache() -> None:
    step("Rate-card cache")
    # Import inline because scripts/ may not be on sys.path during install.
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    try:
        from runtimes.rates.fetcher import fetch_and_cache  # type: ignore[import-not-found]
    except ImportError as e:
        warn(f"couldn't import rate fetcher ({e}) — server will fetch on first boot")
        return
    success, error = fetch_and_cache(timeout_s=10.0)
    if success:
        ok("fetched current pricing from LiteLLM (refreshes every 24h)")
        hint(f"cache: {Path.home() / '.mission-control' / 'rates.cache.json'}")
    else:
        warn("rates fetch failed — cost displays will read $0 until first successful fetch")
        if error:
            hint(f"details: {error}")
        hint("the server retries on 5m / 15m / 1h / 6h backoff until success")
        hint("or force a fetch manually:  mc rates --refresh --force")


# ── finale ──────────────────────────────────────────────────────────────────
def print_finale() -> None:
    step("Setup complete")
    print()
    if IS_WINDOWS:
        cmd_serve = "mc serve"
        cmd_open = "start http://127.0.0.1:8765/"
    else:
        cmd_serve = "mc serve"
        cmd_open = "open http://127.0.0.1:8765/" if platform.system() == "Darwin" else "xdg-open http://127.0.0.1:8765/"

    print(f"  {_C.BOLD}Run the dashboard:{_C.RESET}")
    print(f"    {cmd_serve}                  # starts at http://127.0.0.1:8765/")
    print()
    print(f"  {_C.BOLD}Open it in your browser:{_C.RESET}")
    print(f"    {cmd_open}")
    print()
    print(f"  {_C.BOLD}Useful commands:{_C.RESET}")
    print(f"    mc doctor                # health checks (exits non-zero on red)")
    print(f"    mc status                # server + sync + runtime overview")
    print()
    hint("for persistent auto-start (macOS launchd, Linux systemd, Windows Service),")
    hint("see docs/operations/auto-start.md")
    hint("docs:  docs/operations/cli.md  ·  docs/getting-started/setup.md")


# ── main ────────────────────────────────────────────────────────────────────
def main() -> int:
    parser = argparse.ArgumentParser(
        prog="install.py",
        description=textwrap.dedent(__doc__ or "").strip(),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--skip-ui", action="store_true", help="Don't build the frontend.")
    parser.add_argument("--skip-deps", action="store_true", help="Don't run pip / npm install.")
    parser.add_argument("--bin-dir", default=None, help="Where to install the mc launcher.")
    args = parser.parse_args()

    os.chdir(REPO_ROOT)

    check_python()
    check_node(args.skip_ui)
    setup_data_dir()
    setup_env_file()
    install_python_deps(args.skip_deps)
    build_ui(args.skip_ui)
    install_mc_launcher(args.bin_dir)
    warm_rates_cache()
    print_finale()
    return 0


if __name__ == "__main__":
    sys.exit(main())
