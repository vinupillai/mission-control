# Operations

Day-to-day commands and the security posture.

| Doc                              | What's in it                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Day-to-day](day-to-day.md)      | Backup, restart, logs, rate-cache reset, force-rescan, emergency stop, common debugging                       |
| [CLI (`mc`)](cli.md)             | Stdlib Python CLI wrapper: `mc status`, `mc doctor`, `mc sync`, `mc summary`, `mc sessions`, `mc tasks`, `mc rates` |
| [Security](security.md)          | 127.0.0.1 bind, no auth, substrate-write allowlist, path traversal defenses, PID-marker stop                  |

## When something's wrong

1. Run **`mc doctor`** — six checks (server, DB, sync freshness, runtimes, rates) with non-zero exit on red. Fastest first stop.
2. Check the **server log** — `/tmp/mission-control-server.log` (when started via the bundled launcher) or stdout.
3. Hit `/api/health` — verifies the API is up.
4. Hit `/api/runtimes` — verifies adapters are registered and detection is working.
5. Look at `~/.mission-control/mission-control.db` — `sqlite3 ... .schema` confirms migrations ran.

If the dashboard is empty: most likely no active runtime. → [Features → Runtime lifecycle](../features/runtime-lifecycle.md).
