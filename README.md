# NightWatch

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=Ayushgupta1715_nightwatch&metric=alert_status)](https://sonarcloud.io/project/overview?id=Ayushgupta1715_nightwatch)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **An autonomous overnight code-quality & debt-remediation crew built for the [WeMakeDevs Night Shift Hackathon](https://www.wemakedevs.org/hackathons/nightshift).**

- **GitHub:** https://github.com/Ayushgupta1715/nightwatch
- **SonarQube Cloud:** https://sonarcloud.io/project/overview?id=Ayushgupta1715_nightwatch
- **Run Log:** [`runs/night-shift.log`](runs/night-shift.log)
- **Morning Report:** [`runs/morning-report.md`](runs/morning-report.md) | [`runs/morning-report.html`](runs/morning-report.html)

NightWatch runs on **Future AGI Omega**, delegates **every code edit** to **Sonar Tirion** (`tirion --prompt`) through Omega's supervised CLI subagent runtime (Recipe 52), verifies every patch against **Vitest** and **SonarQube Cloud** before accepting it, survives hard process crashes without repeating finished work, and delivers an executive **Morning Shift Brief** (`runs/morning-report.md` + `runs/morning-report.html`).

---

## Architecture — 5-Role Autonomous Crew

```text
1. Scout (Omega)         -> Pulls open SonarQube Cloud issues + local static hygiene checks
       │  (atomic checkpoint saved to .nightwatch/checkpoint.json)
2. Planner (Omega)       -> Produces a minimal, safe fix brief using local Ollama / OpenAI-compatible LLM
       │  (atomic checkpoint saved)
3. Surgeon (Tirion CLI)  -> Invoked via Omega SubagentSupervisor (Recipe 52) with secret isolation
       │  (atomic checkpoint saved)
4. Gatekeeper (Omega)    -> Runs Vitest + SonarQube Cloud Quality Gate check
       ├── FAIL -> feeds exact root cause back to Tirion (up to 2 attempts) or reverts & ESCALATES
       └── PASS -> records verified commit SHA & marks DONE (never repeated after crash!)
       │
5. Shift Lead (Omega)    -> Generates runs/morning-report.md + interactive dark-mode HTML dashboard
```

### How It Integrates Tirion, Omega & SonarQube (Best Tier)
- **Future AGI Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`)**:
  - `agent()`, `tool()`, `runAgent()`, and `ChatCompletionsCompatibleProvider` (local Ollama or any OpenAI-compatible endpoint).
  - `SubagentSupervisor`, `FileSubagentSessionStore`, `CommandSubagentRunner`, and `createShellSubagentProfile` (**Recipe 52**) supervise every `tirion --prompt` execution with secret stripping, timeouts, and stale-session sweeping.
  - `writeJsonFileGuarded` and `readJsonFileSoft` power atomic, fsync-backed, corruption-quarantined crash recovery (**Recipe 39**).
  - `FileMemoryStore` persists shift lessons across cycles.
- **Sonar Tirion**:
  - Every code remediation is handed to `tirion --prompt` in headless automation mode with `TIRION_OFFLINE=1` when using local Ollama.
- **SonarQube Cloud**:
  - Scout reads live `/api/issues/search`, `/api/measures/component`, and `/api/qualitygates/project_status`.
  - Gatekeeper refuses to accept any change while the Quality Gate is failing and rolls back unverified edits automatically.

---

## Quickstart

### Prerequisites
- **Node.js 22.18+** (tested on Node v24.15.0)
- **Ollama** running locally (`http://127.0.0.1:11434`) — or any OpenAI-compatible API key
- **Tirion CLI** installed from [tirioncode.com/docs](https://www.tirioncode.com/docs/)

### Setup
```bash
npm install
cp .env.example .env
# Edit .env with your SonarQube Cloud project key / organization (and model name if different)
```

### Commands
```bash
npm run typecheck     # Strict TypeScript check
npm test              # Run Vitest unit & crash-recovery suite
npm run coverage      # Generate coverage/lcov.info for SonarQube Cloud
npm run shift:once    # Execute one complete 6-step cycle
npm run shift         # Start continuous unattended Night Shift (>= 6h)
npm run crash-test    # Run deterministic pull-the-plug recovery verification
npm run report        # Regenerate runs/morning-report.md & runs/morning-report.html
npm run status        # Inspect current durable checkpoint state
```

---

## Pull-the-Plug Crash Recovery

Every task moves through an explicit state machine persisted via Omega's `writeJsonFileGuarded` (write temp → `fsync` → atomic rename):

```text
PENDING -> PLANNED -> PATCHING -> VERIFYING -> DONE | ESCALATED
```

To verify recovery manually:
1. Run `npm run shift`.
2. Kill the process forcefully mid-cycle (`taskkill /F /PID <pid>` on Windows or `kill -9 <pid>` on macOS/Linux).
3. Restart `npm run shift`.
4. NightWatch automatically:
   - Quarantines any torn/corrupt store file (never destroys evidence),
   - Sweeps orphaned Tirion subagent sessions via `supervisor.sweepStaleSessions()`,
   - Resets only in-flight (`PATCHING` / `VERIFYING`) tasks back to `PLANNED`,
   - Skips **100% of `DONE` tasks** with zero repeated work,
   - Logs the exact crash recovery event to `runs/night-shift.log`.

---

## AI Tools Disclosure
Per Night Shift rules, AI tools used to build this repository:
- **Sonar Tirion** — coding agent invoked directly by Omega workers (`tirion --prompt`) and used for local code remediation.
- **Google Antigravity** — development assistant used for initial project scaffolding, architecture planning, and documentation review.

---

## License
MIT License — see [LICENSE](LICENSE).
