# Operations

Day-to-day commands and the security posture.

| Doc                              | What's in it                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Day-to-day](day-to-day.md)      | Backup, restart, logs, rate-cache reset, force-rescan, emergency stop, common debugging                       |
| [Security](security.md)          | 127.0.0.1 bind, no auth, substrate-write allowlist, path traversal defenses, PID-marker stop                  |

## When something's wrong

1. Check the **server log** — `/tmp/mission-control-server.log` (when started via the bundled launcher) or stdout.
2. Hit `/api/health` — verifies the API is up.
3. Hit `/api/runtimes` — verifies adapters are registered and detection is working.
4. Look at `~/.mission-control/mission-control.db` — `sqlite3 ... .schema` confirms migrations ran.

If the dashboard is empty: most likely no active runtime. → [Features → Runtime lifecycle](../features/runtime-lifecycle.md).
