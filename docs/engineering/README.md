# Engineering

For contributors. Read both before opening a PR.

| Doc                                  | What's in it                                                                                                  |
| :----------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Coding rules](coding-rules.md)      | The numbered house style — number formatting, card alignment, no-ORM, mandatory `runtime`, etc.               |
| [Testing](testing.md)                | The Playwright parity harness — three specs, what they assert, how to extend                                  |

## Pre-PR checklist

1. `cd ui && npx tsc --noEmit` — TypeScript clean.
2. `cd ui && npm run build` — Vite build clean.
3. `cd ui && npx playwright test` — all three parity specs pass against every registered runtime.
4. The grep gate (in [coding-rules.md](coding-rules.md)) returns no new vendor-name leaks.
5. If you added a screen → registered in `routes.ts`, tested in the parity harness, capability-gated where appropriate.
6. If you added an endpoint → mandatory `runtime: str = Query(...)` parameter, joins `sessions` for filtering, listed in `RUNTIME_AGNOSTIC_PREFIXES` only if truly agnostic.
7. If you added a chart primitive → handles empty / sparse / null cases.
