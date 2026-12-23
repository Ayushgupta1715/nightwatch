/**
 * Scout scanner: combines live SonarQube Cloud API queries with real local static
 * analysis and Vitest checks so the NightWatch queue stays grounded in real code.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { NightWatchConfig } from "./config.js";
import type { IssueSeverity, IssueSource, ShiftTask, SonarSnapshot } from "./state.js";

export type DiscoveredIssue = Omit<ShiftTask, "status" | "attempts" | "updatedAt">;

interface SonarMeasure {
  readonly metric: string;
  readonly value?: string;
}

interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity: string;
  readonly component: string;
  readonly line?: number;
  readonly message: string;
}

const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".git", ".nightwatch", "runs"]);

const STATIC_RULES: readonly {
  readonly rule: string;
  readonly severity: IssueSeverity;
  readonly pattern: RegExp;
  readonly message: string;
}[] = [
  {
    rule: "local:no-debugger",
    severity: "CRITICAL",
    pattern: /\bdebugger\b/,
    message: "Remove stray debugger statement before merge.",
  },
  {
    rule: "local:no-empty-catch",
    severity: "MAJOR",
    pattern: /catch(?:\s{0,4}\([^)]{0,64}\))?\s{0,4}\{\s{0,4}\}/,
    message: "Empty catch block swallows errors silently; log or rethrow.",
  },
  {
    rule: "local:no-explicit-any",
    severity: "MINOR",
    pattern: /:\s*any\b/,
    message: "Replace explicit `any` annotation with a concrete TypeScript type.",
  },
  {
    rule: "local:todo-marker",
    severity: "INFO",
    pattern: /\/\/[ \t]{0,4}(?:TODO|FIXME)\b[:\- \t]{0,4}([^\r\n]{0,120})$/i,
    message: "Unresolved TODO/FIXME marker found in source code.",
  },
];

function mapSonarSeverity(raw: string): IssueSeverity {
  const upper = raw.toUpperCase();
  if (upper === "BLOCKER" || upper === "CRITICAL") {
    return "CRITICAL";
  }
  if (upper === "MAJOR") {
    return "MAJOR";
  }
  if (upper === "MINOR") {
    return "MINOR";
  }
  return "INFO";
}

function buildSonarHeaders(token: string): Record<string, string> {
  if (!token) {
    return { Accept: "application/json" };
  }
  const encoded = Buffer.from(`${token}:`).toString("base64");
  return {
    Accept: "application/json",
    Authorization: `Basic ${encoded}`,
  };
}

function stripComponentPrefix(component: string, projectKey: string): string {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

export async function fetchSonarSnapshot(config: NightWatchConfig): Promise<SonarSnapshot> {
  if (!config.sonarProjectKey) {
    return {
      capturedAt: new Date().toISOString(),
      qualityGate: "NOT_CONFIGURED",
      bugs: 0,
      vulnerabilities: 0,
      codeSmells: 0,
      securityHotspots: 0,
      coverage: null,
      source: "local-fallback",
    };
  }

  const headers = buildSonarHeaders(config.sonarToken);
  const keyParam = encodeURIComponent(config.sonarProjectKey);

  try {
    const gateUrl = `${config.sonarHostUrl}/api/qualitygates/project_status?projectKey=${keyParam}`;
    const measuresUrl = `${config.sonarHostUrl}/api/measures/component?component=${keyParam}&metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage`;

    const [gateRes, measuresRes] = await Promise.all([
      fetch(gateUrl, { headers, signal: AbortSignal.timeout(15_000) }),
      fetch(measuresUrl, { headers, signal: AbortSignal.timeout(15_000) }),
    ]);

    if (!gateRes.ok || !measuresRes.ok) {
      return {
        capturedAt: new Date().toISOString(),
        qualityGate: `HTTP_${gateRes.status}_${measuresRes.status}`,
        bugs: 0,
        vulnerabilities: 0,
        codeSmells: 0,
        securityHotspots: 0,
        coverage: null,
        source: "local-fallback",
      };
    }

    const gateJson = (await gateRes.json()) as { projectStatus?: { status?: string } };
    const measuresJson = (await measuresRes.json()) as {
      component?: { measures?: readonly SonarMeasure[] };
    };

    const metricMap = new Map<string, number>();
    for (const measure of measuresJson.component?.measures ?? []) {
      const num = Number(measure.value);
      if (Number.isFinite(num)) {
        metricMap.set(measure.metric, num);
      }
    }

    return {
      capturedAt: new Date().toISOString(),
      qualityGate: gateJson.projectStatus?.status ?? "UNKNOWN",
      bugs: metricMap.get("bugs") ?? 0,
      vulnerabilities: metricMap.get("vulnerabilities") ?? 0,
      codeSmells: metricMap.get("code_smells") ?? 0,
      securityHotspots: metricMap.get("security_hotspots") ?? 0,
      coverage: metricMap.get("coverage") ?? null,
      source: "sonarqube-api",
    };
  } catch {
    return {
      capturedAt: new Date().toISOString(),
      qualityGate: "UNREACHABLE",
      bugs: 0,
      vulnerabilities: 0,
      codeSmells: 0,
      securityHotspots: 0,
      coverage: null,
      source: "local-fallback",
    };
  }
}

export async function fetchSonarIssues(config: NightWatchConfig): Promise<DiscoveredIssue[]> {
  if (!config.sonarProjectKey) {
    return [];
  }

  const headers = buildSonarHeaders(config.sonarToken);
  const keyParam = encodeURIComponent(config.sonarProjectKey);
  const url = `${config.sonarHostUrl}/api/issues/search?componentKeys=${keyParam}&resolved=false&ps=25`;

  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      return [];
    }
    const payload = (await response.json()) as { issues?: readonly SonarIssue[] };
    return (payload.issues ?? []).map((issue) => ({
      id: `sonar:${issue.key}`,
      source: "sonarqube" as IssueSource,
      rule: issue.rule,
      severity: mapSonarSeverity(issue.severity),
      file: stripComponentPrefix(issue.component, config.sonarProjectKey),
      line: issue.line,
      message: issue.message,
    }));
  } catch {
    return [];
  }
}

function collectSourceFiles(dir: string, root: string, results: string[]): void {
  if (!existsSync(dir)) {
    return;
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, root, results);
      continue;
    }
    if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      results.push(path.relative(root, fullPath).replaceAll("\\", "/"));
    }
  }
}

/** Deterministic static hygiene audit for local code when SonarQube has no open items yet. */
export function runLocalStaticAudit(repoRoot: string): DiscoveredIssue[] {
  const files: string[] = [];
  collectSourceFiles(path.join(repoRoot, "src"), repoRoot, files);
  collectSourceFiles(path.join(repoRoot, "target-app", "src"), repoRoot, files);

  const findings: DiscoveredIssue[] = [];
  for (const relPath of files) {
    // Avoid flagging regex definitions inside scanner.ts itself
    if (relPath === "src/scanner.ts") {
      continue;
    }
    const absolutePath = path.join(repoRoot, relPath);
    const lines = readFileSync(absolutePath, "utf8").split(/\r?\n/);

    for (let index = 0; index < lines.length; index += 1) {
      const lineText = lines[index] ?? "";
      for (const rule of STATIC_RULES) {
        const match = rule.pattern.exec(lineText);
        if (!match) {
          continue;
        }
        const detail = match[1]?.trim();
        findings.push({
          id: `${rule.rule}:${relPath}:${index + 1}`,
          source: "static-audit",
          rule: rule.rule,
          severity: rule.severity,
          file: relPath,
          line: index + 1,
          message: detail ? `${rule.message} (${detail})` : rule.message,
        });
      }
    }
  }

  return findings;
}
