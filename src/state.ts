/**
 * Crash-safe durable checkpoint store built directly on Omega's atomic JSON primitives
 * (`writeJsonFileGuarded` + `readJsonFileSoft` from `@future-agi/omega-core`).
 *
 * Every task transitions through an explicit state machine:
 *   PENDING -> PLANNED -> PATCHING -> VERIFYING -> DONE | ESCALATED
 *
 * If the process is killed mid-flight (e.g. pull-the-plug test via SIGKILL / taskkill /F),
 * the next start recovers completed tasks untouched (zero repeated work) and resumes the
 * exact interrupted task from its last safe checkpoint.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { readJsonFileSoft, writeJsonFileGuarded } from "@future-agi/omega-core";

export type TaskStatus =
  | "PENDING"
  | "PLANNED"
  | "PATCHING"
  | "VERIFYING"
  | "DONE"
  | "ESCALATED";

export type IssueSeverity = "CRITICAL" | "MAJOR" | "MINOR" | "INFO";
export type IssueSource = "sonarqube" | "static-audit" | "tests" | "dependencies";

export interface ShiftTask {
  readonly id: string;
  readonly source: IssueSource;
  readonly rule: string;
  readonly severity: IssueSeverity;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  status: TaskStatus;
  attempts: number;
  plan?: string;
  branch?: string;
  lastError?: string;
  tirionSessionId?: string;
  tirionSummary?: string;
  sonarGateBefore?: string;
  sonarGateAfter?: string;
  commitSha?: string;
  startedAt?: string;
  completedAt?: string;
  updatedAt: string;
}

export interface TimelineEvent {
  readonly timestamp: string;
  readonly cycle: number;
  readonly role: string;
  readonly summary: string;
  readonly outcome: "ok" | "warn" | "error" | "recovered";
}

export interface SonarSnapshot {
  readonly capturedAt: string;
  readonly qualityGate: string;
  readonly bugs: number;
  readonly vulnerabilities: number;
  readonly codeSmells: number;
  readonly securityHotspots: number;
  readonly coverage: number | null;
  readonly source: "sonarqube-api" | "local-fallback";
}

export interface ShiftCheckpoint {
  readonly schemaVersion: 1;
  readonly shiftId: string;
  readonly startedAt: string;
  lastHeartbeatAt: string;
  completedAt?: string;
  cycleCount: number;
  crashRecoveries: number;
  activeTaskId?: string;
  lastStepIndex: number;
  totalStepsInCycle: number;
  baselineSnapshot?: SonarSnapshot;
  latestSnapshot?: SonarSnapshot;
  tasks: ShiftTask[];
  timeline: TimelineEvent[];
}

export interface RecoveryReport {
  readonly recovered: boolean;
  readonly quarantinedCorruptFile?: string;
  readonly resetTaskIds: string[];
  readonly skippedDoneCount: number;
  readonly resumeStep: number;
}

const MAX_TIMELINE_ENTRIES = 500;

function nowIso(): string {
  return new Date().toISOString();
}

export function createInitialCheckpoint(shiftId?: string): ShiftCheckpoint {
  const iso = nowIso();
  return {
    schemaVersion: 1,
    shiftId: shiftId ?? `shift-${iso.slice(0, 10)}-${Date.now().toString(36)}`,
    startedAt: iso,
    lastHeartbeatAt: iso,
    cycleCount: 0,
    crashRecoveries: 0,
    lastStepIndex: 0,
    totalStepsInCycle: 6,
    tasks: [],
    timeline: [],
  };
}

export class CheckpointStore {
  private readonly filePath: string;
  private checkpoint: ShiftCheckpoint;

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(path.dirname(filePath), { recursive: true });
    this.checkpoint = createInitialCheckpoint();
  }

  get state(): ShiftCheckpoint {
    return this.checkpoint;
  }

  /**
   * Loads durable state from disk and safely repairs any task left in-flight
   * (`PATCHING` or `VERIFYING`) when the previous process died unexpectedly.
   */
  loadAndRecover(): RecoveryReport {
    const readResult = readJsonFileSoft(this.filePath);
    if (!readResult.value || typeof readResult.value !== "object") {
      this.checkpoint = createInitialCheckpoint();
      this.save();
      return {
        recovered: false,
        quarantinedCorruptFile: readResult.corruption?.quarantinePath,
        resetTaskIds: [],
        skippedDoneCount: 0,
        resumeStep: 0,
      };
    }

    const loaded = readResult.value as ShiftCheckpoint;
    if (loaded.schemaVersion !== 1 || !Array.isArray(loaded.tasks)) {
      this.checkpoint = createInitialCheckpoint();
      this.save();
      return {
        recovered: false,
        resetTaskIds: [],
        skippedDoneCount: 0,
        resumeStep: 0,
      };
    }

    this.checkpoint = {
      ...loaded,
      timeline: Array.isArray(loaded.timeline) ? loaded.timeline : [],
    };

    const resetTaskIds: string[] = [];
    for (const task of this.checkpoint.tasks) {
      if (task.status === "PATCHING" || task.status === "VERIFYING") {
        task.status = "PLANNED";
        task.lastError = "Interrupted mid-flight; reset to PLANNED on crash recovery.";
        task.updatedAt = nowIso();
        resetTaskIds.push(task.id);
      }
    }

    const hadActiveTask = Boolean(this.checkpoint.activeTaskId);
    const recovered = resetTaskIds.length > 0 || hadActiveTask;
    if (recovered) {
      this.checkpoint.crashRecoveries += 1;
      this.checkpoint.activeTaskId = undefined;
      this.recordEvent(
        "system",
        `Recovered from interruption at step ${this.checkpoint.lastStepIndex + 1} of ${this.checkpoint.totalStepsInCycle}; reset ${resetTaskIds.length} in-flight task(s), preserved ${this.countByStatus("DONE")} DONE task(s).`,
        "recovered"
      );
    }

    this.checkpoint.lastHeartbeatAt = nowIso();
    this.save();

    return {
      recovered,
      quarantinedCorruptFile: readResult.corruption?.quarantinePath,
      resetTaskIds,
      skippedDoneCount: this.countByStatus("DONE"),
      resumeStep: this.checkpoint.lastStepIndex,
    };
  }

  /** Persists state atomically via Omega's temp-file + fsync + rename guard. */
  save(): void {
    this.checkpoint.lastHeartbeatAt = nowIso();
    writeJsonFileGuarded(this.filePath, this.checkpoint, 2);
  }

  /** Adds newly discovered tasks without overwriting already DONE or ESCALATED tasks. */
  mergeDiscoveredTasks(
    discovered: readonly Omit<ShiftTask, "status" | "attempts" | "updatedAt">[]
  ): number {
    const existingIds = new Set(this.checkpoint.tasks.map((task) => task.id));
    let added = 0;
    for (const item of discovered) {
      if (existingIds.has(item.id)) {
        continue;
      }
      this.checkpoint.tasks.push({
        ...item,
        status: "PENDING",
        attempts: 0,
        updatedAt: nowIso(),
      });
      existingIds.add(item.id);
      added += 1;
    }
    if (added > 0) {
      this.save();
    }
    return added;
  }

  getNextActionableTask(maxAttempts: number): ShiftTask | undefined {
    const severityOrder: Record<IssueSeverity, number> = {
      CRITICAL: 0,
      MAJOR: 1,
      MINOR: 2,
      INFO: 3,
    };
    return this.checkpoint.tasks
      .filter(
        (task) =>
          (task.status === "PENDING" || task.status === "PLANNED") &&
          task.attempts < maxAttempts
      )
      .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity])[0];
  }

  updateTask(taskId: string, patch: Partial<ShiftTask>): ShiftTask | undefined {
    const task = this.checkpoint.tasks.find((entry) => entry.id === taskId);
    if (!task) {
      return undefined;
    }
    Object.assign(task, patch, { updatedAt: nowIso() });
    this.save();
    return task;
  }

  setCycleStep(stepIndex: number, activeTaskId?: string): void {
    this.checkpoint.lastStepIndex = stepIndex;
    this.checkpoint.activeTaskId = activeTaskId;
    this.save();
  }

  incrementCycle(): number {
    this.checkpoint.cycleCount += 1;
    this.checkpoint.lastStepIndex = 0;
    this.save();
    return this.checkpoint.cycleCount;
  }

  setSnapshot(snapshot: SonarSnapshot): void {
    if (!this.checkpoint.baselineSnapshot) {
      this.checkpoint.baselineSnapshot = snapshot;
    }
    this.checkpoint.latestSnapshot = snapshot;
    this.save();
  }

  markCompleted(): void {
    this.checkpoint.completedAt = nowIso();
    this.checkpoint.activeTaskId = undefined;
    this.save();
  }

  recordEvent(role: string, summary: string, outcome: TimelineEvent["outcome"]): void {
    this.checkpoint.timeline.push({
      timestamp: nowIso(),
      cycle: this.checkpoint.cycleCount,
      role,
      summary,
      outcome,
    });
    if (this.checkpoint.timeline.length > MAX_TIMELINE_ENTRIES) {
      this.checkpoint.timeline.splice(0, this.checkpoint.timeline.length - MAX_TIMELINE_ENTRIES);
    }
    this.save();
  }

  countByStatus(status: TaskStatus): number {
    return this.checkpoint.tasks.filter((task) => task.status === status).length;
  }
}
