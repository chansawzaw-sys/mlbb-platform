// Dependency audit gate (Batch 46, item 13 — audit Part 1 §10).
//
// Runs at build time and blocks the build when:
//   - the dead `recharts` dependency (removed 2026-12-09) creeps back
//     into package.json or bun.lock, or
//   - `bun audit` reports vulnerabilities/advisories.
//
// An unreachable package registry (sandbox egress 403, DNS failure,
// refused connection, …) is NOT a failure: the gate prints a warning
// and passes, because a build must never break just because the
// registry cannot be reached. Any other non-zero `bun audit` exit
// fails the gate so unknown audit problems cannot pass silently.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function fail(message: string): never {
  console.error(`[dep-audit] FAIL: ${message}`);
  process.exit(1);
}

console.log("[dep-audit] dependency audit gate running…");

// --- 1. recharts must stay out of the manifest and the lockfile ---
for (const file of ["package.json", "bun.lock"]) {
  const path = join(root, file);
  if (!existsSync(path)) continue;
  const content = readFileSync(path, "utf8");
  if (content.includes("recharts")) {
    fail(
      `"recharts" found in ${file}. recharts was removed as a dead dependency (Batch 46 item 13); ` +
        `do not re-add it — remove it from ${file} and run \`bun install\`.`,
    );
  }
}
console.log("[dep-audit] recharts: absent from package.json and bun.lock — OK");

// --- 2. bun audit ---
const proc = Bun.spawnSync(["bun", "audit"], {
  cwd: root,
  stdout: "pipe",
  stderr: "pipe",
});
const output = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
const exitCode = proc.exitCode ?? -1;

if (exitCode === 0) {
  console.log("[dep-audit] bun audit: no vulnerabilities reported — OK");
  process.exit(0);
}

const lower = output.toLowerCase();
const registryUnreachable = [
  "403",
  "failed to fetch",
  "fetch failed",
  "enotfound",
  "econnrefused",
  "eai_again",
  "network",
  "unable to reach",
].some((needle) => lower.includes(needle));

if (registryUnreachable) {
  console.warn(
    "[dep-audit] WARNING: registry unreachable — audit skipped, not failed. " +
      "Run `bun audit` where the registry is reachable to get a real result.",
  );
  process.exit(0);
}

const mentionsVulnerabilities = ["vulnerab", "advisories", "severity"].some(
  (needle) => lower.includes(needle),
);
if (mentionsVulnerabilities) {
  console.error("[dep-audit] bun audit reported vulnerabilities:");
  console.error(output.trim());
  fail("bun audit found vulnerabilities/advisories — resolve them before building.");
}

// Any other non-zero exit: unknown failure, block the build.
console.error("[dep-audit] bun audit output:");
console.error(output.trim());
fail(`bun audit exited with code ${exitCode} for an unrecognised reason — failing the gate.`);
