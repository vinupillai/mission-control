# Contributing to Mission Control

Thank you for the interest. Mission Control is a curated, single-maintainer project today; contributions are welcome, and the bar is "earns its presence" — see the [Coding DNA](README.md#coding-dna) section in the README for what that means in practice.

This document covers: how to discuss a change, how to develop locally, how to sign commits, and the quality bar for merges.

## Before opening a PR

For anything beyond a typo or a one-line clarification, **please open an issue first** to discuss the change. The goal is to align on the approach before you invest time. Trivial PRs (typos, broken links, doc clarifications) are usually merged readily without prior discussion; non-trivial PRs without an accompanying issue may be asked to be redirected through one.

Useful issue types:

- **Bug report** — something does not work as documented. Use the bug template.
- **Feature request** — a capability you'd like; please describe the underlying problem before proposing the solution. Use the feature template.
- **Design question** — a question about the architecture, the multi-runtime seam, an eval methodology, or a design decision. Open as a regular issue; we will engage in the thread.

Mission Control welcomes thoughtful suggestions from outside the codebase too — observations about adjacent research, related tools, or product gaps. Issues do not have to come with a PR.

## Developer setup

Works the same on macOS, Linux, and Windows. Prerequisites: Python ≥ 3.10, Node ≥ 22.

```bash
git clone https://github.com/<owner>/mission-control.git
cd mission-control
python3 install.py        # macOS / Linux  (use `python install.py` on Windows)
mc serve                  # starts the dashboard at http://127.0.0.1:8765/
```

`install.py` installs Python dependencies, builds the UI, drops an `mc` launcher onto your PATH, and warms the rate-card cache. `mc serve` runs the FastAPI server in the foreground. Press Ctrl+C to stop.

For persistent auto-start at login, see [`docs/operations/auto-start.md`](docs/operations/auto-start.md) — it's opt-in per OS (launchd / systemd / Task Scheduler) and not part of the default contribution loop.

For UI development with hot module replacement, run a second terminal:

```bash
cd ui && npm run dev
```

Then open `http://127.0.0.1:5173/`. Vite proxies `/api/*` to the FastAPI server.

Detailed setup, prerequisites, and macOS-specific notes: [`docs/getting-started/setup.md`](docs/getting-started/setup.md).

## Local checks before submitting

Run these locally before pushing a PR; CI runs the same checks:

```bash
cd ui && npx tsc --noEmit              # type-check
cd ui && npm run build                  # production build
cd ui && npx playwright test            # multi-runtime parity harness
```

Backend tests live alongside the modules they cover. Run:

```bash
python3 -m pytest scripts/ -v
```

`mc doctor` exits non-zero on a degraded environment and is a useful smoke check.

## Commit sign-off (DCO)

Mission Control uses the [Developer Certificate of Origin](https://developercertificate.org/) to attest that you have the right to submit your contribution. Sign every commit with `-s`:

```bash
git commit -s -m "your commit message"
```

This appends a `Signed-off-by: Your Name <your.email@example.com>` line. The DCO is a contributor's statement of provenance; there is no CLA, no separate form, no bot signing required.

If you forget the sign-off on a commit, amend it:

```bash
git commit --amend -s --no-edit
```

## Quality bar (the artisan-quality contract)

Mission Control's coding rules are documented at [`docs/engineering/coding-rules.md`](docs/engineering/coding-rules.md). The bar includes (non-exhaustive):

- Strict TypeScript; no `any`, no `// @ts-ignore` without a one-line reason. Python type hints on every function signature.
- Raw SQL only (no ORM). Bucket aggregation in SQL, not Python loops.
- One canonical [`StatBox`](ui/src/components/widgets/StatBox.tsx) component for "kicker · big number · sub" pills.
- Number formatting always goes through [`lib/format.ts`](ui/src/lib/format.ts) (never inline `toFixed`).
- Subgrid for peer cards (`md:[grid-template-rows:subgrid]`).
- Dark + light themes must both render without conditionals.
- No dead code, no commented-out blocks, no half-finished branches.
- UI/UX feedback is rule-level — when a defect is flagged on one surface, scan all surfaces for the same pattern.

PRs that ship clean type-checks, clean tests, clean builds, and respect the coding DNA above will move quickly. PRs that violate the rules will be asked to revise or will be respectfully declined with rationale.

## Documentation contributions

Docs PRs are very welcome. The tracked public docs live under `docs/getting-started/`, `docs/features/`, `docs/architecture/`, `docs/operations/`, `docs/reference/`, and `docs/engineering/`. Other directories under `docs/` are local-only planning material and not part of the public surface — please do not modify them in PRs.

When adding screenshots, place them under `docs/_screenshots/<topic>/<id>.png` and include an italic caption above the image plus expanded alt text inside the markdown `![alt](path)`. See the existing pattern in [`docs/features/today-hub.md`](docs/features/today-hub.md).

## Code of Conduct

By participating, you agree to abide by the [Contributor Covenant](CODE_OF_CONDUCT.md). Report unacceptable behavior to the maintainer via the contact listed there.

## License

By submitting a contribution, you license it to the project under the [Apache License 2.0](LICENSE). The Apache 2.0 license already governs all contributions per its §5 ("Submission of Contributions"); no separate CLA is required.

## Questions

Open a GitHub issue with `[question]` in the title, or start a discussion if discussions are enabled. The maintainer is single-handed; response time is typically days, not minutes — please be patient.
