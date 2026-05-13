# Security Policy

## Reporting a Vulnerability

If you believe you have found a security vulnerability in Mission Control, please report it privately so the maintainer has time to investigate and remediate before public disclosure.

**Reporting channel:** open a [private security advisory](https://github.com/vinupillai/mission-control/security/advisories/new) on GitHub. The advisory is private to the maintainer and the reporter until coordinated disclosure. Please do not report security issues via public GitHub issues, Discussions, or any other public channel.

Please include:

- A description of the vulnerability and its potential impact
- Steps to reproduce
- Affected version (`mc version` output, or the commit hash)
- Any proof-of-concept or test case that demonstrates the issue
- Your name and contact (for credit, if you'd like)

**What to expect:**

- Acknowledgement of receipt within 5 business days.
- An initial assessment within 14 days.
- A fix and coordinated disclosure timeline communicated to you before any public mention.
- Credit in the release notes when the fix ships, unless you prefer to remain anonymous.

## Scope

Mission Control is a local-first observability dashboard intended to run on `127.0.0.1:8765` on a single developer's laptop. The threat model is narrow by design:

- The server binds explicitly to `127.0.0.1` (loopback only); it should never be reachable over a network unless the user has deliberately bypassed this.
- There is no authentication layer — local-only means a user with shell access on the same machine already has equivalent access.
- The data store is a single SQLite file under `~/.mission-control/`.
- The dashboard reads session logs the runtime CLI has already written to disk. It does not relay or transmit data to any third party.
- Closing-loop actions write to the runtime substrate (`~/.claude/skills/`, `~/.claude/hooks/`, etc.) only after explicit user approval via the confirmation sheet, and only to paths within the allow-list configured per runtime adapter.

**In-scope vulnerabilities** (please report):

- Path traversal in closing-loop action writes that escape the configured allow-list
- Injection vulnerabilities in any input that reaches SQL, shell, or filesystem operations
- Authentication or authorization bypasses if/when those layers are introduced
- Resource exhaustion that crashes the server given normal user input
- Information disclosure between runtimes that should be isolated
- OTLP ingest endpoint vulnerabilities (when wired)
- Vulnerabilities in the supply chain for bundled dependencies that affect MC

**Out-of-scope** (please do not report these as security issues; open a regular issue instead):

- The fact that there is no auth — this is intentional for the local-only design
- Loss of data if `~/.mission-control/mission-control.db` is deleted or corrupted (this is a backup-and-restore concern, not a security one)
- Behavior on a machine compromised by a different attacker — Mission Control trusts local users
- Generic dependency-version concerns without a demonstrated exploit path

## Supported Versions

Mission Control is single-track; only the latest release on `main` is supported. Backports to older tags are not provided.

## Acknowledgements

We will publicly thank reporters in the release notes for the fix, unless requested otherwise. Mission Control does not currently have a bug bounty program.
