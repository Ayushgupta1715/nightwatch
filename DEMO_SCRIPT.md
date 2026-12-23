# NightWatch — 3-Minute Demo Video Script

> Target length: **2:45 – 2:55** (Night Shift limit: **≤ 3 minutes**, hosted on YouTube or Loom, public/unlisted).

## Shot List

| Time | What's on Screen | What to Say |
|---|---|---|
| **0:00 – 0:20** | `README.md` + NightWatch architecture diagram | "Hi, this is NightWatch — an autonomous overnight code-quality crew built on Future AGI Omega, Sonar Tirion, and SonarQube Cloud for the Night Shift hackathon." |
| **0:20 – 0:55** | Terminal showing `tirion --version`, `tirion secrets scan`, and `src/tirion-worker.ts` | "Every single code change is delegated from Omega's `SubagentSupervisor` (Recipe 52) to Sonar Tirion via `tirion --prompt` with `--writes-in` folder confinement and stripped secrets. Local Ollama runs everything offline with zero API keys." |
| **0:55 – 1:35** | **SonarQube Cloud dashboard** (`main` Quality Gate = PASSED) + `src/omega-crew.ts` | "Scout reads real open SonarQube issues and local static hygiene checks. Planner briefs the fix via Omega. Tirion edits only the flagged folder. Gatekeeper runs Vitest and checks the SonarQube Quality Gate — rolling back automatically if anything fails." |
| **1:35 – 2:10** | **LIVE Pull-the-Plug Test** — start `npm run shift`, kill the PID mid-cycle (`taskkill /F /PID ...`), restart `npm run shift` | "Here's the pull-the-plug test. I kill the process hard mid-flight and restart it. Omega's atomic `writeJsonFileGuarded` checkpoint skips every already-DONE task, sweeps orphaned Tirion sessions, and resumes cleanly from the exact next step." |
| **2:10 – 2:40** | `runs/night-shift.log` (6+ consecutive hours of timestamps) + **`runs/morning-report.html`** in browser | "After a real 6+ hour unattended run, you wake up to this Morning Brief — event pulse chart, before-and-after SonarQube metrics, verified fixes, and an honest 'Needs Your Coffee Review' list of anything escalated safely." |
| **2:40 – 2:55** | Closing frame: GitHub repo URL + SonarQube Cloud URL + Morning Report URL | "Zero unverified code on `main`. Built with Omega, Tirion, and SonarQube Cloud. Thanks for watching!" |
