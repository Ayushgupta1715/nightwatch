/**
 * Unattended Night Shift loop runner.
 * Survives hard crashes via durable checkpoints + graceful SIGINT/SIGTERM shutdown,
 * executes real timed cycles across >= 6 consecutive hours, and emits optional
 * Discord / Slack morning report summaries at shift completion.
 */

import type { NightWatchConfig } from "./config.js";
import type { ShiftLogger } from "./logger.js";
import { NightWatchCrew } from "./omega-crew.js";
import { buildMorningReportMarkdown, writeMorningReports } from "./report.js";
import type { CheckpointStore } from "./state.js";

function sleepInterruptible(ms: number, shouldStop: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const stepMs = 5_000;
    let remaining = ms;
    const tick = () => {
      if (shouldStop() || remaining <= 0) {
        resolve();
        return;
      }
      const wait = Math.min(stepMs, remaining);
      remaining -= wait;
      setTimeout(tick, wait);
    };
    tick();
  });
}

async function postWebhookDigest(url: string, text: string, logger: ShiftLogger, label: string): Promise<void> {
  if (!url) {
    return;
  }
  try {
    const body =
      label === "discord"
        ? JSON.stringify({ content: text.slice(0, 1900) })
        : JSON.stringify({ text: text.slice(0, 2900) });
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    logger.log("report", `${label} webhook status=${response.status}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.log("report", `${label} webhook failed: ${msg}`);
  }
}

export async function runUnattendedShift(
  config: NightWatchConfig,
  store: CheckpointStore,
  logger: ShiftLogger
): Promise<void> {
  const targetMs = config.shiftTargetHours * 60 * 60 * 1000;
  const intervalMs = config.shiftCycleIntervalMin * 60 * 1000;
  let stopRequested = false;

  const onSignal = (signal: string) => {
    stopRequested = true;
    logger.log("system", `Received ${signal}; flushing checkpoint and exiting cleanly.`);
    store.save();
  };

  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  const crew = new NightWatchCrew(config, store, logger);
  const recovery = store.loadAndRecover();
  const swept = await crew.recoverOrphans();

  logger.banner(`NightWatch Shift ${store.state.shiftId}`);
  logger.log(
    "system",
    `Target duration=${config.shiftTargetHours}h | cycle interval=${config.shiftCycleIntervalMin}m | model=${config.modelName} | tirion=${config.tirionBin}`
  );
  if (recovery.recovered || swept > 0) {
    logger.log(
      "system",
      `Crash recovery complete: skipped ${recovery.skippedDoneCount} DONE task(s), reset=${recovery.resetTaskIds.length}, sweptOrphanSessions=${swept}, resuming step ${recovery.resumeStep + 1} of ${store.state.totalStepsInCycle}.`
    );
  }

  const startedMs = new Date(store.state.startedAt).getTime();

  try {
    while (!stopRequested) {
      await crew.runCycle();
      const elapsedMs = Date.now() - startedMs;
      if (elapsedMs >= targetMs) {
        logger.log(
          "system",
          `Target shift duration reached (${(elapsedMs / 3_600_000).toFixed(2)}h >= ${config.shiftTargetHours}h). Completing shift.`
        );
        break;
      }
      const remainingMin = ((targetMs - elapsedMs) / 60_000).toFixed(1);
      logger.log(
        "system",
        `Sleeping ${config.shiftCycleIntervalMin}m until next cycle (${remainingMin}m left in shift).`
      );
      await sleepInterruptible(intervalMs, () => stopRequested);
    }

    if (!stopRequested) {
      store.markCompleted();
      writeMorningReports(store.state, config.reportMdFile, config.reportHtmlFile);
      const digest = buildMorningReportMarkdown(store.state);
      await Promise.all([
        postWebhookDigest(config.discordWebhookUrl, digest, logger, "discord"),
        postWebhookDigest(config.slackWebhookUrl, digest, logger, "slack"),
      ]);
      logger.log("report", "Shift finished cleanly. Final morning report sent.");
    }
  } finally {
    crew.dispose();
  }
}
