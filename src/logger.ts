import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type ShiftRole =
  | "system"
  | "scout"
  | "planner"
  | "tirion"
  | "gatekeeper"
  | "sonarqube"
  | "tests"
  | "report";

/** Formats a Date in IST (UTC+05:30) for human-readable Night Shift logs. */
export function formatIstTimestamp(date: Date = new Date()): string {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(date.getTime() + istOffsetMs);
  const hh = String(istDate.getUTCHours()).padStart(2, "0");
  const mm = String(istDate.getUTCMinutes()).padStart(2, "0");
  const ss = String(istDate.getUTCSeconds()).padStart(2, "0");
  const yyyy = istDate.getUTCFullYear();
  const mo = String(istDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(istDate.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mo}-${dd} ${hh}:${mm}:${ss} IST`;
}

export class ShiftLogger {
  private readonly logFile: string;

  constructor(logFile: string) {
    this.logFile = logFile;
    mkdirSync(path.dirname(logFile), { recursive: true });
  }

  log(role: ShiftRole, message: string): string {
    const cleanMessage = message.replaceAll(/\r?\n/g, " ").trim();
    const line = `${formatIstTimestamp()} | ${role.padEnd(10)} | ${cleanMessage}`;
    appendFileSync(this.logFile, `${line}\n`, "utf8");
    console.log(line);
    return line;
  }

  banner(title: string): void {
    const line = `${formatIstTimestamp()} | ${"system".padEnd(10)} | === ${title} ===`;
    appendFileSync(this.logFile, `${line}\n`, "utf8");
    console.log(line);
  }
}
