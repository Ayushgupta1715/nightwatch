import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface NightWatchConfig {
  readonly repoRoot: string;
  readonly runsDir: string;
  readonly stateDir: string;
  readonly logFile: string;
  readonly stateFile: string;
  readonly subagentStoreFile: string;
  readonly memoryDir: string;
  readonly reportMdFile: string;
  readonly reportHtmlFile: string;
  readonly modelBaseUrl: string;
  readonly modelName: string;
  readonly modelApiKey: string;
  readonly sonarHostUrl: string;
  readonly sonarProjectKey: string;
  readonly sonarOrganization: string;
  readonly sonarToken: string;
  readonly tirionBin: string;
  readonly tirionOffline: boolean;
  readonly tirionTimeoutMs: number;
  readonly shiftCycleIntervalMin: number;
  readonly shiftTargetHours: number;
  readonly maxFixAttempts: number;
  readonly discordWebhookUrl: string;
  readonly slackWebhookUrl: string;
}

/** Minimal zero-dependency .env loader (does not override already-exported env vars). */
function loadDotEnv(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!existsSync(envPath)) {
    return;
  }
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function detectTirionBinary(): string {
  const configured = process.env.TIRION_BIN?.trim();
  if (configured) {
    return configured;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const candidate = path.join(localAppData, "Programs", "tirion", "tirion.exe");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return "tirion";
}

function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

export function loadConfig(repoRoot: string = process.cwd()): NightWatchConfig {
  loadDotEnv(repoRoot);
  const runsDir = path.join(repoRoot, "runs");
  const stateDir = path.join(repoRoot, ".nightwatch");

  return {
    repoRoot,
    runsDir,
    stateDir,
    logFile: path.join(runsDir, "night-shift.log"),
    stateFile: path.join(stateDir, "checkpoint.json"),
    subagentStoreFile: path.join(stateDir, "tirion-sessions.json"),
    memoryDir: path.join(stateDir, "omega-memory"),
    reportMdFile: path.join(runsDir, "morning-report.md"),
    reportHtmlFile: path.join(runsDir, "morning-report.html"),
    modelBaseUrl: stripTrailingSlashes(process.env.OMEGA_MODEL_BASE_URL ?? "http://127.0.0.1:11434/v1"),
    modelName: process.env.OMEGA_MODEL ?? "qwen2.5-coder:3b",
    modelApiKey: process.env.OMEGA_MODEL_API_KEY ?? "ollama",
    sonarHostUrl: stripTrailingSlashes(process.env.SONAR_HOST_URL ?? "https://sonarcloud.io"),
    sonarProjectKey: process.env.SONAR_PROJECT_KEY?.trim() ?? "",
    sonarOrganization: process.env.SONAR_ORGANIZATION?.trim() ?? "",
    sonarToken: process.env.SONAR_TOKEN?.trim() ?? "",
    tirionBin: detectTirionBinary(),
    tirionOffline: process.env.TIRION_OFFLINE !== "0",
    tirionTimeoutMs: Math.round(parsePositiveNumber(process.env.TIRION_TIMEOUT_MS, 180_000)),
    shiftCycleIntervalMin: parsePositiveNumber(process.env.SHIFT_CYCLE_INTERVAL_MIN, 30),
    shiftTargetHours: parsePositiveNumber(process.env.SHIFT_TARGET_HOURS, 6.25),
    maxFixAttempts: Math.max(1, Math.round(parsePositiveNumber(process.env.MAX_FIX_ATTEMPTS, 2))),
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL?.trim() ?? "",
    slackWebhookUrl: process.env.SLACK_WEBHOOK_URL?.trim() ?? "",
  };
}
