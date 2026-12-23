import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runLocalStaticAudit } from "../src/scanner.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("scanner/localStaticAudit", () => {
  it("flags debugger, empty catch, explicit any, and TODO markers", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nightwatch-scan-"));
    tempDirs.push(root);
    const targetDir = path.join(root, "target-app", "src");
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(
      path.join(targetDir, "sample.ts"),
      [
        "export function risky(input: any): void {",
        "  // TODO: validate input",
        "  try {",
        "    debugger;",
        "  } catch {}",
        "}",
      ].join("\n"),
      "utf8"
    );

    const findings = runLocalStaticAudit(root);
    const rules = new Set(findings.map((finding) => finding.rule));
    expect(rules.has("local:no-explicit-any")).toBe(true);
    expect(rules.has("local:todo-marker")).toBe(true);
    expect(rules.has("local:no-debugger")).toBe(true);
    expect(rules.has("local:no-empty-catch")).toBe(true);
  });
});
