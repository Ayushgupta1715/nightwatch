/**
 * NightWatch 5-role multi-agent crew powered by Future AGI Omega:
 *   1. Scout Agent (Omega)      -> SonarQube Cloud API + static audit + queue curation
 *   2. Planner Agent (Omega)    -> Safe fix brief + blast-radius notes + rollback point
 *   3. Surgeon Worker (Tirion)  -> Omega Recipe 52 supervised `tirion --prompt` CLI
 *   4. Gatekeeper Agent (Omega) -> Vitest verification + SonarQube Quality Gate check
 *   5. Shift Lead Agent (Omega) -> Executive Morning Report synthesis & memory record
 *
 * Every step persists atomically to disk via `CheckpointStore` before advancing so a hard
 * crash (`SIGKILL` / `taskkill /F`) never repeats completed work.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ChatCompletionsCompatibleProvider, type ModelProvider } from "@future-agi/omega-core";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import type { NightWatchConfig } from "./config.js";
import type { ShiftLogger } from "./logger.js";
import { writeMorningReports } from "./report.js";
import { fetchSonarIssues, fetchSonarSnapshot, runLocalStaticAudit } from "./scanner.js";
import type { CheckpointStore, ShiftTask, SonarSnapshot } from "./state.js";
import { TirionWorkerSupervisor } from "./tirion-worker.js";

export interface CycleOutcome {
  readonly cycle: number;
  readonly discoveredCount: number;
  readonly processedTaskId?: string;
  readonly processedStatus?: string;
  readonly testsPassed: boolean;
  readonly sonarGate: string;
}

interface CommandCheckResult {
  readonly passed: boolean;
  readonly summary: string;
}

/** Runs Vitest directly via Node (no shell=true, avoids DEP0190). */
function runTestSuite(repoRoot: string): CommandCheckResult {
  const vitestEntry = path.join(repoRoot, "node_modules", "vitest", "vitest.mjs");
  const result = spawnSync(process.execPath, [vitestEntry, "run"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  const lastLine = combined.split(/\r?\n/).slice(-4).join(" | ").slice(0, 280);
  if (result.status === 0) {
    return { passed: true, summary: lastLine || "All tests passed." };
  }
  return {
    passed: false,
    summary: lastLine || `Tests exited with code ${result.status ?? "unknown"}`,
  };
}

/** Resolves `git` from fixed, standard OS install locations to avoid unsafe PATH lookup. */
function resolveGitBinary(): string {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Git\\cmd\\git.exe",
          "C:\\Program Files\\Git\\bin\\git.exe",
          "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
        ]
      : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const GIT_BIN = resolveGitBinary();

/** Reads current git HEAD commit hash (returns undefined if repo has no commits yet). */
function getGitHeadSha(repoRoot: string): string | undefined {
  const probe = spawnSync(GIT_BIN, ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  const sha = (probe.stdout ?? "").trim();
  return probe.status === 0 && sha.length >= 7 ? sha : undefined;
}

/** Checks whether the target file has uncommitted edits. */
function hasWorkingTreeChanges(repoRoot: string, targetFile: string): boolean {
  const probe = spawnSync(GIT_BIN, ["status", "--porcelain", "--", targetFile], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  return probe.status === 0 && (probe.stdout ?? "").trim().length > 0;
}

/** Safely rolls back uncommitted edits only in the specific target file. */
function rollbackSourceEdits(repoRoot: string, targetFile: string): boolean {
  const restore = spawnSync(GIT_BIN, ["checkout", "--", targetFile], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  return restore.status === 0;
}

function createLocalOllamaProvider(config: NightWatchConfig): ModelProvider {
  return new ChatCompletionsCompatibleProvider({
    id: "nightwatch-ollama",
    model: config.modelName,
    baseUrl: config.modelBaseUrl,
    apiKey: config.modelApiKey,
    timeoutMs: 90_000,
    totalTimeoutMs: 120_000,
    streamOptions: null,
  });
}

async function isModelEndpointReachable(baseUrl: string): Promise<boolean> {
  try {
    const modelsUrl = `${baseUrl}/models`;
    const response = await fetch(modelsUrl, { signal: AbortSignal.timeout(4_000) });
    return response.ok;
  } catch {
    return false;
  }
}

export class NightWatchCrew {
  private readonly config: NightWatchConfig;
  private readonly store: CheckpointStore;
  private readonly logger: ShiftLogger;
  private readonly tirion: TirionWorkerSupervisor;
  private readonly memory: FileMemoryStore;
  private readonly provider: ModelProvider;

  constructor(config: NightWatchConfig, store: CheckpointStore, logger: ShiftLogger) {
    this.config = config;
    this.store = store;
    this.logger = logger;
    this.tirion = new TirionWorkerSupervisor(config);
    mkdirSync(config.memoryDir, { recursive: true });
    this.memory = new FileMemoryStore(`${config.memoryDir}/memory.json`);
    this.provider = createLocalOllamaProvider(config);
  }

  async recoverOrphans(): Promise<number> {
    return this.tirion.sweepStale();
  }

  private async rememberLesson(scopeKey: string, text: string): Promise<void> {
    try {
      await this.memory.put({
        scope: "workspace",
        workspaceId: "nightwatch",
        agentId: scopeKey,
        kind: "episodic",
        content: text,
        importance: 0.7,
        tags: ["nightwatch", scopeKey],
      });
    } catch {
      // Memory persistence must never abort a running overnight shift.
    }
  }

  /** Step 1/6: Scout Agent collects SonarQube issues + local static checks. */
  private async runScoutPhase(cycle: number): Promise<{ discovered: number; snapshot: SonarSnapshot }> {
    this.store.setCycleStep(1);
    const [snapshot, sonarIssues] = await Promise.all([
      fetchSonarSnapshot(this.config),
      fetchSonarIssues(this.config),
    ]);
    const localIssues = runLocalStaticAudit(this.config.repoRoot);
    const merged = [...sonarIssues, ...localIssues];
    const discovered = this.store.mergeDiscoveredTasks(merged);
    this.store.setSnapshot(snapshot);

    // Reconcile previously open SonarQube issues that are now resolved on SonarQube Cloud.
    if (snapshot.source === "sonarqube-api") {
      const stillOpenSonarIds = new Set(sonarIssues.map((issue) => issue.id));
      let resolvedCount = 0;
      const headSha = getGitHeadSha(this.config.repoRoot);
      for (const task of this.store.state.tasks) {
        if (
          task.source === "sonarqube" &&
          task.status !== "DONE" &&
          !stillOpenSonarIds.has(task.id)
        ) {
          this.store.updateTask(task.id, {
            status: "DONE",
            sonarGateAfter: snapshot.qualityGate,
            commitSha: headSha,
            completedAt: new Date().toISOString(),
            lastError: undefined,
          });
          resolvedCount += 1;
        }
      }
      if (resolvedCount > 0) {
        this.logger.log(
          "sonarqube",
          `Reconciled ${resolvedCount} resolved SonarQube Cloud issue(s) -> marked DONE (gate=${snapshot.qualityGate}).`
        );
        this.store.recordEvent(
          "sonarqube",
          `Verified ${resolvedCount} resolved SonarQube Cloud issue(s) on main (gate=${snapshot.qualityGate}).`,
          "ok"
        );
      }
    }

    this.logger.log(
      "scout",
      `Cycle #${cycle}: SonarQube=${snapshot.qualityGate} (open=${sonarIssues.length}), localAudit=${localIssues.length}, newlyQueued=${discovered}`
    );
    this.store.recordEvent(
      "scout",
      `Cycle #${cycle} scanned ${sonarIssues.length} SonarQube + ${localIssues.length} local items (${discovered} new).`,
      "ok"
    );
    await this.rememberLesson(
      "scout",
      `Cycle ${cycle}: gate=${snapshot.qualityGate}, sonarIssues=${sonarIssues.length}, local=${localIssues.length}`
    );
    return { discovered, snapshot };
  }

  /** Step 2/6: Planner Agent (Omega) produces a minimal, safe fix brief. */
  private async runPlannerPhase(task: ShiftTask): Promise<string> {
    this.store.setCycleStep(2, task.id);
    const modelOnline = await isModelEndpointReachable(this.config.modelBaseUrl);
    if (!modelOnline) {
      const fallbackPlan = `Apply minimal fix for ${task.rule} in ${task.file}${task.line ? `:${task.line}` : ""}; preserve public API and pass npm test + SonarQube gate.`;
      this.logger.log("planner", `Model endpoint offline; using deterministic plan for ${task.id}.`);
      this.store.updateTask(task.id, { status: "PLANNED", plan: fallbackPlan });
      return fallbackPlan;
    }

    const inspectTaskTool = tool({
      name: "get_task_details",
      description: "Returns the queued issue metadata for planning.",
      execute: () => ({
        id: task.id,
        rule: task.rule,
        severity: task.severity,
        file: task.file,
        line: task.line ?? null,
        message: task.message,
        previousError: task.lastError ?? null,
      }),
    });

    const taskContextJson = JSON.stringify({
      id: task.id,
      rule: task.rule,
      severity: task.severity,
      file: task.file,
      line: task.line ?? null,
      message: task.message,
      previousError: task.lastError ?? null,
    });

    const isSmallLocalModel =
      /127\.0\.0\.1:11434|localhost:11434/.test(this.config.modelBaseUrl) &&
      /(?:1\.5b|2b|3b)\b/i.test(this.config.modelName);

    const plannerAgent = agent({
      id: "nightwatch-planner",
      name: "NightWatch Planner",
      model: this.provider.id,
      tools: isSmallLocalModel ? [] : [inspectTaskTool],
      instructions: isSmallLocalModel
        ? "You are a concise senior engineer planning ONE minimal safe code fix. Reply in exactly 2 plain English sentences. Do NOT output JSON or code blocks."
        : "You are a concise senior engineer planning ONE minimal code fix. Call get_task_details, then output a 2-sentence safe edit plan without modifying code.",
    });

    const plannerPrompt = isSmallLocalModel
      ? `Plan a minimal safe edit for issue ${task.id} in ${task.file}${task.line ? `:${task.line}` : ""} (rule: ${task.rule}). Issue description: ${task.message}`
      : `Create a safe minimal fix plan for issue ${task.id}.`;

    try {
      const result = await runAgent(plannerAgent, plannerPrompt, {
        providers: [this.provider],
        maxTurns: isSmallLocalModel ? 1 : 3,
      });
      const plan =
        typeof result.content === "string" && result.content.trim().length > 0
          ? result.content.trim().slice(0, 600)
          : `Minimal edit for ${task.rule} in ${task.file}.`;
      this.logger.log("planner", `Planned ${task.id}: ${plan}`);
      this.store.updateTask(task.id, { status: "PLANNED", plan });
      this.store.recordEvent("planner", `Planned fix for ${task.id} (${task.rule}).`, "ok");
      return plan;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (/does not support tools|tool/i.test(errMsg)) {
        try {
          const textOnlyAgent = agent({
            id: "nightwatch-planner-text",
            name: "NightWatch Planner",
            model: this.provider.id,
            tools: [],
            instructions:
              "You are a concise senior engineer planning ONE minimal safe code fix. Output exactly 2 plain sentences and never modify code.",
          });
          const retryResult = await runAgent(
            textOnlyAgent,
            `Plan the minimal safe fix for this issue JSON:\n${taskContextJson}`,
            { providers: [this.provider], maxTurns: 1 }
          );
          const plan =
            typeof retryResult.content === "string" && retryResult.content.trim().length > 0
              ? retryResult.content.trim().slice(0, 600)
              : `Minimal edit for ${task.rule} in ${task.file}.`;
          this.logger.log("planner", `Planned ${task.id} (via completion-only local model): ${plan}`);
          this.store.updateTask(task.id, { status: "PLANNED", plan });
          this.store.recordEvent("planner", `Planned fix for ${task.id} (${task.rule}).`, "ok");
          return plan;
        } catch (retryError) {
          const retryMsg = retryError instanceof Error ? retryError.message : String(retryError);
          const safePlan = `Minimal safe fix for ${task.rule} in ${task.file}; keep tests green.`;
          this.logger.log("planner", `LLM plan fallback for ${task.id} (${retryMsg.slice(0, 120)}).`);
          this.store.updateTask(task.id, { status: "PLANNED", plan: safePlan });
          return safePlan;
        }
      }
      const safePlan = `Minimal safe fix for ${task.rule} in ${task.file}; keep tests green.`;
      this.logger.log("planner", `LLM plan fallback for ${task.id} (${errMsg.slice(0, 120)}).`);
      this.store.updateTask(task.id, { status: "PLANNED", plan: safePlan });
      return safePlan;
    }
  }

  /** Step 3/6: Surgeon Worker hands every code change to Sonar Tirion via Recipe 52. */
  private async runSurgeonPhase(task: ShiftTask, plan: string): Promise<{ ok: boolean; note: string }> {
    this.store.setCycleStep(3, task.id);
    const attemptNumber = task.attempts + 1;
    this.store.updateTask(task.id, {
      status: "PATCHING",
      attempts: attemptNumber,
      startedAt: task.startedAt ?? new Date().toISOString(),
    });

    this.logger.log("tirion", `Dispatching ${task.id} (attempt ${attemptNumber}/${this.config.maxFixAttempts}) via Omega SubagentSupervisor.`);
    const res = await this.tirion.runFix(task, plan);
    this.store.updateTask(task.id, {
      tirionSessionId: res.sessionId,
      tirionSummary: (res.outputPreview || res.stderrPreview || res.status).slice(0, 400),
    });

    if (!res.ok) {
      const reason = res.stderrPreview || `Tirion exited with status ${res.status}`;
      this.logger.log("tirion", `Tirion did not complete ${task.id}: ${reason.slice(0, 200)}`);
      return { ok: false, note: reason.slice(0, 300) };
    }

    this.logger.log("tirion", `Tirion session ${res.sessionId} finished in ${Math.round(res.durationMs / 1000)}s.`);
    return { ok: true, note: res.outputPreview.slice(0, 240) || "Patch complete." };
  }

  /** Step 4/6: Gatekeeper verifies a REAL diff, issue clearance, Vitest, and SonarQube gate. */
  private async runGatekeeperPhase(task: ShiftTask, tirionOk: boolean, tirionNote: string): Promise<"DONE" | "PLANNED" | "ESCALATED"> {
    this.store.setCycleStep(4, task.id);
    this.store.updateTask(task.id, { status: "VERIFYING" });

    const fileChanged = hasWorkingTreeChanges(this.config.repoRoot, task.file);
    const localAfter =
      task.source === "static-audit" ? runLocalStaticAudit(this.config.repoRoot) : [];
    const issueCleared =
      task.source !== "static-audit" || !localAfter.some((item) => item.id === task.id);

    const testResult = runTestSuite(this.config.repoRoot);
    const sonarSnapshot = await fetchSonarSnapshot(this.config);
    this.store.setSnapshot(sonarSnapshot);

    const sonarBlocking = sonarSnapshot.qualityGate === "ERROR" || sonarSnapshot.qualityGate === "FAILED";
    const verified = tirionOk && fileChanged && issueCleared && testResult.passed && !sonarBlocking;

    this.logger.log(
      "gatekeeper",
      `${task.id}: diff=${fileChanged}, issueCleared=${issueCleared}, tests=${testResult.passed ? "PASS" : "FAIL"}, sonar=${sonarSnapshot.qualityGate}`
    );
    this.logger.log(
      "tests",
      `${task.id}: ${testResult.passed ? "PASSED" : "FAILED"} — ${testResult.summary}`
    );
    this.logger.log(
      "sonarqube",
      `${task.id}: quality gate = ${sonarSnapshot.qualityGate} (bugs=${sonarSnapshot.bugs}, smells=${sonarSnapshot.codeSmells})`
    );

    if (verified) {
      const commitSha = getGitHeadSha(this.config.repoRoot);
      this.store.updateTask(task.id, {
        status: "DONE",
        sonarGateAfter: sonarSnapshot.qualityGate,
        commitSha,
        completedAt: new Date().toISOString(),
        lastError: undefined,
      });
      this.store.recordEvent(
        "gatekeeper",
        `Verified ${task.id}: real diff applied, issue cleared, tests PASS, SonarQube=${sonarSnapshot.qualityGate}.`,
        "ok"
      );
      await this.rememberLesson("gatekeeper", `Fixed ${task.id} (${task.rule}) cleanly.`);
      return "DONE";
    }

    if (fileChanged) {
      const reverted = rollbackSourceEdits(this.config.repoRoot, task.file);
      this.logger.log("gatekeeper", `Reverted unverified edits in ${task.file} (rollback=${reverted}).`);
    }

    const failureReason = !tirionOk
      ? `Tirion failed: ${tirionNote}`
      : !fileChanged
        ? "Tirion exited 0 but made no file edit (local 1.5B model printed text instead of calling patch tool)."
        : !issueCleared
          ? `File changed but ${task.rule} is still present in ${task.file}.`
          : !testResult.passed
            ? `Tests failed: ${testResult.summary}`
            : `SonarQube quality gate ${sonarSnapshot.qualityGate}`;

    if (task.attempts >= this.config.maxFixAttempts) {
      this.store.updateTask(task.id, {
        status: "ESCALATED",
        sonarGateAfter: sonarSnapshot.qualityGate,
        lastError: failureReason,
      });
      this.store.recordEvent("gatekeeper", `Escalated ${task.id} after ${task.attempts} attempt(s): ${failureReason}`, "warn");
      return "ESCALATED";
    }

    this.store.updateTask(task.id, {
      status: "PLANNED",
      lastError: failureReason,
    });
    this.store.recordEvent("gatekeeper", `Retrying ${task.id} next cycle: ${failureReason}`, "warn");
    return "PLANNED";
  }

  /** Step 5-6/6: Shift Lead updates Morning Report and runs health heartbeat. */
  private async runReportPhase(cycle: number): Promise<void> {
    this.store.setCycleStep(5);
    writeMorningReports(
      this.store.state,
      this.config.reportMdFile,
      this.config.reportHtmlFile
    );
    this.store.setCycleStep(6);
    this.logger.log(
      "report",
      `Cycle #${cycle} report updated -> runs/morning-report.md & runs/morning-report.html`
    );
  }

  /** Executes one complete, checkpointed multi-agent cycle (steps 1..6). */
  async runCycle(): Promise<CycleOutcome> {
    const cycle = this.store.incrementCycle();
    const { discovered, snapshot } = await this.runScoutPhase(cycle);

    const nextTask = this.store.getNextActionableTask(this.config.maxFixAttempts);
    if (!nextTask) {
      const testResult = runTestSuite(this.config.repoRoot);
      this.logger.log(
        "tests",
        `Cycle #${cycle} hygiene check: ${testResult.passed ? "PASSED" : "FAILED"} — ${testResult.summary}`
      );
      this.logger.log(
        "sonarqube",
        `Cycle #${cycle} gate=${snapshot.qualityGate} (bugs=${snapshot.bugs}, vulnerabilities=${snapshot.vulnerabilities}, smells=${snapshot.codeSmells})`
      );
      this.store.recordEvent(
        "gatekeeper",
        `Cycle #${cycle} repo healthy (queue empty, tests=${testResult.passed ? "PASS" : "FAIL"}, gate=${snapshot.qualityGate}).`,
        testResult.passed ? "ok" : "warn"
      );
      await this.runReportPhase(cycle);
      return {
        cycle,
        discoveredCount: discovered,
        testsPassed: testResult.passed,
        sonarGate: snapshot.qualityGate,
      };
    }

    const plan = await this.runPlannerPhase(nextTask);
    const tirionResult = await this.runSurgeonPhase(nextTask, plan);
    const status = await this.runGatekeeperPhase(nextTask, tirionResult.ok, tirionResult.note);
    await this.runReportPhase(cycle);

    return {
      cycle,
      discoveredCount: discovered,
      processedTaskId: nextTask.id,
      processedStatus: status,
      testsPassed: status === "DONE",
      sonarGate: this.store.state.latestSnapshot?.qualityGate ?? snapshot.qualityGate,
    };
  }

  dispose(): void {
    this.tirion.dispose();
  }
}
