#!/usr/bin/env python3
"""Mission Control CLI — `mc`.

Thin client over the FastAPI server at MC_SERVER (default
http://127.0.0.1:8765). Stdlib-only so it runs without venv setup —
argparse + urllib + json + sqlite3.

Commands:
    mc status                   server + DB + sync + runtimes overview
    mc doctor                   diagnostic checks (exit 1 on red)
    mc runtimes                 list registered runtimes
    mc sync [--force] [-r]      trigger an ingest pass
    mc summary [--range R]      KPIs for the active runtime
    mc sessions [--limit N]     recent sessions
    mc tasks list [--status S]  recent ops_tasks rows
    mc tasks show <id>          single task detail
    mc tasks new --prompt P     enqueue a task for the dispatcher
    mc rates [--refresh]        rate-card status / refresh

Global flags:
    --server URL                override MC_SERVER
    -r, --runtime ID            override MC_RUNTIME (default claude_code)
    --json                      machine-readable JSON instead of tables
    --no-color                  force plain output

Env:
    MC_SERVER       default http://127.0.0.1:8765
    MC_RUNTIME      default claude_code
    MC_DATA_DIR     default ~/.mission-control
    NO_COLOR        any value disables ANSI colour
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

# ── defaults ────────────────────────────────────────────────────────────

DEFAULT_SERVER = os.environ.get("MC_SERVER", "http://127.0.0.1:8765")
DEFAULT_RUNTIME = os.environ.get("MC_RUNTIME", "claude_code")
DATA_DIR = Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control"))
DB_PATH = DATA_DIR / "mission-control.db"
HTTP_TIMEOUT_S = float(os.environ.get("MC_HTTP_TIMEOUT", "10"))

# ── ANSI helpers ────────────────────────────────────────────────────────

_USE_COLOR = sys.stdout.isatty() and "NO_COLOR" not in os.environ
_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _set_color(on: bool) -> None:
    global _USE_COLOR
    _USE_COLOR = on


def _c(code: str, s: str) -> str:
    return f"\x1b[{code}m{s}\x1b[0m" if _USE_COLOR else s


def green(s: str) -> str:  return _c("32", s)
def red(s: str) -> str:    return _c("31", s)
def yellow(s: str) -> str: return _c("33", s)
def cyan(s: str) -> str:   return _c("36", s)
def dim(s: str) -> str:    return _c("2", s)
def bold(s: str) -> str:   return _c("1", s)


def _strip_ansi(s: str) -> str:
    return _ANSI.sub("", s)

# ── HTTP ────────────────────────────────────────────────────────────────


class APIError(RuntimeError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _request(server: str, method: str, path: str,
             *, params: dict | None = None, body: dict | None = None) -> Any:
    url = server.rstrip("/") + path
    if params:
        clean = {k: v for k, v in params.items() if v is not None}
        if clean:
            url += ("&" if "?" in url else "?") + urllib.parse.urlencode(clean)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, method=method, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        body_text = e.read().decode("utf-8", errors="replace") if e.fp else ""
        try:
            detail = json.loads(body_text).get("detail") or body_text
        except Exception:
            detail = body_text
        raise APIError(e.code, f"{e.code} {detail or e.reason}") from None
    except urllib.error.URLError as e:
        raise APIError(0, f"server unreachable at {server} ({e.reason})") from None


def _get(server: str, path: str, **params: Any) -> Any:
    return _request(server, "GET", path, params=params)


def _post(server: str, path: str, body: dict | None = None, **params: Any) -> Any:
    return _request(server, "POST", path, params=params, body=body or {})


def _delete(server: str, path: str, **params: Any) -> Any:
    return _request(server, "DELETE", path, params=params)

# ── formatting ──────────────────────────────────────────────────────────


def _humanize_age(value: Any) -> str:
    if value in (None, "", 0):
        return dim("—") if value is None else f"{value}"
    if isinstance(value, (int, float)):
        secs = float(value)
    else:
        try:
            dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            secs = (datetime.now(timezone.utc) - dt).total_seconds()
        except Exception:
            return str(value)
    if secs < 60:    return f"{int(secs)}s ago"
    if secs < 3600:  return f"{int(secs/60)}m ago"
    if secs < 86400: return f"{secs/3600:.1f}h ago"
    return f"{secs/86400:.1f}d ago"


def _humanize_duration(secs: float) -> str:
    if secs < 60:    return f"{int(secs)}s"
    if secs < 3600:  return f"{int(secs/60)}m {int(secs%60)}s"
    if secs < 86400: return f"{int(secs/3600)}h {int((secs%3600)/60)}m"
    return f"{int(secs/86400)}d {int((secs%86400)/3600)}h"


def _humanize_int(n: int | float | None) -> str:
    if n is None:
        return dim("—")
    return f"{int(n):,}"


def _humanize_money(n: float | None) -> str:
    if n is None:
        return dim("—")
    return f"$ {float(n):,.2f}"


def _truncate(s: str, n: int) -> str:
    if not s:
        return ""
    s = s.replace("\n", " ").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def _table(headers: list[str], rows: list[list[Any]]) -> str:
    norm_rows = [[str(c) if c is not None else "" for c in r] for r in rows]
    widths = [len(h) for h in headers]
    for r in norm_rows:
        for i, cell in enumerate(r):
            widths[i] = max(widths[i], len(_strip_ansi(cell)))
    out = ["  ".join(bold(h.ljust(widths[i])) for i, h in enumerate(headers))]
    for r in norm_rows:
        cells = []
        for i, cell in enumerate(r):
            pad = widths[i] - len(_strip_ansi(cell))
            cells.append(cell + " " * pad)
        out.append("  ".join(cells))
    return "\n".join(out)


def _emit(args: argparse.Namespace, payload: Any, render: Callable[[Any], None]) -> None:
    if getattr(args, "json", False):
        json.dump(payload, sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")
    else:
        render(payload)


def _status_dot(status: str) -> str:
    return {
        "pending":   yellow("●"),
        "running":   cyan("●"),
        "done":      green("●"),
        "completed": green("●"),
        "failed":    red("●"),
        "cancelled": dim("●"),
    }.get(status, dim("●"))

# ── commands ────────────────────────────────────────────────────────────


def cmd_status(args: argparse.Namespace) -> int:
    health = _get(args.server, "/api/health")
    runtimes = _get(args.server, "/api/runtimes")
    payload = {"server": args.server, "health": health, "runtimes": runtimes}

    def render(p: dict) -> None:
        h, rt = p["health"], p["runtimes"]
        ok = green("● up") if h.get("ok") else red("● down")
        print(f"{ok}  {bold(args.server)}  {dim('uptime ' + _humanize_duration(h.get('uptime_s') or 0))}")
        print(f"  sessions   {_humanize_int(h.get('sessions_indexed'))}"
              f"   tools {_humanize_int(h.get('tool_calls_indexed'))}"
              f"   usage-days {_humanize_int(h.get('usage_days_indexed'))}")
        sync = h.get("last_sync") or {}
        last = sync.get("at")
        counts = sync.get("counts") or {}
        dur = sync.get("duration_ms")
        print(f"  last sync  {_humanize_age(last)}"
              + (f"   {dim('took ' + str(dur) + 'ms')}" if dur is not None else "")
              + (f"   {dim(json.dumps(counts, separators=(',', ':')))}" if counts else ""))
        print(f"  db         {dim(str(DB_PATH))}")

        items = rt.get("items") or []
        if items:
            print()
            print(bold("Runtimes:"))
            rows = []
            for r in items:
                present = green("✓") if r.get("present") else red("✗")
                ingest = yellow("⏵") if r.get("ingesting") else " "
                rows.append([
                    f"{present}{ingest}",
                    r.get("id") or "",
                    r.get("label") or "",
                    r.get("lifecycle_status") or dim("—"),
                    r.get("version") or dim("—"),
                    _humanize_age(r.get("last_activity")),
                ])
            print(_table(["", "id", "label", "state", "version", "last activity"], rows))

    _emit(args, payload, render)
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    """Run a battery of checks. Exit code 0 if all pass, 1 otherwise."""
    checks: list[tuple[str, bool, str]] = []

    # 1. server reachable
    health: dict | None = None
    try:
        health = _get(args.server, "/api/health")
        checks.append(("server reachable", bool(health and health.get("ok")), args.server))
    except APIError as e:
        checks.append(("server reachable", False, str(e)))

    # 2. DB exists + writable directory
    db_exists = DB_PATH.exists()
    checks.append(("db file present", db_exists, str(DB_PATH) if db_exists else f"missing: {DB_PATH}"))
    dir_writable = DATA_DIR.exists() and os.access(DATA_DIR, os.W_OK)
    checks.append(("data dir writable", dir_writable, str(DATA_DIR)))

    # 3. ops_tasks table reachable (lazy-created so absence is OK)
    if db_exists:
        try:
            conn = sqlite3.connect(DB_PATH, timeout=5.0)
            conn.row_factory = sqlite3.Row
            row = conn.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()
            checks.append(("sessions table readable", True, f"{row['n']:,} rows"))
            conn.close()
        except Exception as e:
            checks.append(("sessions table readable", False, str(e)))

    # 4. last sync within 5 min
    if health:
        sync = health.get("last_sync") or {}
        last = sync.get("at")
        if last:
            try:
                dt = datetime.fromisoformat(str(last).replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                age = (datetime.now(timezone.utc) - dt).total_seconds()
                checks.append(("sync recent (≤ 5 min)", age <= 300,
                               f"{int(age)}s ago" if age <= 300 else f"stale ({_humanize_duration(age)})"))
            except Exception as e:
                checks.append(("sync recent (≤ 5 min)", False, f"unparseable timestamp: {last} ({e})"))
        else:
            checks.append(("sync recent (≤ 5 min)", False, "never synced"))

    # 5. at least one runtime detected
    try:
        rt = _get(args.server, "/api/runtimes")
        items = rt.get("items") or []
        present = [r for r in items if r.get("present")]
        checks.append(("runtimes detected", bool(present),
                       f"{len(present)}/{len(items)} present: " + ", ".join(r.get("id") for r in present)))
    except APIError as e:
        checks.append(("runtimes detected", False, str(e)))

    # 6. rates cache fresh-ish (warning only — counts as ok if source != error)
    try:
        rates = _get(args.server, "/api/rates")
        source = rates.get("source") or ""
        age = rates.get("cache_age_seconds")
        ok = source not in ("error", "")
        msg = f"source={source}" + (f", age {_humanize_duration(age)}" if age is not None else "")
        checks.append(("rates cache loaded", ok, msg))
    except APIError as e:
        checks.append(("rates cache loaded", False, str(e)))

    payload = {"checks": [{"name": n, "ok": ok, "detail": d} for n, ok, d in checks]}
    failed = [c for c in checks if not c[1]]

    def render(_: Any) -> None:
        for name, ok, detail in checks:
            mark = green("✓") if ok else red("✗")
            print(f"  {mark}  {name.ljust(28)} {dim(detail)}")
        print()
        if failed:
            print(red(f"✗ {len(failed)} of {len(checks)} checks failed"))
        else:
            print(green(f"✓ all {len(checks)} checks passed"))

    _emit(args, payload, render)
    return 1 if failed else 0


def cmd_runtimes(args: argparse.Namespace) -> int:
    rt = _get(args.server, "/api/runtimes")

    def render(p: dict) -> None:
        items = p.get("items") or []
        if not items:
            print(dim("no runtimes registered"))
            return
        rows = []
        for r in items:
            present = green("✓") if r.get("present") else red("✗")
            ingest = yellow("⏵") if r.get("ingesting") else " "
            caps = r.get("capabilities") or []
            rows.append([
                f"{present}{ingest}",
                r.get("id") or "",
                r.get("label") or "",
                r.get("lifecycle_status") or dim("—"),
                r.get("version") or dim("—"),
                _humanize_age(r.get("last_activity")),
                _truncate(", ".join(caps), 48),
            ])
        print(_table(["", "id", "label", "state", "version", "last activity", "capabilities"], rows))

    _emit(args, rt, render)
    return 0


def cmd_sync(args: argparse.Namespace) -> int:
    runtime = args.runtime if args.scope_runtime else None
    # `_post` collects URL params via **kwargs — a `params=` arg would land
    # in the catch-all dict as a literal "params" key (Python kwarg shadowing),
    # which is why earlier `mc sync --force` quietly didn't force anything.
    payload = _post(args.server, "/api/sync",
                    force=("true" if args.force else None),
                    runtime=runtime)

    def render(p: dict) -> None:
        last = (p.get("last_sync") or {})
        counts = last.get("counts") or {}
        dur = last.get("duration_ms")
        flags = []
        if p.get("force"):     flags.append("force")
        if p.get("runtime"):   flags.append(f"runtime={p['runtime']}")
        flag_str = f" [{', '.join(flags)}]" if flags else ""
        print(f"{green('✓')} sync ok{flag_str}"
              + (f"  {dim(str(dur) + 'ms')}" if dur is not None else "")
              + (f"  {dim(json.dumps(counts, separators=(',', ':')))}" if counts else ""))

    _emit(args, payload, render)
    return 0


def cmd_summary(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/summary",
                   range=args.range, runtime=args.runtime)

    def render(p: dict) -> None:
        rng = p.get("range") or "—"
        print(bold(f"Summary  ·  {rng}  ·  {args.runtime}"))
        print(f"  {dim('window')}      {p.get('start_date')} → {p.get('end_date')}")
        print(f"  sessions    {_humanize_int(p.get('sessions'))}")
        breakdown = (
            f"in={_humanize_int(p.get('input_tokens'))} "
            f"out={_humanize_int(p.get('output_tokens'))} "
            f"cache_r={_humanize_int(p.get('cache_read_tokens'))} "
            f"cache_c={_humanize_int(p.get('cache_create_tokens'))}"
        )
        print(f"  tokens      {_humanize_int(p.get('total_tokens'))}  {dim(breakdown)}")
        chr_ = p.get("cache_hit_rate")
        chr_pct = f"{chr_*100:.1f}%" if chr_ is not None else "—"
        print(f"  cache hit   {chr_pct}")
        print(f"  cost        {_humanize_money(p.get('cost_usd'))}")
        print(f"  tool calls  {_humanize_int(p.get('tool_calls'))}"
              + (f"  {red('errors=' + str(p.get('errors')))}" if p.get("errors") else ""))

    _emit(args, payload, render)
    return 0


def cmd_sessions(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/sessions",
                   range=args.range, limit=args.limit, runtime=args.runtime,
                   project=args.project, model=args.model)

    def render(p: dict) -> None:
        items = p.get("items") or []
        s = p.get("summary") or {}
        print(dim(f"{p.get('total', 0)} sessions in window · "
                  f"tokens={_humanize_int(s.get('tokens'))} · "
                  f"cost={_humanize_money(s.get('cost_usd'))} · "
                  f"projects={s.get('projects')}"))
        if not items:
            print(dim("(no sessions)"))
            return
        rows = []
        for r in items:
            sid = (r.get("session_id") or "")[:8]
            proj = _truncate((r.get("project") or "—").replace(str(Path.home()), "~"), 36)
            model = _truncate(r.get("model") or "—", 22)
            rows.append([
                sid,
                _humanize_age(r.get("started_at")),
                proj,
                model,
                _humanize_int(r.get("total_tokens")),
                _humanize_money(r.get("cost_usd")),
                _humanize_int(r.get("tool_count")),
                red(str(r.get("error_count"))) if r.get("error_count") else "0",
            ])
        print(_table(
            ["id", "started", "project", "model", "tokens", "cost", "tools", "errs"],
            rows,
        ))

    _emit(args, payload, render)
    return 0


def cmd_sessions_show(args: argparse.Namespace) -> int:
    payload = _get(args.server, f"/api/sessions/{args.session_id}", runtime=args.runtime)

    def render(p: dict) -> None:
        d = p.get("session") or {}
        sid = d.get("session_id") or args.session_id
        proj = (d.get("project") or "—").replace(str(Path.home()), "~")
        total = (d.get("input_tokens") or 0) + (d.get("output_tokens") or 0) \
              + (d.get("cache_read_tokens") or 0) + (d.get("cache_create_tokens") or 0)
        print(bold(f"Session {sid[:8]}") + dim(f"  ({sid})"))
        print(f"  project    {proj}")
        print(f"  model      {d.get('model') or '—'}")
        print(f"  cwd        {d.get('cwd') or '—'}")
        print(f"  branch     {d.get('git_branch') or '—'}")
        print(f"  started    {d.get('started_at') or '—'}  {dim(_humanize_age(d.get('started_at')))}")
        ended = d.get("ended_at")
        ended_str = f"{ended}  {dim(_humanize_age(ended))}" if ended else dim("—")
        print(f"  ended      {ended_str}")
        dur = d.get("duration_ms")
        print(f"  duration   {_humanize_duration(dur/1000) if dur else '—'}")
        cost_str = _humanize_money(d.get("cost_usd"))
        print(f"  tokens     {_humanize_int(total)}  {dim('cost ' + cost_str)}")
        breakdown = (
            f"in={_humanize_int(d.get('input_tokens'))} "
            f"out={_humanize_int(d.get('output_tokens'))} "
            f"cache_r={_humanize_int(d.get('cache_read_tokens'))} "
            f"cache_c={_humanize_int(d.get('cache_create_tokens'))}"
        )
        print(f"             {dim(breakdown)}")
        errs = d.get("error_count")
        err_str = f"  {red('errors=' + str(errs))}" if errs else ""
        print(f"  tools      {_humanize_int(d.get('tool_count'))}{err_str}")
        if d.get("assistant_turns") is not None:
            print(f"  turns      a={d.get('assistant_turns')} u={d.get('user_turns')}")
        tools = p.get("tools") or []
        if tools:
            print()
            print(bold("Top tools:"))
            rows = [[t.get("tool_name") or "—",
                     _humanize_int(t.get("calls")),
                     red(str(t.get("errors"))) if t.get("errors") else "0"]
                    for t in tools[:8]]
            print(_table(["name", "calls", "errs"], rows))

    _emit(args, payload, render)
    return 0


def cmd_replay(args: argparse.Namespace) -> int:
    payload = _get(args.server, f"/api/sessions/{args.session_id}/replay",
                   runtime=args.runtime)

    def render(d: dict) -> None:
        cf = d.get("context_fill") or []
        counts = d.get("counts") or {}
        events = d.get("events") or []
        sid = args.session_id
        truncated = d.get("truncated")
        max_events = d.get("max_events")
        print(bold(f"Replay {sid[:8]}") + dim(f"  ({sid})"))
        print(f"  events       {_humanize_int(len(events))}"
              + (f"  {dim(f'(truncated, max {max_events})')}" if truncated else ""))
        if counts:
            line = "  ".join(f"{k}={_humanize_int(v)}" for k, v in counts.items() if v)
            print(f"  by kind      {dim(line)}")
        if cf and isinstance(cf, list):
            peak = max((c.get("tokens") or 0) for c in cf)
            last = cf[-1]
            print(f"  ctx peak     {_humanize_int(peak)} tokens")
            print(f"  ctx last     {_humanize_int(last.get('tokens'))} tokens"
                  f"  {dim(_humanize_age(last.get('ts')))}")
        if events:
            tail_n = max(1, args.tail) if args.tail else 15
            tail = events[-tail_n:]
            print()
            print(bold(f"Last {len(tail)} events:"))
            rows = []
            for e in tail:
                ts = e.get("ts") or e.get("timestamp")
                kind = e.get("kind") or e.get("type") or "—"
                label = e.get("tool_name") or e.get("text") or e.get("summary") or ""
                rows.append([
                    _humanize_age(ts),
                    kind,
                    _truncate(str(label), 64),
                ])
            print(_table(["age", "kind", "label"], rows))

    _emit(args, payload, render)
    return 0


def cmd_decisions_list(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/decisions/pending")

    def render(p: dict) -> None:
        items = p.get("items") or []
        if not items:
            print(dim("(no pending decisions)"))
            return
        rows = [[
            r.get("id"),
            _humanize_age(r.get("created_at")),
            (r.get("session_id") or "—")[:8],
            _truncate(r.get("prompt") or "", 72),
        ] for r in items]
        print(_table(["id", "created", "session", "prompt"], rows))

    _emit(args, payload, render)
    return 0


def cmd_decisions_show(args: argparse.Namespace) -> int:
    payload = _get(args.server, f"/api/decisions/{args.decision_id}")

    def render(p: dict) -> None:
        d = p.get("decision") or {}
        s = p.get("session") or {}
        print(bold(f"Decision #{d.get('id')}") + dim(f"  ({d.get('status')})"))
        print(f"  created    {d.get('created_at')}  {dim(_humanize_age(d.get('created_at')))}")
        print(f"  session    {d.get('session_id') or '—'}")
        if s:
            print(f"  project    {s.get('project') or '—'}")
            print(f"  model      {s.get('model') or '—'}")
        print(f"  prompt:")
        for line in (d.get("prompt") or "").splitlines() or [""]:
            print(f"    {line}")

    _emit(args, payload, render)
    return 0


def cmd_cache(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/cache/insights",
                   range=args.range, runtime=args.runtime)

    def render(p: dict) -> None:
        s = p.get("summary") or {}
        print(bold(f"Cache insights  ·  {p.get('range')}  ·  {args.runtime}"))
        print(f"  window           {p.get('start_date')} → {p.get('end_date')}")
        hr = s.get("overall_hit_rate")
        target = s.get("target_hit_rate")
        target_str = f"  {dim('target ' + str(int(target*100)) + '%')}" if target else ""
        hr_main = f"{hr*100:.1f}%" if hr is not None else "—"
        print(f"  hit rate         {hr_main}{target_str}")
        if s.get("today_hit_rate") is not None:
            print(f"  today hit rate   {s['today_hit_rate']*100:.1f}%")
        print(f"  cache reads      {_humanize_int(s.get('cache_read_tokens'))}")
        print(f"  billable tokens  {_humanize_int(s.get('billable_tokens'))}")
        print(f"  efficiency       {s.get('efficiency_multiplier'):.2f}×" if s.get("efficiency_multiplier") else "  efficiency       —")
        print(f"  actual cost      {_humanize_money(s.get('actual_cost_usd'))}")
        print(f"  would-have cost  {_humanize_money(s.get('would_have_cost_usd'))}")
        sph = s.get("savings_per_hour")
        sph_str = f"  {dim(_humanize_money(sph) + '/hr')}" if sph else ""
        print(f"  savings          {green(_humanize_money(s.get('savings_usd')))}{sph_str}")
        if s.get("annualized_savings_usd"):
            print(f"  annualised       {green(_humanize_money(s['annualized_savings_usd']))}")
        if s.get("current_streak_days") is not None:
            longest = s.get("longest_streak_days")
            print(f"  streak           {s['current_streak_days']}d  {dim('(longest ' + str(longest) + 'd)')}")

    _emit(args, payload, render)
    return 0


def cmd_context(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/context/health",
                   range=args.range, runtime=args.runtime)

    def render(p: dict) -> None:
        s = p.get("summary") or {}
        print(bold(f"Context health  ·  {p.get('range')}  ·  {args.runtime}"))
        print(f"  window           {p.get('start_date')} → {p.get('end_date')}")
        print(f"  billable tokens  {_humanize_int(s.get('billable_tokens'))}")
        print(f"  cache reads      {_humanize_int(s.get('cache_read_tokens'))}")
        print(f"  cache creates    {_humanize_int(s.get('cache_create_tokens'))}")
        print(f"  fresh share      {s['fresh_share']*100:.2f}%" if s.get("fresh_share") is not None else "  fresh share      —")
        print(f"  actual cost      {_humanize_money(s.get('actual_cost'))}")
        print(f"  ideal cost       {_humanize_money(s.get('ideal_cost'))}")
        leak = s.get("leak")
        if leak is not None:
            tone = green if leak < 1 else yellow if leak < 10 else red
            lph = s.get("leak_per_hour")
            lph_str = f"  {dim(_humanize_money(lph) + '/hr')}" if lph is not None else ""
            print(f"  leak             {tone(_humanize_money(leak))}{lph_str}")
        if s.get("leak_annualized") is not None:
            print(f"  annualised leak  {_humanize_money(s['leak_annualized'])}")

    _emit(args, payload, render)
    return 0


def cmd_activity(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/usage/heatmap",
                   range=args.range, runtime=args.runtime)

    def render(p: dict) -> None:
        cells = p.get("cells") or []
        print(bold(f"Activity  ·  last {p.get('days')} days  ·  {args.runtime}"))
        if not cells:
            print(dim("(no activity)"))
            return
        # Print recent N days as a vertical table.
        recent = cells[-args.limit:] if args.limit else cells[-14:]
        rows = []
        for c in recent:
            today = " *" if c.get("is_today") else "  "
            sessions = int(c.get("sessions") or 0)
            rows.append([
                f"{c.get('date')}{today}",
                _humanize_int(sessions) if sessions else dim("0"),
                _humanize_int(c.get("tokens")),
                _humanize_money(c.get("cost_usd")),
            ])
        print(_table(["date", "sessions", "tokens", "cost"], rows))

    _emit(args, payload, render)
    return 0


def cmd_tools(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/tools/by-count",
                   range=args.range, runtime=args.runtime, limit=args.limit)

    def render(p: dict) -> None:
        items = p.get("items") or []
        print(bold(f"Tools  ·  {args.range}  ·  {args.runtime}"))
        if not items:
            print(dim("(no tool calls)"))
            return
        rows = []
        for r in items:
            avg = r.get("avg_ms")
            avg_s = f"{avg/1000:.2f} s" if avg else "—"
            share = r.get("share")
            share_s = f"{share*100:.1f}%" if share is not None else "—"
            errs = r.get("errors") or 0
            rows.append([
                _truncate(r.get("tool_name") or "—", 30),
                _humanize_int(r.get("calls")),
                share_s,
                _humanize_int(r.get("sessions")),
                avg_s,
                red(_humanize_int(errs)) if errs else "0",
            ])
        print(_table(["name", "calls", "share", "sessions", "avg", "errs"], rows))

    _emit(args, payload, render)
    return 0


def cmd_tokens(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/usage/tokens",
                   range=args.range, runtime=args.runtime)

    def render(p: dict) -> None:
        days = p.get("days") or []
        print(bold(f"Tokens / day  ·  {p.get('range')}  ·  {args.runtime}"))
        if not days:
            print(dim("(no token usage)"))
            return
        rows = []
        for d in days[-args.limit:] if args.limit else days:
            total = (d.get("input_tokens") or 0) + (d.get("output_tokens") or 0) \
                  + (d.get("cache_read_tokens") or 0) + (d.get("cache_create_tokens") or 0)
            rows.append([
                d.get("date") or "—",
                _humanize_int(d.get("sessions")),
                _humanize_int(total),
                _humanize_int(d.get("input_tokens")),
                _humanize_int(d.get("output_tokens")),
                _humanize_int(d.get("cache_read_tokens")),
                _humanize_money(d.get("cost_usd")),
            ])
        print(_table(["date", "sess", "total", "in", "out", "cache_r", "cost"], rows))

    _emit(args, payload, render)
    return 0


def cmd_actions_log(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/actions/log",
                   runtime=args.runtime, limit=args.limit)

    def render(p: dict) -> None:
        items = p.get("items") or []
        if not items:
            print(dim("(no actions yet)"))
            return
        if args.kind:
            items = [r for r in items if r.get("kind") == args.kind]
        rows = []
        for r in items[: args.limit]:
            target = (r.get("target_path") or "").replace(str(Path.home()), "~")
            rows.append([
                r.get("id"),
                r.get("kind") or "—",
                r.get("status") or "—",
                _humanize_age(r.get("created_at")),
                _truncate(target, 56),
            ])
        print(_table(["id", "kind", "status", "created", "target"], rows))

    _emit(args, payload, render)
    return 0


def cmd_tasks_list(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/tasks",
                   limit=args.limit, runtime=args.runtime)
    items = payload.get("items") or []
    if args.status:
        items = [r for r in items if r.get("status") == args.status]

    def render(_: dict) -> None:
        if not items:
            print(dim("(no tasks)"))
            return
        rows = []
        for r in items:
            rows.append([
                r.get("id"),
                _status_dot(r.get("status") or "") + " " + (r.get("status") or "—"),
                r.get("mode") or "—",
                _humanize_age(r.get("created_at")),
                _truncate(r.get("model") or "—", 18),
                _truncate(r.get("prompt") or "", 56),
            ])
        print(_table(["id", "status", "mode", "created", "model", "prompt"], rows))

    _emit(args, {"items": items}, render)
    return 0


def cmd_tasks_show(args: argparse.Namespace) -> int:
    payload = _get(args.server, "/api/tasks", limit=200, runtime=args.runtime)
    rows = payload.get("items") or []
    match = next((r for r in rows if r.get("id") == args.task_id), None)
    if not match:
        # Fallback: query DB directly (in case task is older than the API's window).
        if DB_PATH.exists():
            try:
                conn = sqlite3.connect(DB_PATH, timeout=5.0)
                conn.row_factory = sqlite3.Row
                r = conn.execute(
                    """SELECT id, prompt, mode, status, cwd, model,
                              created_at, claimed_at, completed_at, session_id, error, runtime
                       FROM ops_tasks WHERE id = ?""",
                    (args.task_id,),
                ).fetchone()
                conn.close()
                match = dict(r) if r else None
            except sqlite3.OperationalError:
                match = None
    if not match:
        print(red(f"task {args.task_id} not found"))
        return 1

    def render(t: dict) -> None:
        print(bold(f"Task #{t.get('id')}") + dim(f"  ({t.get('runtime')}, {t.get('mode')})"))
        print(f"  status     {_status_dot(t.get('status') or '')} {t.get('status')}")
        print(f"  created    {t.get('created_at')}  {dim(_humanize_age(t.get('created_at')))}")
        if t.get("claimed_at"):
            print(f"  claimed    {t.get('claimed_at')}  {dim(_humanize_age(t.get('claimed_at')))}")
        if t.get("completed_at"):
            print(f"  completed  {t.get('completed_at')}  {dim(_humanize_age(t.get('completed_at')))}")
        if t.get("session_id"):
            print(f"  session    {t.get('session_id')}")
        if t.get("model"):
            print(f"  model      {t.get('model')}")
        if t.get("cwd"):
            print(f"  cwd        {t.get('cwd')}")
        print(f"  prompt:")
        for line in (t.get("prompt") or "").splitlines() or [""]:
            print(f"    {line}")
        if t.get("error"):
            print(red("  error:"))
            for line in str(t.get("error")).splitlines():
                print(f"    {line}")

    _emit(args, match, render)
    return 0


def cmd_tasks_new(args: argparse.Namespace) -> int:
    body = {"prompt": args.prompt, "mode": args.mode}
    if args.cwd:
        body["cwd"] = args.cwd
    if args.model:
        body["model"] = args.model
    payload = _post(args.server, "/api/tasks", body=body, runtime=args.runtime)

    def render(p: dict) -> None:
        print(f"{green('✓')} task #{p.get('id')} queued"
              f"  {dim('(' + (p.get('status') or '') + ', ' + args.mode + ', ' + args.runtime + ')')}")

    _emit(args, payload, render)
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    """Start the FastAPI server. Auto-builds the UI bundle if missing."""
    repo_root = Path(__file__).resolve().parent.parent
    ui_dir = repo_root / "ui"
    ui_dist = ui_dir / "dist"
    scripts_dir = repo_root / "scripts"

    needs_build = not (ui_dist / "index.html").exists()
    if needs_build and not args.no_build:
        print(f"{yellow('▸')} ui/dist is missing — running `npm install && npm run build` (one-off, ~30s)")
        if not (ui_dir / "node_modules").exists():
            subprocess.run(["npm", "install"], cwd=str(ui_dir), check=True)
        subprocess.run(["npm", "run", "build"], cwd=str(ui_dir), check=True)
    elif needs_build:
        print(yellow("warning: ui/dist/index.html missing — dashboard at / will 404 (api still works)"))

    cmd = [
        sys.executable, "-m", "uvicorn", "server:app",
        "--app-dir", str(scripts_dir),
        "--host", args.host,
        "--port", str(args.port),
        "--log-level", args.log_level,
    ]
    if args.reload:
        cmd += ["--reload", "--reload-dir", str(scripts_dir)]

    print(f"{green('▸')} starting Mission Control")
    print(f"  {dim('dashboard')}  http://{args.host}:{args.port}/")
    print(f"  {dim('health')}     http://{args.host}:{args.port}/api/health")
    print(f"  {dim('press Ctrl-C to stop')}")
    print()

    os.execvp(cmd[0], cmd)
    return 0  # unreachable, but satisfies the type signature


# ---------------------------------------------------------------------------
# Service control — manage the launchd-loaded server (com.missioncontrol.server)
#
# The server plist is generated by install.sh and KeepAlive=true, so the
# user never has to run `mc serve` manually. These subcommands wrap the
# launchctl operations the user would otherwise type by hand:
#
#   mc service status   — is it loaded? running? on what port?
#   mc service restart  — kickstart (cycle) the running instance
#   mc service stop     — unload the plist (will not auto-restart on next login)
#   mc service start    — load the plist (re-enables auto-start)
#   mc service logs     — tail /tmp/mission-control-server.{log,err}
# ---------------------------------------------------------------------------

_SERVER_LABEL = "com.missioncontrol.server"
_SERVER_PLIST = Path.home() / "Library" / "LaunchAgents" / f"{_SERVER_LABEL}.plist"
_SERVER_LOG = Path("/tmp/mission-control-server.log")
_SERVER_ERR = Path("/tmp/mission-control-server.err")


def _service_query() -> dict[str, Any]:
    """Resolve current launchd state for the server label. Returns
    {loaded, pid, last_exit, plist_present}. Doesn't raise."""
    out: dict[str, Any] = {
        "plist_present": _SERVER_PLIST.exists(),
        "loaded": False,
        "pid": None,
        "last_exit": None,
    }
    try:
        r = subprocess.run(
            ["launchctl", "list", _SERVER_LABEL],
            capture_output=True, text=True, timeout=5,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return out
    if r.returncode != 0:
        return out
    out["loaded"] = True
    for line in r.stdout.splitlines():
        line = line.strip().rstrip(";")
        if line.startswith('"PID" = '):
            try:
                out["pid"] = int(line.split("=", 1)[1].strip())
            except ValueError:
                pass
        elif line.startswith('"LastExitStatus" = '):
            try:
                out["last_exit"] = int(line.split("=", 1)[1].strip())
            except ValueError:
                pass
    return out


def cmd_service(args: argparse.Namespace) -> int:
    action = getattr(args, "action", "status")
    port = int(os.environ.get("MC_PORT", "8765"))

    if action == "status":
        state = _service_query()
        if not state["plist_present"]:
            print(f"{red('✗')} plist not installed at {_SERVER_PLIST}")
            print(f"  run {green('./install.sh')} from the repo root to set it up")
            return 1
        if not state["loaded"]:
            print(f"{yellow('!')} plist present but unloaded")
            print(f"  {dim('mc service start')} to load it")
            return 1
        pid = state["pid"]
        running = pid is not None and pid > 0
        # Verify the HTTP endpoint responds — covers the "loaded but crashing
        # in a tight loop" failure mode that PID alone can't see.
        try:
            r = subprocess.run(
                ["curl", "-sS", "-m", "2", "-o", "/dev/null", "-w", "%{http_code}",
                 f"http://127.0.0.1:{port}/api/health"],
                capture_output=True, text=True,
            )
            healthy = (r.stdout.strip() == "200")
        except Exception:
            healthy = False
        if running and healthy:
            print(f"{green('✓')} server running  pid={pid}  http://127.0.0.1:{port}/")
        elif running:
            print(f"{yellow('!')} server pid={pid} but /api/health didn't respond")
            print(f"  last exit status: {state['last_exit']}")
            print(f"  check {dim(str(_SERVER_ERR))}")
            return 1
        else:
            print(f"{red('✗')} server not running  last exit: {state['last_exit']}")
            print(f"  check {dim(str(_SERVER_ERR))}")
            return 1
        return 0

    if action == "start":
        if not _SERVER_PLIST.exists():
            print(f"{red('✗')} plist not installed at {_SERVER_PLIST}")
            return 1
        r = subprocess.run(["launchctl", "load", str(_SERVER_PLIST)], capture_output=True, text=True)
        if r.returncode == 0:
            print(f"{green('✓')} loaded")
        else:
            print(f"{red('✗')} {r.stderr.strip() or 'launchctl load failed'}")
            return 1
        return 0

    if action == "stop":
        if not _SERVER_PLIST.exists():
            print(f"{yellow('!')} plist not installed; nothing to stop")
            return 0
        r = subprocess.run(["launchctl", "unload", str(_SERVER_PLIST)], capture_output=True, text=True)
        if r.returncode == 0:
            print(f"{green('✓')} unloaded · server will not auto-start at next login")
            print(f"  {dim('mc service start')} to re-enable")
        else:
            print(f"{red('✗')} {r.stderr.strip() or 'launchctl unload failed'}")
            return 1
        return 0

    if action == "restart":
        # `kickstart -k` cycles the process without unloading the plist —
        # cleaner than unload+load which clears job state.
        r = subprocess.run(
            ["launchctl", "kickstart", "-k", f"gui/{os.getuid()}/{_SERVER_LABEL}"],
            capture_output=True, text=True,
        )
        if r.returncode != 0:
            # Fall back to unload+load on older macOS without kickstart support.
            subprocess.run(["launchctl", "unload", str(_SERVER_PLIST)], capture_output=True)
            subprocess.run(["launchctl", "load", str(_SERVER_PLIST)], capture_output=True)
        # Poll /api/health — the eager startup sync re-parses JSONLs on
        # first boot, which can take 30+ s on a populated DB. Without
        # this wait, the next `mc service status` call would race the
        # boot and return a misleading red.
        import time as _time  # noqa: PLC0415
        for _ in range(60):
            try:
                hr = subprocess.run(
                    ["curl", "-sS", "-m", "1", "-o", "/dev/null", "-w", "%{http_code}",
                     f"http://127.0.0.1:{port}/api/health"],
                    capture_output=True, text=True,
                )
                if hr.stdout.strip() == "200":
                    print(f"{green('✓')} restarted · server healthy")
                    return 0
            except Exception:
                pass
            _time.sleep(1)
        print(f"{yellow('!')} restarted but server didn't respond within 60s")
        print(f"  check {dim(str(_SERVER_ERR))}")
        return 1

    if action == "logs":
        n = int(getattr(args, "lines", 50) or 50)
        follow = bool(getattr(args, "follow", False))
        cmd = ["tail", "-n", str(n)]
        if follow:
            cmd.append("-f")
        cmd += [str(_SERVER_LOG), str(_SERVER_ERR)]
        os.execvp(cmd[0], cmd)
        return 0  # unreachable

    print(f"{red('✗')} unknown action: {action}")
    return 1


def cmd_rates(args: argparse.Namespace) -> int:
    if args.refresh:
        payload = _post(args.server, "/api/rates/refresh",
                        force=("true" if args.force else None))
    else:
        payload = _get(args.server, "/api/rates")

    def render(p: dict) -> None:
        if args.refresh:
            ok = p.get("ok")
            mark = green("✓") if ok else red("✗")
            err = p.get("error")
            print(f"{mark} rates refresh{' (forced)' if args.force else ''}"
                  + (f"  {red(err)}" if err else "")
                  + f"  {dim(json.dumps(p.get('last_refresh') or {}, default=str))}")
            return
        last = p.get("last_refresh") or {}
        print(f"  source     {p.get('source')}")
        age = p.get("cache_age_seconds")
        print(f"  cache age  {_humanize_duration(age) if age is not None else '—'}")
        print(f"  upstream   {p.get('upstream') or '—'}")
        print(f"  last       {_humanize_age(last.get('at'))}"
              + (f"  {dim('took ' + str(last.get('duration_ms')) + 'ms')}"
                 if last.get('duration_ms') is not None else ""))

    _emit(args, payload, render)
    return 0


def cmd_rates_set(args: argparse.Namespace) -> int:
    """Manual rate override — POSTs to /api/rates/manual. Subsequent cache
    fetches won't overwrite it. Use when LiteLLM's transcription disagrees
    with the vendor's pricing page and you trust the vendor."""
    body: dict[str, Any] = {"provider": args.provider, "model": args.model}
    if args.input is not None:        body["input_per_m"] = args.input
    if args.output is not None:       body["output_per_m"] = args.output
    if args.cache_read is not None:   body["cache_read_per_m"] = args.cache_read
    if args.cache_write is not None:  body["cache_write_per_m"] = args.cache_write
    if args.context_window is not None: body["context_window"] = args.context_window
    if args.effective_from:           body["effective_from"] = args.effective_from
    payload = _post(args.server, "/api/rates/manual", body=body)

    def render(p: dict) -> None:
        row = p.get("row") or {}
        print(f"{green('✓')} manual rate set: "
              f"{row.get('provider')}/{row.get('model')}  effective_from={row.get('effective_from')}")
        rates_line = (
            f"in=${row.get('input_per_m')}/M  "
            f"out=${row.get('output_per_m')}/M  "
            f"cache_r=${row.get('cache_read_per_m')}/M  "
            f"cache_w=${row.get('cache_write_per_m')}/M"
        )
        print(f"  {dim(rates_line)}")
        print(dim("  cache fetches will skip this (provider, model) until `mc rates unset`"))

    _emit(args, payload, render)
    return 0


def cmd_rates_unset(args: argparse.Namespace) -> int:
    """Remove every manual override row for (provider, model). Cache
    fetches resume control."""
    payload = _delete(args.server, "/api/rates/manual",
                      provider=args.provider, model=args.model)

    def render(p: dict) -> None:
        n = p.get("deleted") or 0
        if n == 0:
            print(dim(f"  no manual rows for {args.provider}/{args.model}"))
        else:
            print(f"{green('✓')} removed {n} manual row{'s' if n != 1 else ''}: "
                  f"{args.provider}/{args.model}")
            print(dim("  next cache fetch may write a new row"))

    _emit(args, payload, render)
    return 0

# ── argparse ────────────────────────────────────────────────────────────


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="mc",
        description="Mission Control CLI — observe and control the local dashboard.",
    )
    p.add_argument("--server", default=DEFAULT_SERVER,
                   help=f"Server URL (default {DEFAULT_SERVER}; env MC_SERVER)")
    p.add_argument("-r", "--runtime", default=DEFAULT_RUNTIME, dest="runtime",
                   help=f"Runtime id (default {DEFAULT_RUNTIME}; env MC_RUNTIME)")
    p.add_argument("--json", action="store_true", help="Emit JSON instead of tables")
    p.add_argument("--no-color", action="store_true", help="Disable ANSI colour")

    subs = p.add_subparsers(dest="cmd", required=True, metavar="<command>")

    s = subs.add_parser("serve", help="Start the FastAPI server (auto-builds UI if missing)")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=int(os.environ.get("MC_PORT", "8765")))
    s.add_argument("--reload", action="store_true", help="Restart on Python file changes")
    s.add_argument("--no-build", action="store_true", help="Skip the auto-build of ui/dist")
    s.add_argument("--log-level", default="info",
                   choices=["debug", "info", "warning", "error"])
    s.set_defaults(func=cmd_serve)

    # `mc service` — manage the launchd-loaded server (com.missioncontrol.server)
    svc = subs.add_parser("service",
                          help="Manage the launchd-loaded server (status / start / stop / restart / logs)")
    svc_subs = svc.add_subparsers(dest="action", required=True, metavar="<action>")
    svc_subs.add_parser("status",  help="Is the server loaded + responding?")
    svc_subs.add_parser("start",   help="Load the plist (re-enables auto-start)")
    svc_subs.add_parser("stop",    help="Unload the plist (no auto-start at next login)")
    svc_subs.add_parser("restart", help="Cycle the running server (kickstart -k)")
    svc_logs = svc_subs.add_parser("logs", help="Tail /tmp/mission-control-server.{log,err}")
    svc_logs.add_argument("-n", "--lines", type=int, default=50,
                          help="How many lines to print (default 50)")
    svc_logs.add_argument("-f", "--follow", action="store_true",
                          help="Stream new log lines as they arrive")
    svc.set_defaults(func=cmd_service)

    s = subs.add_parser("status", help="Server + DB + sync + runtimes overview")
    s.set_defaults(func=cmd_status)

    s = subs.add_parser("doctor", help="Diagnostic checks (exit 1 on red)")
    s.set_defaults(func=cmd_doctor)

    s = subs.add_parser("runtimes", help="List registered runtimes")
    s.set_defaults(func=cmd_runtimes)

    s = subs.add_parser("sync", help="Trigger an ingest pass")
    s.add_argument("--force", action="store_true",
                   help="Full re-parse (clears the incremental cursor)")
    s.add_argument("--scope-runtime", action="store_true",
                   help="Restrict to the active runtime (default: all runtimes)")
    s.set_defaults(func=cmd_sync)

    s = subs.add_parser("summary", help="KPIs for the active runtime")
    s.add_argument("--range", choices=["today", "7d", "30d", "all"], default="today")
    s.set_defaults(func=cmd_summary)

    s = subs.add_parser("sessions", help="Recent sessions")
    s.add_argument("--limit", type=int, default=20)
    s.add_argument("--range", choices=["today", "7d", "30d", "all"], default="30d")
    s.add_argument("--project", help="Filter by project slug")
    s.add_argument("--model", help="Filter by model id")
    s.set_defaults(func=cmd_sessions)

    s = subs.add_parser("session", help="Session detail (singular)")
    s.add_argument("session_id")
    s.set_defaults(func=cmd_sessions_show)

    s = subs.add_parser("replay", help="Replay events for a session")
    s.add_argument("session_id")
    s.add_argument("--tail", type=int, default=15, help="Show last N events")
    s.set_defaults(func=cmd_replay)

    s = subs.add_parser("decisions", help="Pending HITL decisions (list)")
    s.set_defaults(func=cmd_decisions_list)

    s = subs.add_parser("decision", help="Decision detail (singular)")
    s.add_argument("decision_id", type=int)
    s.set_defaults(func=cmd_decisions_show)

    s = subs.add_parser("cache", help="Cache hit-rate insights for the active runtime")
    s.add_argument("--range", choices=["today", "7d", "30d", "all"], default="7d")
    s.set_defaults(func=cmd_cache)

    s = subs.add_parser("context", help="Context-window leak summary")
    s.add_argument("--range", choices=["today", "7d", "30d", "all"], default="today")
    s.set_defaults(func=cmd_context)

    s = subs.add_parser("activity", help="Daily activity heatmap")
    s.add_argument("--range", choices=["7d", "30d"], default="30d",
                   help="Window size — controls heatmap days returned")
    s.add_argument("--limit", type=int, default=14, help="How many recent days to print")
    s.set_defaults(func=cmd_activity)

    s = subs.add_parser("tools", help="Tool usage by call count")
    s.add_argument("--range", choices=["today", "7d", "30d", "all"], default="today")
    s.add_argument("--limit", type=int, default=10)
    s.set_defaults(func=cmd_tools)

    s = subs.add_parser("tokens", help="Daily token rollup")
    s.add_argument("--range", choices=["today", "7d", "30d"], default="7d")
    s.add_argument("--limit", type=int, default=14, help="How many recent days to print")
    s.set_defaults(func=cmd_tokens)

    s = subs.add_parser("actions", help="Substrate-write action log")
    s.add_argument("--limit", type=int, default=20)
    s.add_argument("--kind", choices=["skill", "hook", "agent", "command", "memory", "claude_md"],
                   help="Filter by action kind")
    s.set_defaults(func=cmd_actions_log)

    s = subs.add_parser("rates", help="Rate-card status / refresh / manual override")
    s.add_argument("--refresh", action="store_true", help="Trigger a refresh")
    s.add_argument("--force", action="store_true", help="With --refresh: bypass freshness check")
    s.set_defaults(func=cmd_rates)
    # Subcommands for manual overrides — kept on the same `rates` parser
    # so users discover them via `mc rates --help`. Optional subcommands
    # don't break bare `mc rates` invocation.
    rates_sub = s.add_subparsers(dest="rates_cmd", metavar="<subcommand>")

    sset = rates_sub.add_parser(
        "set", help="Manual rate override (sticks until `mc rates unset`)"
    )
    sset.add_argument("--provider", required=True, choices=["anthropic", "openai"])
    sset.add_argument("--model", required=True)
    sset.add_argument("--input",       type=float, dest="input",       help="$ per M input tokens")
    sset.add_argument("--output",      type=float, dest="output",      help="$ per M output tokens")
    sset.add_argument("--cache-read",  type=float, dest="cache_read",  help="$ per M cache_read tokens")
    sset.add_argument("--cache-write", type=float, dest="cache_write", help="$ per M cache_write tokens")
    sset.add_argument("--context-window", type=int, dest="context_window")
    sset.add_argument("--effective-from", dest="effective_from",
                      help="YYYY-MM-DD (default: today UTC)")
    sset.set_defaults(func=cmd_rates_set)

    sunset = rates_sub.add_parser(
        "unset", help="Remove manual override (cache fetches resume control)"
    )
    sunset.add_argument("--provider", required=True, choices=["anthropic", "openai"])
    sunset.add_argument("--model", required=True)
    sunset.set_defaults(func=cmd_rates_unset)

    tasks = subs.add_parser("tasks", help="Manage the dispatcher's task queue")
    tasks_sub = tasks.add_subparsers(dest="task_cmd", required=True, metavar="<subcommand>")

    t = tasks_sub.add_parser("list", help="Recent tasks")
    t.add_argument("--limit", type=int, default=50)
    t.add_argument("--status", choices=["pending", "running", "done", "completed", "failed", "cancelled"])
    t.set_defaults(func=cmd_tasks_list)

    t = tasks_sub.add_parser("show", help="Task detail")
    t.add_argument("task_id", type=int)
    t.set_defaults(func=cmd_tasks_show)

    t = tasks_sub.add_parser("new", help="Enqueue a task")
    t.add_argument("--prompt", required=True, help="Prompt text")
    t.add_argument("--mode", choices=["stream", "classic"], default="stream",
                   help="stream (interactive, default) or classic (one-shot)")
    t.add_argument("--cwd", help="Working directory override")
    t.add_argument("--model", help="Model id override")
    t.set_defaults(func=cmd_tasks_new)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.no_color:
        _set_color(False)
    try:
        return int(args.func(args) or 0)
    except APIError as e:
        sys.stderr.write(red(f"error: {e}\n"))
        if e.status == 0:
            sys.stderr.write(dim(f"hint: start the server with `python3 scripts/server.py`\n"))
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
