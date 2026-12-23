import { describe, expect, it } from "vitest";
import { buildMorningReportHtml, buildMorningReportMarkdown } from "../src/report.js";
import { createInitialCheckpoint } from "../src/state.js";

describe("Morning Report generator", () => {
  it("renders summary metrics, verified fixes, and honest escalations in MD and HTML", () => {
    const checkpoint = createInitialCheckpoint("shift-test-01");
    checkpoint.cycleCount = 12;
    checkpoint.crashRecoveries = 1;
    checkpoint.baselineSnapshot = {
      capturedAt: "2026-12-23T06:00:00Z",
      qualityGate: "ERROR",
      bugs: 2,
      vulnerabilities: 0,
      codeSmells: 5,
      securityHotspots: 1,
      coverage: 72,
      source: "sonarqube-api",
    };
    checkpoint.latestSnapshot = {
      capturedAt: "2026-12-23T12:15:00Z",
      qualityGate: "OK",
      bugs: 0,
      vulnerabilities: 0,
      codeSmells: 1,
      securityHotspots: 0,
      coverage: 88,
      source: "sonarqube-api",
    };
    checkpoint.tasks.push(
      {
        id: "sonar:fixed-1",
        source: "sonarqube",
        rule: "typescript:S1854",
        severity: "MAJOR",
        file: "target-app/src/invoice.ts",
        line: 22,
        message: "Remove unused assignment",
        status: "DONE",
        attempts: 1,
        commitSha: "abc1234567",
        updatedAt: "2026-12-23T08:00:00Z",
      },
      {
        id: "sonar:esc-1",
        source: "sonarqube",
        rule: "typescript:S3776",
        severity: "CRITICAL",
        file: "target-app/src/reconcile.ts",
        line: 40,
        message: "Cognitive complexity too high",
        status: "ESCALATED",
        attempts: 2,
        lastError: "Tests failed after 2 safe attempts; reverted cleanly.",
        updatedAt: "2026-12-23T10:00:00Z",
      }
    );
    checkpoint.timeline.push({
      timestamp: "2026-12-23T09:00:00Z",
      cycle: 4,
      role: "system",
      summary: "Recovered from SIGKILL at step 3/6",
      outcome: "recovered",
    });

    const md = buildMorningReportMarkdown(checkpoint);
    expect(md).toContain("NightWatch — Morning Shift Brief");
    expect(md).toContain("shift-test-01");
    expect(md).toContain("abc1234");
    expect(md).toContain("Needs Your Coffee Review");
    expect(md).toContain("Tests failed after 2 safe attempts");

    const html = buildMorningReportHtml(checkpoint);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Quality Gate: OK");
    expect(html).toContain("Shift Event Pulse");
    expect(html).toContain("typescript:S3776");
  });
});
