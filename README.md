# Mission Control

Local-only dashboard for observing Claude Code sessions on this machine.

## Run from a checked-in build

Requires Node ≥ 22.5.

```bash
node dist/server/main.js
```

Then open http://127.0.0.1:8765/.

## Develop

```bash
npm install
npm run dev:server   # backend on 8765
npm run dev:ui       # vite on 5173 (proxies /api to 8765)
```

## Build

```bash
npm run build
git add dist/
git commit -m "chore: rebuild dist"
```

## Test

```bash
npm test
```
