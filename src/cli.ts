/**
 * NightWatch CLI entrypoint.
 * Commands:
 *   once        Run one full checkpointed cycle (Scout -> Planner -> Tirion -> Gatekeeper -> Report)
 *   shift       Run continuous unattended Night Shift (>= 6h) with crash recovery
 *   status      Show current checkpoint state & task counters
 *   report      Regenerate runs/morning-report.md and runs/morning-report.html
 *   crash-test  Demonstrate real pull-the-plug recovery without repeating DONE tasks
 */

import { loadConfig } from "./config.js";
import { ShiftLogger } from "./logger.js";
import { NightWatchCrew } from "./omega-crew.js";
import { writeMorningReports } from "./report.js";
import { runUnattendedShift } from "./shift-runner.js";
import { CheckpointStore } from "./state.js";

async function runCrashRecoveryDemo(
  store: CheckpointStore,
  logger: ShiftLogger
): Promise<void> {
  store.loadAndRecover();
  store.mergeDiscoveredTasks([
    {
      id: "demo:step-done",
      source: "static-audit",
      rule: "demo:already-fixed",
      severity: "MAJOR",
      file: "target-app/src/invoice.ts",
      line: 1,
      message: "Completed earlier before crash — must NEVER be repeated.",
    },
    {
      id: "demo:step-interrupted",
      source: "static-audit",
      rule: "demo:mid-flight",
      severity: "CRITICAL",
      file: "target-app/src/reconcile.ts",
      line: 12,
      message: "Simulated task interrupted mid-patch during pull-the-plug test.",
    },
  ]);
  store.updateTask("demo:step-done", {
    status: "DONE",
    attempts: 1,
    completedAt: new Date().toISOString(),
  });
  store.updateTask("demo:step-interrupted", {
    status: "PATCHING",
    attempts: 1,
  });
  store.setCycleStep(3, "demo:step-interrupted");
  logger.log("system", "Pull-the-plug test: simulating sudden kill at step 3 of 6...");

  // Re-open from disk as a fresh restarted process would:
  const restartedStore = new CheckpointStore(store["filePath"]);
  const recovery = restartedStore.loadAndRecover();
  logger.log(
    "system",
    `Restarted cleanly! recovered=${recovery.recovered}, skippedDone=${recovery.skippedDoneCount}, resetTasks=[${recovery.resetTaskIds.join(", ")}], resumeStep=${recovery.resumeStep + 1}/6`
  );
  // Clean demo items so they never pollute real shift queues
  restartedStore.state.tasks = restartedStore.state.tasks.filter(
    (task) => !task.id.startsWith("demo:")
  );
  restartedStore.save();
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "status";
  const config = loadConfig();
  const logger = new ShiftLogger(config.logFile);
  const store = new CheckpointStore(config.stateFile);

  if (command === "once") {
    const recovery = store.loadAndRecover();
    const crew = new NightWatchCrew(config, store, logger);
    try {
      const swept = await crew.recoverOrphans();
      if (recovery.recovered || swept > 0) {
        logger.log(
          "system",
          `Recovered interrupted state (skipped ${recovery.skippedDoneCount} DONE, swept ${swept} orphan session(s)).`
        );
      }
      const outcome = await crew.runCycle();
      logger.log(
        "system",
        `Single cycle #${outcome.cycle} complete (discovered=${outcome.discoveredCount}, tests=${outcome.testsPassed ? "PASS" : "FAIL"}, gate=${outcome.sonarGate}).`
      );
    } finally {
      crew.dispose();
    }
    return;
  }

  if (command === "shift") {
    await runUnattendedShift(config, store, logger);
    return;
  }

  if (command === "report") {
    store.loadAndRecover();
    writeMorningReports(store.state, config.reportMdFile, config.reportHtmlFile);
    logger.log("report", "Generated runs/morning-report.md and runs/morning-report.html");
    return;
  }

  if (command === "crash-test") {
    await runCrashRecoveryDemo(store, logger);
    return;
  }

  store.loadAndRecover();
  const s = store.state;
  console.log(
    JSON.stringify(
      {
        shiftId: s.shiftId,
        startedAt: s.startedAt,
        lastHeartbeatAt: s.lastHeartbeatAt,
        cycles: s.cycleCount,
        crashRecoveries: s.crashRecoveries,
        tasks: {
          pending: store.countByStatus("PENDING"),
          planned: store.countByStatus("PLANNED"),
          patching: store.countByStatus("PATCHING"),
          verifying: store.countByStatus("VERIFYING"),
          done: store.countByStatus("DONE"),
          escalated: store.countByStatus("ESCALATED"),
        },
        latestQualityGate: s.latestSnapshot?.qualityGate ?? "NOT_RECORDED",
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error("NightWatch fatal error:", error);
  process.exitCode = 1;
});
