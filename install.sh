#!/usr/bin/env bash
# Mission Control — one-shot installer.
#
#   git clone <repo> mission-control
#   cd mission-control
#   ./install.sh
#   open http://127.0.0.1:8765/
#
# Idempotent: re-running upgrades deps and re-builds the UI; never destroys
# data, .env, or existing symlinks pointing elsewhere.
#
# What `./install.sh` leaves running, with no further user action:
#   • A launchd-managed FastAPI server (com.missioncontrol.server, port 8765)
# Auto-starts at user login and restarts if killed. Use `mc service` to manage.
#
# Flags:
#   --no-launchd   Skip the launchd plist generation (no auto-start).
#   --bin-dir DIR  Where to symlink `mc` (default: ~/.local/bin).
#   --skip-ui      Don't build the frontend (api-only setup).
#   --skip-deps    Don't run pip / npm install (just do dirs + symlink).
#   -h | --help    Print this help.

set -euo pipefail

# ── parse flags ─────────────────────────────────────────────────────────
INSTALL_LAUNCHD=1
SYMLINK_DIR="$HOME/.local/bin"
SKIP_UI=0
SKIP_DEPS=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-launchd)  INSTALL_LAUNCHD=0;;
    --bin-dir)     SYMLINK_DIR="$2"; shift;;
    --skip-ui)     SKIP_UI=1;;
    --skip-deps)   SKIP_DEPS=1;;
    -h|--help)     sed -n '2,/^set -/p' "$0" | sed 's/^# \{0,1\}//' | sed '$d'; exit 0;;
    *) echo "unknown flag: $1" >&2; exit 1;;
  esac
  shift
done

# ── colours (only if stdout is a TTY) ───────────────────────────────────
if [[ -t 1 ]]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
  C_DIM=$'\033[2m'; C_BOLD=$'\033[1m'; C_RESET=$'\033[0m'
else
  C_OK=""; C_WARN=""; C_ERR=""; C_DIM=""; C_BOLD=""; C_RESET=""
fi

ok()    { printf '%s✓%s %s\n'  "$C_OK"   "$C_RESET" "$*"; }
warn()  { printf '%s!%s %s\n'  "$C_WARN" "$C_RESET" "$*"; }
err()   { printf '%s✗%s %s\n'  "$C_ERR"  "$C_RESET" "$*" >&2; }
step()  { printf '\n%s▸ %s%s\n' "$C_BOLD" "$*" "$C_RESET"; }
hint()  { printf '  %s%s%s\n'  "$C_DIM"  "$*" "$C_RESET"; }

REPO_ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_ROOT"

# ── prereq checks ───────────────────────────────────────────────────────
step "Prerequisites"

if ! command -v python3 >/dev/null 2>&1; then
  err "python3 not found on PATH"; exit 1
fi
PY_VER=$(python3 -c 'import sys;print(f"{sys.version_info[0]}.{sys.version_info[1]}")')
PY_MAJOR=$(python3 -c 'import sys;print(sys.version_info[0])')
PY_MINOR=$(python3 -c 'import sys;print(sys.version_info[1])')
if (( PY_MAJOR < 3 )) || { (( PY_MAJOR == 3 )) && (( PY_MINOR < 10 )); }; then
  err "python3 must be ≥ 3.10 (found $PY_VER)"
  hint "macOS-shipped 3.9 lacks PEP 585 / PEP 604 syntax used here. Use brew or pyenv."
  exit 1
fi
ok "python $PY_VER  ($(command -v python3))"

if [[ $SKIP_UI -eq 0 ]]; then
  if ! command -v node >/dev/null 2>&1; then
    err "node not found on PATH (re-run with --skip-ui to skip the frontend)"; exit 1
  fi
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
  if (( NODE_MAJOR < 22 )); then
    warn "node $(node -v) — Vite expects ≥ 22; build may still work but is unsupported"
  else
    ok "node $(node -v)  ($(command -v node))"
  fi
  command -v npm >/dev/null 2>&1 || { err "npm not found"; exit 1; }
fi

# ── data dir ────────────────────────────────────────────────────────────
step "Data directory"
DATA_DIR="${MC_DATA_DIR:-$HOME/.mission-control}"
mkdir -p "$DATA_DIR"
ok "data dir   $DATA_DIR"

# ── .env scaffold ───────────────────────────────────────────────────────
# .env is fully optional — Mission Control boots fine without one (every
# env var has a baked-in default; load_dotenv silently skips when the
# file is absent). install.sh seeds one from .env.example so the user
# has a starting point to drop their Anthropic key into when needed.
step "Environment file"
if [[ -f .env ]]; then
  ok ".env present (left untouched)"
  chmod 600 .env || warn "couldn't chmod 600 .env"
elif [[ -f .env.example ]]; then
  cp .env.example .env
  chmod 600 .env
  ok ".env scaffolded from .env.example (chmod 600)"
else
  hint ".env.example missing — skipping scaffold (Mission Control still works without .env)"
fi

# ── python deps ─────────────────────────────────────────────────────────
if [[ $SKIP_DEPS -eq 0 ]]; then
  step "Python dependencies"
  if python3 -m pip --version >/dev/null 2>&1; then
    if [[ -n "${VIRTUAL_ENV:-}" ]]; then
      python3 -m pip install --upgrade pip >/dev/null
      python3 -m pip install -r scripts/requirements.txt
      ok "installed into venv  ($VIRTUAL_ENV)"
    else
      # PEP 668: brew + Debian + recent Pythons mark their install as
      # externally-managed and reject `--user` installs by default.
      # Retry with --break-system-packages (still --user-scoped, so it
      # only writes to ~/.local/lib/pythonX.Y/site-packages — never
      # touches the system / brew install).
      python3 -m pip install --user --upgrade pip >/dev/null 2>&1 || true
      if python3 -m pip install --user -r scripts/requirements.txt 2>/tmp/mc-pip-err; then
        ok "installed (user-site)"
      elif grep -q "externally-managed-environment" /tmp/mc-pip-err; then
        hint "PEP 668 externally-managed env — retrying with --break-system-packages --user"
        python3 -m pip install --user --break-system-packages -r scripts/requirements.txt
        ok "installed (user-site, --break-system-packages)"
      else
        cat /tmp/mc-pip-err >&2
        exit 1
      fi
      rm -f /tmp/mc-pip-err
    fi
  else
    err "python3 -m pip not available"
    hint "install pip first: python3 -m ensurepip --upgrade"
    exit 1
  fi
fi

# ── ui build ────────────────────────────────────────────────────────────
if [[ $SKIP_UI -eq 0 ]]; then
  step "Frontend"
  pushd ui >/dev/null
  if [[ ! -d node_modules ]]; then
    npm install
  else
    hint "node_modules present — running npm ci to keep lockfile authoritative"
    npm ci || npm install
  fi
  npm run build
  popd >/dev/null
  ok "ui/dist built  $(du -sh ui/dist 2>/dev/null | awk '{print $1}')"
fi

# ── mc symlink ──────────────────────────────────────────────────────────
step "CLI"
mkdir -p "$SYMLINK_DIR"
TARGET="$SYMLINK_DIR/mc"
SOURCE="$REPO_ROOT/bin/mc"
if [[ -L "$TARGET" ]]; then
  CURRENT=$(readlink "$TARGET")
  if [[ "$CURRENT" == "$SOURCE" ]]; then
    ok "mc already symlinked  $TARGET"
  else
    warn "$TARGET points to a different mc ($CURRENT) — leaving it alone"
    hint "remove it manually if you want this clone's mc on PATH:  rm $TARGET"
  fi
elif [[ -e "$TARGET" ]]; then
  warn "$TARGET exists and is not a symlink — leaving it alone"
else
  ln -s "$SOURCE" "$TARGET"
  ok "symlinked  $TARGET → $SOURCE"
fi

# Ensure $SYMLINK_DIR is on PATH; warn if not.
case ":$PATH:" in
  *":$SYMLINK_DIR:"*) :;;
  *) warn "$SYMLINK_DIR is not on \$PATH — add this to your shell rc:"
     hint "export PATH=\"\$HOME/.local/bin:\$PATH\"";;
esac

# ── rate-card cache warm-up ─────────────────────────────────────────────
# Fetch the LiteLLM rate card now so the first dashboard view shows real
# prices, not $0. Mission Control deliberately ships with no hardcoded
# fallback prices (`scripts/runtimes/rates/loader.py`) — when the cache
# is missing and the network is unreachable, every cost reads as $0
# until the next successful fetch. Fetching during install means the
# user's attention is on the terminal when a network problem surfaces.
#
# If the fetch fails here, the server's lifespan loop will still retry
# on a short backoff (5min → 15min → 1h → 6h) until first success, so
# this step is a polish, not a blocker — never exit non-zero on failure.
step "Rate-card cache"
if PYTHONPATH="$REPO_ROOT/scripts" python3 -c "
import sys
from runtimes.rates.fetcher import fetch_and_cache
ok, err = fetch_and_cache(timeout_s=10.0)
sys.exit(0 if ok else 1)
" 2>/tmp/mc-rates-warm.err; then
  ok "fetched current pricing from LiteLLM (refreshes every 24h)"
  hint "cache: ~/.mission-control/rates.cache.json"
else
  warn "rates fetch failed — cost displays will read \$0 until first successful fetch"
  if [[ -s /tmp/mc-rates-warm.err ]]; then
    hint "details: $(head -1 /tmp/mc-rates-warm.err)"
  fi
  hint "the server retries on 5m / 15m / 1h / 6h backoff until success"
  hint "or force a fetch manually:  mc rates --refresh --force"
fi
rm -f /tmp/mc-rates-warm.err

# ── launchd (optional) ──────────────────────────────────────────────────
if [[ $INSTALL_LAUNCHD -eq 1 ]]; then
  step "launchd"
  PLIST_DIR="$HOME/Library/LaunchAgents"
  mkdir -p "$PLIST_DIR"
  PY_BIN="$(command -v python3)"
  MC_PORT_VAL="${MC_PORT:-8765}"

  # Server plist — boots the FastAPI app at login, KeepAlive=true so a
  # crash auto-restarts. Free port 8765 first: any existing uvicorn
  # bound to it (manual `mc serve`, or a leftover process from a
  # previous install) is killed so the launchd-managed instance can
  # bind. Only matches uvicorn workers serving server:app — other
  # listeners on 8765 are left alone.
  step "launchd · server"
  EXISTING_PIDS=$(lsof -ti:"$MC_PORT_VAL" -sTCP:LISTEN 2>/dev/null || true)
  for pid in $EXISTING_PIDS; do
    if ps -p "$pid" -o command= 2>/dev/null | grep -q 'server:app'; then
      kill "$pid" 2>/dev/null || true
      hint "stopped pre-existing uvicorn pid=$pid (was holding port $MC_PORT_VAL)"
    fi
  done
  # Auto-build the UI bundle if missing — mc serve builds on first run,
  # but the launchd-managed instance never goes through that path.
  if [[ ! -f ui/dist/index.html && $SKIP_UI -eq 0 ]]; then
    hint "ui/dist missing — building once before loading server plist"
    pushd ui >/dev/null && npm run build && popd >/dev/null
  fi
  cat > "$PLIST_DIR/com.missioncontrol.server.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.missioncontrol.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY_BIN</string>
    <string>-m</string>
    <string>uvicorn</string>
    <string>server:app</string>
    <string>--app-dir</string>
    <string>$REPO_ROOT/scripts</string>
    <string>--host</string>
    <string>127.0.0.1</string>
    <string>--port</string>
    <string>$MC_PORT_VAL</string>
    <string>--log-level</string>
    <string>warning</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO_ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/mission-control-server.log</string>
  <key>StandardErrorPath</key><string>/tmp/mission-control-server.err</string>
</dict>
</plist>
EOF
  launchctl unload "$PLIST_DIR/com.missioncontrol.server.plist" 2>/dev/null || true
  launchctl load   "$PLIST_DIR/com.missioncontrol.server.plist"
  # Verify it actually came up — poll /api/health before giving up.
  # Captures plist typos / Python import errors at install time rather
  # than the user opening the dashboard to a connection refused. The
  # eager startup sync re-parses every JSONL on first boot, which can
  # take 30+ s for users with thousands of sessions, so we wait up to
  # 60 s before declaring failure.
  ATTEMPTS=0
  MAX_ATTEMPTS=60
  until curl -sS -o /dev/null -m 1 -w "%{http_code}" "http://127.0.0.1:$MC_PORT_VAL/api/health" 2>/dev/null | grep -q '^200$'; do
    ATTEMPTS=$((ATTEMPTS + 1))
    if (( ATTEMPTS >= MAX_ATTEMPTS )); then
      err "server failed to respond after ${MAX_ATTEMPTS}s — check /tmp/mission-control-server.err"
      break
    fi
    sleep 1
  done
  if (( ATTEMPTS < MAX_ATTEMPTS )); then
    if (( ATTEMPTS > 5 )); then
      ok "server loaded after ${ATTEMPTS}s (initial sync re-parsed JSONLs)  http://127.0.0.1:$MC_PORT_VAL/"
    else
      ok "server loaded  http://127.0.0.1:$MC_PORT_VAL/"
    fi
    hint "logs: /tmp/mission-control-server.{log,err}"
  fi

  # Clean up any pre-existing dispatcher plist from older installs --
  # the task-dispatcher feature has been removed.
  if [[ -f "$PLIST_DIR/com.missioncontrol.dispatcher.plist" ]]; then
    launchctl unload "$PLIST_DIR/com.missioncontrol.dispatcher.plist" 2>/dev/null || true
    rm -f "$PLIST_DIR/com.missioncontrol.dispatcher.plist"
    hint "removed legacy com.missioncontrol.dispatcher.plist (feature retired)"
  fi
fi

# ── done ────────────────────────────────────────────────────────────────
step "Setup complete"
echo
if [[ $INSTALL_LAUNCHD -eq 1 ]]; then
  printf "  %sDashboard is running:%s  http://127.0.0.1:${MC_PORT:-8765}/\n" "$C_BOLD" "$C_RESET"
  echo "    auto-starts at login · auto-restarts on crash"
  echo
  printf "  %sUseful commands:%s\n" "$C_BOLD" "$C_RESET"
  echo "    mc service status        # is the launchd-managed server running?"
  echo "    mc service restart       # cycle the server (e.g. after pulling new code)"
  echo "    mc service logs          # tail the server log"
  echo "    mc doctor                # 7 health checks (exits non-zero on red)"
else
  printf "  %sNext:%s\n" "$C_BOLD" "$C_RESET"
  echo "    mc serve                 # start the dashboard at http://127.0.0.1:${MC_PORT:-8765}/"
  echo "    mc doctor                # 7 health checks (exits non-zero on red)"
  echo "    mc status                # server + sync + runtime overview"
fi
echo
hint "docs: docs/operations/cli.md  ·  docs/getting-started/setup.md"
