/**
 * Supervised Tirion CLI worker using Omega Recipe 52 primitives:
 * `SubagentSupervisor`, `FileSubagentSessionStore`, `CommandSubagentRunner`,
 * and `createShellSubagentProfile` from `@future-agi/omega-core`.
 *
 * Keeps secrets (SONAR_TOKEN, webhooks, model keys) isolated from the worker process,
 * persists every session record on disk, enforces a hard wall-clock timeout, and
 * sweeps stale sessions automatically after a crash recovery restart.
 */

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  CommandSubagentRunner,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
  type SubagentSessionRecord,
} from "@future-agi/omega-core";
import type { NightWatchConfig } from "./config.js";
import type { ShiftTask } from "./state.js";

export interface TirionExecutionResult {
  readonly ok: boolean;
  readonly sessionId: string;
  readonly status: string;
  readonly outputPreview: string;
  readonly stderrPreview: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly tirionAvailable: boolean;
}

/** Builds a clean, secret-stripped environment for supervised Tirion invocations. */
function buildIsolatedWorkerEnv(config: NightWatchConfig): Record<string, string> {
  const safeEnv: Record<string, string> = {};
  const allowKeys = [
    "PATH",
    "Path",
    "PATHEXT",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "USERPROFILE",
    "HOME",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "COMSPEC",
    "TERM",
    "NO_COLOR",
  ];
  for (const key of allowKeys) {
    const value = process.env[key];
    if (value !== undefined) {
      safeEnv[key] = value;
    }
  }
  if (config.tirionOffline) {
    safeEnv.TIRION_OFFLINE = "1";
  }
  if (/127\.0\.0\.1:11434|localhost:11434/.test(config.modelBaseUrl)) {
    safeEnv.TIRION_BUILD_PROVIDER_PROFILE = "ollama";
    safeEnv.TIRION_BUILD_BASE_MODEL = config.modelName;
    safeEnv.OLLAMA_NUM_CTX = "32768";
    safeEnv.OLLAMA_KEEP_ALIVE = "30m";
  }
  return safeEnv;
}

export function isTirionBinaryAvailable(tirionBin: string): boolean {
  if (path.isAbsolute(tirionBin)) {
    return existsSync(tirionBin);
  }
  const probe = spawnSync(tirionBin, ["--version"], {
    encoding: "utf8",
    timeout: 8_000,
    windowsHide: true,
  });
  return probe.status === 0;
}

export function buildTirionPrompt(task: ShiftTask, plan?: string): string {
  const location = task.line ? `${task.file}:${task.line}` : task.file;
  const parts = [
    "You are the NightWatch Surgeon worker invoked by Omega.",
    `Fix ONE issue cleanly with the minimal safe edit in ${location}.`,
    `Rule: ${task.rule} | Severity: ${task.severity} | Source: ${task.source}.`,
    `Issue: ${task.message}`,
  ];
  if (plan) {
    parts.push(`Plan from Omega Planner: ${plan}`);
  }
  if (task.lastError) {
    parts.push(`Previous failure feedback (fix this root cause): ${task.lastError}`);
  }
  parts.push(
    "Requirements: keep public APIs unchanged, do not touch unrelated files, do not disable SonarQube rules, and summarize the edit concisely."
  );
  return parts.join("\n");
}

export class TirionWorkerSupervisor {
  private readonly config: NightWatchConfig;
  private readonly store: FileSubagentSessionStore;
  private readonly supervisor: SubagentSupervisor;

  constructor(config: NightWatchConfig) {
    this.config = config;
    mkdirSync(path.dirname(config.subagentStoreFile), { recursive: true });
    this.store = new FileSubagentSessionStore(config.subagentStoreFile);
    const runner = new CommandSubagentRunner({
      defaultTimeoutMs: config.tirionTimeoutMs,
      previewChars: 2_000,
    });
    this.supervisor = new SubagentSupervisor({
      runner,
      store: this.store,
      supervisorId: "nightwatch-tirion-supervisor",
      maxDepth: 2,
      maxConcurrent: 1,
    });
  }

  /** Marks any session left "running" before a crash as stale so recovery starts clean. */
  async sweepStale(): Promise<number> {
    const swept = await this.supervisor.sweepStaleSessions(
      "NightWatch restart swept orphaned Tirion session."
    );
    return swept.length;
  }

  /** Hands a single issue fix to `tirion --prompt` under Omega SubagentSupervisor. */
  async runFix(task: ShiftTask, plan?: string): Promise<TirionExecutionResult> {
    const startedAt = Date.now();
    const available = isTirionBinaryAvailable(this.config.tirionBin);
    if (!available) {
      return {
        ok: false,
        sessionId: `unavailable-${Date.now().toString(36)}`,
        status: "tirion_binary_missing",
        outputPreview: "",
        stderrPreview: `Tirion CLI not found at "${this.config.tirionBin}". Install via tirioncode.com/docs/ or set TIRION_BIN.`,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        tirionAvailable: false,
      };
    }

    const promptText = buildTirionPrompt(task, plan);
    const timeoutSec = Math.max(30, Math.round(this.config.tirionTimeoutMs / 1000));
    const profile = createShellSubagentProfile({
      id: "tirion-surgeon",
      name: "Tirion Coding Surgeon",
      command: this.config.tirionBin,
      args: [
        "-C",
        this.config.repoRoot,
        "--timeout",
        String(timeoutSec),
        "--prompt-permission-mode",
        "fail-on-ask",
        "--prompt",
        promptText,
      ],
      cwd: this.config.repoRoot,
      env: buildIsolatedWorkerEnv(this.config),
      timeoutMs: this.config.tirionTimeoutMs,
      memoryScope: { namespace: "nightwatch-tirion", tags: ["tirion", "surgeon"] },
      description: "Supervised Sonar Tirion CLI invoked by Omega for every code change.",
      metadata: {
        taskId: task.id,
        rule: task.rule,
        file: task.file,
      },
    });

    const sandbox = new LocalSandbox(this.config.repoRoot);
    const startedRecord: SubagentSessionRecord = await this.supervisor.start({
      profile,
      sandbox,
      task: promptText,
      timeoutMs: this.config.tirionTimeoutMs,
    });

    const finished = await this.supervisor.wait(startedRecord.id);
    const result = finished.result;
    const exitCode = result?.exitCode ?? null;
    const ok = finished.status === "succeeded" && (exitCode === 0 || exitCode === null);

    return {
      ok,
      sessionId: finished.id,
      status: finished.status,
      outputPreview: result?.stdout ?? "",
      stderrPreview: result?.stderr ?? "",
      exitCode,
      durationMs: Date.now() - startedAt,
      tirionAvailable: true,
    };
  }

  dispose(): void {
    this.supervisor.dispose();
  }
}
