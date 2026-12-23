import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../src/state.js";

const tempDirs: string[] = [];

function makeTempStateFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nightwatch-state-"));
  tempDirs.push(dir);
  return path.join(dir, "checkpoint.json");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("CheckpointStore crash recovery", () => {
  it("never repeats DONE tasks and resets interrupted PATCHING tasks on restart", () => {
    const stateFile = makeTempStateFile();
    const store = new CheckpointStore(stateFile);
    store.loadAndRecover();

    store.mergeDiscoveredTasks([
      {
        id: "issue-done",
        source: "sonarqube",
        rule: "typescript:S100",
        severity: "CRITICAL",
        file: "target-app/src/invoice.ts",
        line: 5,
        message: "Already fixed",
      },
      {
        id: "issue-midflight",
        source: "sonarqube",
        rule: "typescript:S101",
        severity: "MAJOR",
        file: "target-app/src/reconcile.ts",
        line: 12,
        message: "Mid-flight fix when killed",
      },
    ]);

    store.updateTask("issue-done", { status: "DONE", attempts: 1 });
    store.updateTask("issue-midflight", { status: "PATCHING", attempts: 1 });
    store.setCycleStep(3, "issue-midflight");

    // Simulate process restart from disk after SIGKILL
    const restarted = new CheckpointStore(stateFile);
    const recovery = restarted.loadAndRecover();

    expect(recovery.recovered).toBe(true);
    expect(recovery.skippedDoneCount).toBe(1);
    expect(recovery.resetTaskIds).toEqual(["issue-midflight"]);
    expect(restarted.state.crashRecoveries).toBe(1);

    const next = restarted.getNextActionableTask(2);
    expect(next?.id).toBe("issue-midflight");
    expect(restarted.countByStatus("DONE")).toBe(1);
  });

  it("quarantines a corrupt checkpoint file instead of silently crashing", () => {
    const stateFile = makeTempStateFile();
    writeFileSync(stateFile, "{corrupt json", "utf8");

    const store = new CheckpointStore(stateFile);
    const recovery = store.loadAndRecover();

    expect(recovery.recovered).toBe(false);
    expect(recovery.quarantinedCorruptFile).toBeTruthy();
    expect(store.state.tasks).toEqual([]);
  });

  it("preserves DONE status when the same issue is rediscovered later", () => {
    const stateFile = makeTempStateFile();
    const store = new CheckpointStore(stateFile);
    store.loadAndRecover();

    const item = {
      id: "local:test:1",
      source: "static-audit" as const,
      rule: "local:no-debugger",
      severity: "CRITICAL" as const,
      file: "src/foo.ts",
      line: 10,
      message: "Remove debugger",
    };

    expect(store.mergeDiscoveredTasks([item])).toBe(1);
    store.updateTask(item.id, { status: "DONE", attempts: 1 });
    expect(store.mergeDiscoveredTasks([item])).toBe(0);
    expect(store.countByStatus("DONE")).toBe(1);
  });
});
