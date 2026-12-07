#!/usr/bin/env node
/**
 * Fails CI when a Vitest run skipped anything, or when its JSON report is
 * missing or empty.
 *
 * Why this exists: the integration suites under `tests/` boot a real database
 * and guard themselves with `describe.skipIf(!isPrismaClientGenerated())`, so a
 * checkout without a generated Prisma client reports "56 skipped" instead of
 * "56 failed". That is friendly for local work and dangerous for CI — the run
 * would still be green while proving nothing. This script turns that specific
 * silent pass into a loud failure, and it also catches the duller accidents
 * (reporter flag renamed, output path moved, a whole directory stopped being
 * collected) which would otherwise look like a fast, successful test run.
 *
 * Usage: node scripts/ci/check-test-results.mjs <vitest-json-report>
 */

import { readFile } from "node:fs/promises";
import process from "node:process";

/** Below this many collected tests the run is treated as broken, not small. */
const MINIMUM_EXPECTED_TESTS = 100;

const file = process.argv[2];
if (!file) {
  console.error("check-test-results: pass the path to the Vitest JSON report.");
  process.exit(2);
}

let report;
try {
  report = JSON.parse(await readFile(file, "utf8"));
} catch (error) {
  console.error(`check-test-results: could not read ${file} as JSON.`);
  console.error(`  ${error instanceof Error ? error.message : String(error)}`);
  console.error("  Did the `--reporter=json --outputFile.json=...` flags change?");
  process.exit(1);
}

const total = Number(report.numTotalTests ?? 0);
const passed = Number(report.numPassedTests ?? 0);
const failed = Number(report.numFailedTests ?? 0);
const pending = Number(report.numPendingTests ?? 0);
const todo = Number(report.numTodoTests ?? 0);
const suitesTotal = Number(report.numTotalTestSuites ?? 0);
const skipped = pending + todo;

console.log(`check-test-results: ${suitesTotal} suites, ${total} tests — ${passed} passed, ${failed} failed, ${skipped} skipped.`);

const problems = [];

if (total < MINIMUM_EXPECTED_TESTS) {
  problems.push(
    `only ${total} tests were collected, expected at least ${MINIMUM_EXPECTED_TESTS}. ` +
      "Something stopped being picked up — check `include` in vitest.config.mts and the report path in the workflow.",
  );
}

if (skipped > 0) {
  const suites = (report.testResults ?? [])
    .filter((suite) => (suite.assertionResults ?? []).some((test) => test.status === "pending" || test.status === "todo"))
    .map((suite) => suite.name);
  problems.push(
    `${skipped} test${skipped === 1 ? "" : "s"} were skipped.` +
      (suites.length ? ` In: ${suites.join(", ")}.` : "") +
      " In CI a skipped test means an unmet prerequisite — most likely `npx prisma generate` did not run or did not succeed. " +
      "Fix the prerequisite; do not silence this check.",
  );
}

if (failed > 0) {
  problems.push(`${failed} test${failed === 1 ? "" : "s"} failed. See the Vitest output above.`);
}

if (report.success === false && problems.length === 0) {
  problems.push("Vitest reported the run as unsuccessful without a matching count; see its output above.");
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-test-results: FAIL — ${problem}`);
  process.exit(1);
}

console.log("check-test-results: OK — every collected test ran and passed.");
