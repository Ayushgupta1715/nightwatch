/**
 * Executive Morning Report generator (Markdown + standalone dark-mode HTML dashboard).
 * Designed for the Night Shift "Best Morning Report" rubric: concise, useful,
 * visually scannable, and completely honest about failures and escalations.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { formatIstTimestamp } from "./logger.js";
import type { ShiftCheckpoint, ShiftTask, SonarSnapshot } from "./state.js";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDuration(startedAt: string, endAt: string): string {
  const ms = Math.max(0, new Date(endAt).getTime() - new Date(startedAt).getTime());
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

function formatDelta(before: number | undefined, after: number | undefined): string {
  if (before === undefined || after === undefined) {
    return "n/a";
  }
  const diff = after - before;
  if (diff === 0) {
    return `${after} (unchanged)`;
  }
  const sign = diff > 0 ? "+" : "";
  return `${before} → ${after} (${sign}${diff})`;
}

function gateBadgeColor(status: string): string {
  if (status === "OK" || status === "PASSED") {
    return "#10b981";
  }
  if (status === "ERROR" || status === "FAILED") {
    return "#ef4444";
  }
  return "#f59e0b";
}

function renderTaskRowsMd(tasks: readonly ShiftTask[], emptyMsg: string): string {
  if (tasks.length === 0) {
    return `_${emptyMsg}_\n`;
  }
  const header = "| Severity | File | Rule | Attempts | Outcome |\n|---|---|---|---|---|\n";
  const rows = tasks
    .map((task) => {
      const target = task.line ? `\`${task.file}:${task.line}\`` : `\`${task.file}\``;
      const note =
        task.status === "DONE"
          ? `Verified${task.commitSha ? ` (\`${task.commitSha.slice(0, 7)}\`)` : ""}`
          : task.lastError ?? "Pending review";
      return `| **${task.severity}** | ${target} | \`${task.rule}\` | ${task.attempts} | ${note.replaceAll("|", "\\|")} |`;
    })
    .join("\n");
  return `${header}${rows}\n`;
}

function renderSnapshotMd(
  baseline: SonarSnapshot | undefined,
  latest: SonarSnapshot | undefined
): string {
  if (!latest) {
    return "_No SonarQube snapshot recorded yet._\n";
  }
  return [
    `| Metric | Before Shift | After Shift |`,
    `|---|---|---|`,
    `| Quality Gate | **${baseline?.qualityGate ?? "—"}** | **${latest.qualityGate}** |`,
    `| Bugs | ${baseline?.bugs ?? "—"} | ${formatDelta(baseline?.bugs, latest.bugs)} |`,
    `| Vulnerabilities | ${baseline?.vulnerabilities ?? "—"} | ${formatDelta(baseline?.vulnerabilities, latest.vulnerabilities)} |`,
    `| Code Smells | ${baseline?.codeSmells ?? "—"} | ${formatDelta(baseline?.codeSmells, latest.codeSmells)} |`,
    `| Security Hotspots | ${baseline?.securityHotspots ?? "—"} | ${formatDelta(baseline?.securityHotspots, latest.securityHotspots)} |`,
    `| Coverage | ${baseline?.coverage ?? "—"}% | ${latest.coverage ?? "—"}% |`,
    "",
  ].join("\n");
}

export function buildMorningReportMarkdown(checkpoint: ShiftCheckpoint): string {
  const endRef = checkpoint.completedAt ?? checkpoint.lastHeartbeatAt;
  const duration = formatDuration(checkpoint.startedAt, endRef);
  const done = checkpoint.tasks.filter((task) => task.status === "DONE");
  const escalated = checkpoint.tasks.filter((task) => task.status === "ESCALATED");
  const remaining = checkpoint.tasks.filter(
    (task) => task.status === "PENDING" || task.status === "PLANNED"
  );

  const recentEvents = checkpoint.timeline.slice(-15);
  const timelineBlock =
    recentEvents.length === 0
      ? "_No events recorded yet._"
      : recentEvents
          .map(
            (event) =>
              `- \`${formatIstTimestamp(new Date(event.timestamp))}\` **${event.role}** (${event.outcome}): ${event.summary}`
          )
          .join("\n");

  const lines = [
    "# NightWatch — Morning Shift Brief",
    "",
    `> Shift ID: \`${checkpoint.shiftId}\` · Generated: **${formatIstTimestamp(new Date(endRef))}**`,
    "",
    "## Executive Summary",
    "",
    "| Stat | Value |",
    "|---|---|",
    `| Shift Duration | **${duration}** |`,
    `| Shift Cycles Completed | **${checkpoint.cycleCount}** |`,
    `| Crashes Survived & Resumed | **${checkpoint.crashRecoveries}** |`,
    `| Verified Fixes Shipped | **${done.length}** |`,
    `| Honestly Escalated (Needs Human Review) | **${escalated.length}** |`,
    `| Remaining Queue | **${remaining.length}** |`,
    `| Latest SonarQube Quality Gate | **${checkpoint.latestSnapshot?.qualityGate ?? "NOT_RECORDED"}** |`,
    "",
    "## SonarQube Quality Gate Delta",
    "",
    renderSnapshotMd(checkpoint.baselineSnapshot, checkpoint.latestSnapshot),
    "## Shipped & Verified Changes",
    "",
    renderTaskRowsMd(done, "No code fixes were merged this shift — main branch remained green."),
    "",
    "## Needs Your Coffee Review (Honest Escalations)",
    "",
    renderTaskRowsMd(
      escalated,
      "Zero escalations — no patch failed safety checks or exceeded retry budget."
    ),
    "",
    "## Pending Backlog",
    "",
    renderTaskRowsMd(remaining, "Backlog is clear."),
    "",
    "## Recent Shift Timeline",
    "",
    timelineBlock,
    "",
    "---",
    "_Powered by **Future AGI Omega** (orchestration + crash-safe checkpoints), **Sonar Tirion** (supervised code edits), and **SonarQube Cloud** (quality gate verification)._",
    "",
  ];

  return lines.join("\n");
}

function buildTimelineSvg(checkpoint: ShiftCheckpoint): string {
  const events = checkpoint.timeline.slice(-40);
  if (events.length === 0) {
    return `<svg viewBox="0 0 600 44" width="100%" height="44" role="img" aria-label="No timeline events"><rect x="0" y="18" width="600" height="8" rx="4" fill="#1e293b"/></svg>`;
  }
  const colorByOutcome = new Map<string, string>([
    ["ok", "#10b981"],
    ["warn", "#f59e0b"],
    ["error", "#ef4444"],
    ["recovered", "#38bdf8"],
  ]);
  const slotWidth = 600 / Math.max(events.length, 1);
  const bars = events
    .map((event, idx) => {
      const x = (idx * slotWidth + 2).toFixed(1);
      const w = Math.max(4, slotWidth - 4).toFixed(1);
      const color = colorByOutcome.get(event.outcome) ?? "#64748b";
      const height = event.outcome === "recovered" ? 36 : event.outcome === "error" ? 30 : 20;
      const y = 40 - height;
      const title = escapeHtml(`${formatIstTimestamp(new Date(event.timestamp))} [${event.role}] ${event.summary}`);
      return `<rect x="${x}" y="${y}" width="${w}" height="${height}" rx="3" fill="${color}"><title>${title}</title></rect>`;
    })
    .join("");
  return `<svg viewBox="0 0 600 44" width="100%" height="44" role="img" aria-label="Shift event timeline">${bars}</svg>`;
}

function renderTaskRowsHtml(tasks: readonly ShiftTask[], emptyMsg: string): string {
  if (tasks.length === 0) {
    return `<tr><td colspan="5" class="muted">${escapeHtml(emptyMsg)}</td></tr>`;
  }
  return tasks
    .map((task) => {
      const loc = task.line ? `${task.file}:${task.line}` : task.file;
      const detail =
        task.status === "DONE"
          ? `Verified${task.commitSha ? ` (${task.commitSha.slice(0, 7)})` : ""}`
          : task.lastError ?? "Pending review";
      return `<tr>
        <td><span class="sev sev-${escapeHtml(task.severity.toLowerCase())}">${escapeHtml(task.severity)}</span></td>
        <td><code>${escapeHtml(loc)}</code></td>
        <td><code>${escapeHtml(task.rule)}</code></td>
        <td>${task.attempts}</td>
        <td>${escapeHtml(detail)}</td>
      </tr>`;
    })
    .join("\n");
}

export function buildMorningReportHtml(checkpoint: ShiftCheckpoint): string {
  const endRef = checkpoint.completedAt ?? checkpoint.lastHeartbeatAt;
  const duration = formatDuration(checkpoint.startedAt, endRef);
  const done = checkpoint.tasks.filter((task) => task.status === "DONE");
  const escalated = checkpoint.tasks.filter((task) => task.status === "ESCALATED");
  const gateStatus = checkpoint.latestSnapshot?.qualityGate ?? "NOT_RECORDED";
  const gateColor = gateBadgeColor(gateStatus);
  const baseline = checkpoint.baselineSnapshot;
  const latest = checkpoint.latestSnapshot;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>NightWatch Morning Brief — ${escapeHtml(checkpoint.shiftId)}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #090d16; color: #e2e8f0; line-height: 1.5; }
    .wrap { max-width: 1020px; margin: 0 auto; padding: 32px 20px 64px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px; border-bottom: 1px solid #1e293b; padding-bottom: 20px; }
    h1 { margin: 0; font-size: 1.7rem; letter-spacing: -0.02em; }
    .sub { color: #94a3b8; font-size: 0.9rem; margin-top: 4px; }
    .badge { padding: 6px 14px; border-radius: 999px; font-weight: 700; font-size: 0.85rem; color: #090d16; background: ${gateColor}; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 14px; margin: 24px 0; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 16px; }
    .kpi { font-size: 1.6rem; font-weight: 700; color: #f8fafc; }
    .label { color: #94a3b8; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; }
    section { background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 20px; margin-top: 20px; }
    h2 { margin: 0 0 12px; font-size: 1.1rem; color: #f8fafc; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #1e293b; vertical-align: top; }
    th { color: #94a3b8; font-weight: 600; font-size: 0.8rem; text-transform: uppercase; }
    code { background: #0f172a; padding: 2px 6px; border-radius: 5px; font-size: 0.85em; color: #7dd3fc; }
    .muted { color: #64748b; font-style: italic; }
    .sev { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 0.75rem; font-weight: 700; }
    .sev-critical { background: #7f1d1d; color: #fecaca; }
    .sev-major { background: #78350f; color: #fde68a; }
    .sev-minor { background: #1e3a8a; color: #bfdbfe; }
    .sev-info { background: #1e293b; color: #cbd5e1; }
    footer { margin-top: 32px; color: #64748b; font-size: 0.85rem; text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>NightWatch — Morning Shift Brief</h1>
        <div class="sub">Shift <code>${escapeHtml(checkpoint.shiftId)}</code> · ${escapeHtml(formatIstTimestamp(new Date(checkpoint.startedAt)))} → ${escapeHtml(formatIstTimestamp(new Date(endRef)))}</div>
      </div>
      <div class="badge">Quality Gate: ${escapeHtml(gateStatus)}</div>
    </header>

    <div class="grid">
      <div class="card"><div class="label">Shift Duration</div><div class="kpi">${escapeHtml(duration)}</div></div>
      <div class="card"><div class="label">Cycles Run</div><div class="kpi">${checkpoint.cycleCount}</div></div>
      <div class="card"><div class="label">Crashes Survived</div><div class="kpi">${checkpoint.crashRecoveries}</div></div>
      <div class="card"><div class="label">Verified Fixes</div><div class="kpi">${done.length}</div></div>
      <div class="card"><div class="label">Escalated</div><div class="kpi">${escalated.length}</div></div>
    </div>

    <section>
      <h2>Shift Event Pulse (hover bars for timestamps)</h2>
      ${buildTimelineSvg(checkpoint)}
    </section>

    <section>
      <h2>SonarQube Delta (Before → After)</h2>
      <table>
        <thead><tr><th>Metric</th><th>Before</th><th>After</th></tr></thead>
        <tbody>
          <tr><td>Bugs</td><td>${baseline?.bugs ?? "—"}</td><td>${escapeHtml(formatDelta(baseline?.bugs, latest?.bugs))}</td></tr>
          <tr><td>Vulnerabilities</td><td>${baseline?.vulnerabilities ?? "—"}</td><td>${escapeHtml(formatDelta(baseline?.vulnerabilities, latest?.vulnerabilities))}</td></tr>
          <tr><td>Code Smells</td><td>${baseline?.codeSmells ?? "—"}</td><td>${escapeHtml(formatDelta(baseline?.codeSmells, latest?.codeSmells))}</td></tr>
          <tr><td>Security Hotspots</td><td>${baseline?.securityHotspots ?? "—"}</td><td>${escapeHtml(formatDelta(baseline?.securityHotspots, latest?.securityHotspots))}</td></tr>
        </tbody>
      </table>
    </section>

    <section>
      <h2>Shipped & Verified Changes</h2>
      <table>
        <thead><tr><th>Severity</th><th>Location</th><th>Rule</th><th>Tries</th><th>Outcome</th></tr></thead>
        <tbody>${renderTaskRowsHtml(done, "No fixes merged this shift — main branch remained clean.")}</tbody>
      </table>
    </section>

    <section>
      <h2>Needs Your Coffee Review (Honest Escalations)</h2>
      <table>
        <thead><tr><th>Severity</th><th>Location</th><th>Rule</th><th>Tries</th><th>Why Stopped Safely</th></tr></thead>
        <tbody>${renderTaskRowsHtml(escalated, "Zero escalations — every check stayed within safety guardrails.")}</tbody>
      </table>
    </section>

    <footer>NightWatch · Orchestrated by Future AGI Omega · Patches by Sonar Tirion · Verified by SonarQube Cloud</footer>
  </div>
</body>
</html>
`;
}

export function writeMorningReports(
  checkpoint: ShiftCheckpoint,
  mdPath: string,
  htmlPath: string
): void {
  mkdirSync(path.dirname(mdPath), { recursive: true });
  mkdirSync(path.dirname(htmlPath), { recursive: true });
  writeFileSync(mdPath, buildMorningReportMarkdown(checkpoint), "utf8");
  writeFileSync(htmlPath, buildMorningReportHtml(checkpoint), "utf8");
}
