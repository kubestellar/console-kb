#!/usr/bin/env node
// Duplication ratchet: runs jscpd with .jscpd.json and fails only when the
// clone count grows past the committed baseline (jscpd-baseline.json).
// Existing debt never fails the gate; a PR that lowers duplication should
// lower the baseline in the same PR.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from './lib/logger.mjs';
import { appendStepSummaryTable } from './lib/step-summary-table.mjs';

const log = createLogger('jscpd-ratchet');

/**
 * Exact-version pin (kubestellar/console#25319 ruling, the console-kb
 * instance): `npx --yes jscpd` resolves whatever the registry serves as
 * latest at run time and executes it inside the scripts-tests.yml
 * duplication-check job, and jscpd is absent from
 * scripts/package-lock.json, so nothing else constrains the version.
 * Pinning keeps both the supply chain and the clone-count verdict
 * reproducible against the committed jscpd-baseline.json. The same pin
 * already landed on the siblings: console Makefile JSCPD_VERSION :=
 * 5.4.3 (#25375), console-marketplace 5.4.3 (#1085), homebrew-tap
 * 5.4.2. Bump deliberately, re-checking the baseline in the same PR.
 * The pin test in scripts/__tests__/jscpd-ratchet.pin.test.mjs holds
 * this form.
 */
export const JSCPD_VERSION = '5.4.3';

/**
 * Classifies a measured clone count against the committed baseline. Pure and
 * exported so the behavior tests can drive the three-way classification
 * in-process: this script's body runs only as a spawned CLI (the same v8
 * limitation jscpd-ratchet.cli.test.mjs already documents), and the exported
 * seam keeps the classification under direct coverage (#4023).
 */
export function classifyRatchet(clones, baselineClones) {
  if (clones > baselineClones) return 'regression';
  if (clones < baselineClones) return 'ratchet-down';
  return 'pass';
}

/**
 * The ordered (label, value) rows for the step-summary table. Exported for
 * the same reason as classifyRatchet.
 */
export function summaryTableRows(clones, baselineClones, status) {
  return [
    ['Clones found', clones],
    ['Baseline', baselineClones],
    ['Status', status],
  ];
}

// The ratchet body runs only when this file is invoked as a script
// (`node jscpd-ratchet.mjs` from the scripts-tests.yml duplication-check
// job and `npm run duplication-check`). The same import.meta.url guard
// scan-pr.mjs, check-burst-tracker-closes.mjs and
// score-and-merge-mission-prs.mjs already carry is load-bearing here:
// __tests__/jscpd-ratchet.cli.test.mjs imports this module for
// classifyRatchet/summaryTableRows/JSCPD_VERSION, and before the guard
// that import executed the whole CLI inside the vitest worker - reading
// scripts/jscpd-baseline.json from the worker's cwd, shelling out to the
// REAL npx jscpd over scripts/ (no stub on the import-time PATH), and
// calling process.exit(1) when the merged tree carried one clone above
// the baseline. That killed the whole suite as a "Failed Suites" error
// on PR runs whose tree was mid-ratchet (run 50277592191, 2026-12-18:
// 6 clones > baseline 5 from the #4325 merge; the exit fired at the
// import, before any of the file's own tests ran).
//
// runCli() is the exported seam the in-process suite drives (issue
// #4149's per-file floor pattern): v8 coverage does not attribute a
// spawned subprocess's execution to the file under test, so the wiring
// that turns a clone count into an exit code - the exact code the
// duplication-check job runs - is covered in-process through this seam,
// while the spawn suite keeps the real-argv and npx-stub contracts.
// Same shape as check-exec-sites-ledger.mjs's runCli.
export function runCli({
  cwd = process.cwd(),
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  spawn = spawnSync,
  mkdtemp = mkdtempSync,
  rm = rmSync,
  read = readFileSync,
} = {}) {
  // The step-summary table rides the same injected env so a caller with
  // no GITHUB_STEP_SUMMARY (and the in-process suite) writes nothing,
  // exactly as the spawned CLI behaves locally.
  const baselinePath = join(cwd, 'jscpd-baseline.json');
  const baseline = JSON.parse(read(baselinePath, 'utf8'));
  const outDir = mkdtemp(join(tmpdir(), 'jscpd-'));

  try {
    const run = spawn(
      'npx',
      ['--yes', `jscpd@${JSCPD_VERSION}`, '--config', join(cwd, '.jscpd.json'), '--reporters', 'console,json', '--output', outDir],
      { stdio: 'inherit', env },
    );
    if (run.error) throw run.error;

    const report = JSON.parse(read(join(outDir, 'jscpd-report.json'), 'utf8'));
    const clones = report.statistics.total.clones;

    stdout(`\njscpd ratchet: ${clones} clone(s) found, baseline ${baseline.clones}`);

    // Structured record + step-summary table on every path (fail included), so
    // a green run shows "at baseline N" in the job summary and a silently
    // skipped run is distinguishable from a passing one (#4023). Same
    // convention as validate-schema.mjs / build-index.mjs.
    const status = classifyRatchet(clones, baseline.clones);
    logger.summary('jscpd-ratchet-summary', { level: status === 'regression' ? 'error' : 'info', clones, baseline: baseline.clones, status });
    appendStepSummaryTable('jscpd Ratchet', summaryTableRows(clones, baseline.clones, status), { env, appendFile });

    if (clones > baseline.clones) {
      stderr(`::error::Duplication increased: ${clones} clones > baseline ${baseline.clones}. Remove the new duplication (see clones above).`);
      return 1;
    }
    if (clones < baseline.clones) {
      stdout(`::notice::Duplication decreased; lower "clones" in jscpd-baseline.json to ${clones} in this PR to ratchet.`);
    }
    return 0;
  } finally {
    rm(outDir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runCli());
}
