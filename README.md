# Mission Control

Local-only dashboard for observing Claude Code sessions on this machine.

## Run from a checked-in build

Requires Node ≥ 22.5.

```bash
node dist/server/main.js
```

Then open http://127.0.0.1:8765/.

## Constraints

This repo pins two dev tools more conservatively than the upstream defaults:

- **Vite 4.5.x, @vitejs/plugin-react 4.2.x.** Vite 5+ pulls in esbuild ≥ 0.21, whose darwin-x64 binary requires macOS 12. The current dev box is macOS 11 (Big Sur). Vite 4.5 ships esbuild 0.18, which runs on Big Sur. Revisit when the dev box moves to ≥ macOS 12.
- **No `tsx` dependency.** `tsx` 4.x bundles esbuild ≥ 0.21 and trips the same incompatibility. Replaced with Node 22's native `--experimental-strip-types` flag (works in Node ≥ 22.6) for `dev:server` and `test` scripts. This is also closer to the design spec's "backend pre-compiled" production posture.

Both decisions revisit at the next dependency refresh.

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
