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

const baselinePath = 'jscpd-baseline.json';
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const outDir = mkdtempSync(join(tmpdir(), 'jscpd-'));

try {
  const run = spawnSync(
    'npx',
    ['--yes', `jscpd@${JSCPD_VERSION}`, '--config', '.jscpd.json', '--reporters', 'console,json', '--output', outDir],
    { stdio: 'inherit' },
  );
  if (run.error) throw run.error;

  const report = JSON.parse(readFileSync(join(outDir, 'jscpd-report.json'), 'utf8'));
  const clones = report.statistics.total.clones;

  console.log(`\njscpd ratchet: ${clones} clone(s) found, baseline ${baseline.clones}`);

  // Structured record + step-summary table on every path (fail included), so
  // a green run shows "at baseline N" in the job summary and a silently
  // skipped run is distinguishable from a passing one (#4023). Same
  // convention as validate-schema.mjs / build-index.mjs.
  const status = classifyRatchet(clones, baseline.clones);
  log.summary('jscpd-ratchet-summary', { level: status === 'regression' ? 'error' : 'info', clones, baseline: baseline.clones, status });
  appendStepSummaryTable('jscpd Ratchet', summaryTableRows(clones, baseline.clones, status), { appendFile: appendFileSync });

  if (clones > baseline.clones) {
    console.error(`::error::Duplication increased: ${clones} clones > baseline ${baseline.clones}. Remove the new duplication (see clones above).`);
    process.exit(1);
  }
  if (clones < baseline.clones) {
    console.log(`::notice::Duplication decreased; lower "clones" in ${baselinePath} to ${clones} in this PR to ratchet.`);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
