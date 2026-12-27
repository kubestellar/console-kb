import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLI_ENTRY_FLOORS,
  perFileFloorBreaches,
  buildSummary,
  buildStepSummaryMarkdown,
} from '../lib/ci-test-summary.mjs';
import { listCliEntryPoints, readMeasuredStatements } from '../ci-test-summary.mjs';

/**
 * cli-entry-coverage-floor.test.mjs
 *
 * Unit half of the per-file statement-coverage gate for the CLI
 * entry-point scripts — option B of the gate proposal in issue #4149
 * (approved by the owner delegate 2026-12-10; 13th instance of the
 * #3398 spawn-only class, latest #4148).
 *
 * The class: v8 coverage does not attribute a spawned child process's
 * execution to the file under test, so a CLI mode whose only suite
 * spawns the script (`spawnSync(process.execPath, [SCRIPT, mode])`)
 * measures as uncovered even while the suite stays green. The
 * aggregate thresholds in `vitest.config.mjs` absorb one file's drop
 * when the rest of the tree climbs — the #4148 shape: PR #4128 drove
 * workflow-failure-notify.mjs's alert-canary modes in-process, then
 * PR #4136 landed two new modes spawn-only in the same file the very
 * next day, dropping it to 66.66% with nothing failing.
 *
 * The gate itself runs in ci-test-summary.mjs's main(), AFTER vitest
 * exits: v8 writes coverage/coverage-summary.json at run end, so no
 * in-run suite can read its own run's numbers (a suite that tried
 * would silently read a stale file or none — the "gate wired where
 * the class cannot reach it" trap this repository has hit before).
 * This suite pins the gate's three moving parts instead:
 *
 *   1. the detector (perFileFloorBreaches): both arms — below-floor
 *      and un-enumerated — through its injectable seam, with the
 *      #4148 shape as the red-first fixture;
 *   2. the enumeration (CLI_ENTRY_FLOORS vs the tree): the floor
 *      table names exactly the top-level scripts/*.mjs files, so a
 *      new CLI script cannot land un-enumerated and a deleted one
 *      leaves a stale entry that fails until the table is pruned;
 *   3. the readers (readMeasuredStatements/listCliEntryPoints): the
 *      path stripping and the config-file exclusion, against scratch
 *      fixtures.
 *
 * The floors are a ratchet: they move up (with the provenance comment
 * in lib/ci-test-summary.mjs) when a suite lands, never down. There is
 * deliberately no per-file ceiling — a file climbing above its floor
 * is the ratchet working.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = join(__dirname, '..');


// A green vitest report fixture for the record-field tests below.
const GREEN_REPORT = {
  numTotalTests: 10,
  numPassedTests: 10,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  startTime: Date.now(),
};

describe('perFileFloorBreaches — the #4149 detector', { timeout: 30_000 }, () => {
  it('returns empty lists when every enumerated file is at or above its floor', () => {
    const measured = {
      'workflow-failure-notify.mjs': 81.13,
      'scanner.mjs': 0,
    };
    const floors = { 'workflow-failure-notify.mjs': 79.13, 'scanner.mjs': 0 };
    expect(perFileFloorBreaches(measured, floors)).toEqual({
      below: [],
      unenumerated: [],
    });
  });

  it('names a file that dropped below its floor (the #4148 shape)', () => {
    // PR #4136 landed two patrol-canary modes spawn-only in
    // workflow-failure-notify.mjs and the file read 66.66% statements.
    // With the floor pinned at 79.13 (measured 81.13 minus ~2 points
    // slack), that PR fails its own CI instead of re-opening the gap.
    const measured = { 'workflow-failure-notify.mjs': 66.66 };
    const floors = { 'workflow-failure-notify.mjs': 79.13 };
    expect(perFileFloorBreaches(measured, floors)).toEqual({
      below: ['workflow-failure-notify.mjs'],
      unenumerated: [],
    });
  });

  it('treats a measurement exactly at the floor as not below (boundary)', () => {
    // The floor is the allowed minimum: 79.13 against 79.13 passes, the
    // same boundary discipline belowThresholdMetrics follows with `<`.
    const floors = { 'scan-pr.mjs': 79.96 };
    expect(perFileFloorBreaches({ 'scan-pr.mjs': 79.96 }, floors).below).toEqual([]);
    expect(perFileFloorBreaches({ 'scan-pr.mjs': 79.959 }, floors).below).toEqual([
      'scan-pr.mjs',
    ]);
  });

  it('treats an enumerated file with no measurement as a breach', () => {
    // In CI the collector always runs and the coverage include measures
    // every top-level .mjs, so a missing entry means the file stopped
    // being measured (a config regression) — the gate names it rather
    // than absorbing it.
    const floors = { 'mission-executor.mjs': 94.82 };
    expect(perFileFloorBreaches({}, floors).below).toEqual(['mission-executor.mjs']);
  });

  it('names a tree file the floor table does not enumerate (the closed set)', () => {
    // Without this arm a new CLI script lands with no floor and the
    // gate is silent about it forever — the "gap re-opens with every
    // new mode" shape the proposal exists to close.
    const measured = { 'known-old.mjs': 100 };
    const floors = { 'known-old.mjs': 98 };
    const breaches = perFileFloorBreaches(measured, floors, [
      'known-old.mjs',
      'brand-new-cli.mjs',
    ]);
    expect(breaches).toEqual({ below: [], unenumerated: ['brand-new-cli.mjs'] });
  });

  it('skips the un-enumerated arm when the tree list is absent', () => {
    // A caller that cannot read the tree cannot judge enumeration;
    // the detector does not guess (the same absence rule the
    // aggregate readers follow).
    const floors = { 'known-old.mjs': 98 };
    expect(perFileFloorBreaches({ 'known-old.mjs': 100 }, floors)).toEqual({
      below: [],
      unenumerated: [],
    });
  });

  it('returns null-shaped empty lists when the collector did not run (local runs)', () => {
    // readMeasuredStatements returns null then; absence is not drift.
    expect(perFileFloorBreaches(null)).toEqual({ below: [], unenumerated: [] });
  });

  it('sorts both breach lists for stable records', () => {
    const floors = { 'b.mjs': 90, 'a.mjs': 90, 'c.mjs': 90 };
    const breaches = perFileFloorBreaches(
      { 'c.mjs': 10, 'b.mjs': 10, 'a.mjs': 10 },
      floors,
      ['a.mjs', 'b.mjs', 'c.mjs', 'zz.mjs'],
    );
    expect(breaches.below).toEqual(['a.mjs', 'b.mjs', 'c.mjs']);
    expect(breaches.unenumerated).toEqual(['zz.mjs']);
  });
});

describe('CLI_ENTRY_FLOORS vs the tree — the enumeration half (issue #4149)', { timeout: 30_000 }, () => {
  it('names exactly the top-level CLI entry points the tree carries', () => {
    // listCliEntryPoints derives the set from scripts/ (source-driven,
    // the ruling shape the readme-runbook-table drift test follows):
    // every top-level .mjs except the config files the coverage
    // include itself excludes. A new CLI script fails here until its
    // floor lands in the same PR; a deleted script leaves a stale
    // entry that fails here until the table is pruned.
    expect(Object.keys(CLI_ENTRY_FLOORS).sort()).toEqual(
      listCliEntryPoints(SCRIPTS_DIR),
    );
  });

  it('matches a plain readdirSync of the same directory (reader sanity)', () => {
    // Guards listCliEntryPoints' filter against a future edit that
    // stops it reading the real directory (an hardcoded list would
    // pass the test above forever).
    const plain = readdirSync(SCRIPTS_DIR)
      .filter((n) => n.endsWith('.mjs') && !/\.config\./.test(n))
      .sort();
    expect(listCliEntryPoints(SCRIPTS_DIR)).toEqual(plain);
  });

  it('every floor is a finite number at or above zero', () => {
    for (const [name, floor] of Object.entries(CLI_ENTRY_FLOORS)) {
      expect(Number.isFinite(floor), name).toBe(true);
      expect(floor, name).toBeGreaterThanOrEqual(0);
      expect(floor, name).toBeLessThanOrEqual(100);
    }
  });
});

describe('readMeasuredStatements — the json-summary reader', { timeout: 30_000 }, () => {
  it('strips the absolute prefix so keys match the floor table', () => {
    // The reporter keys files absolutely (the runner's work dir); the
    // floors key them scripts/-relative. readMeasuredStatements must
    // bridge the two or every file reads as un-measured and the gate
    // fails on a clean tree.
    const summary = {
      total: { statements: { pct: 94.11 } },
      '/home/runner/work/console-kb/console-kb/scripts/scan-pr.mjs': {
        statements: { pct: 81.96 },
      },
      '/home/runner/work/console-kb/console-kb/scripts/lib/logger.mjs': {
        statements: { pct: 100 } },
    };
    const readFile = () => JSON.stringify(summary);
    expect(readMeasuredStatements('ignored-when-readFile-injected', readFile)).toEqual({
      'scan-pr.mjs': 81.96,
      'lib/logger.mjs': 100,
    });
  });

  it('keeps keys with no scripts/ segment as-is rather than dropping them', () => {
    const summary = {
      'relative-only.mjs': { statements: { pct: 50 } },
    };
    const readFile = () => JSON.stringify(summary);
    expect(readMeasuredStatements('x', readFile)).toEqual({ 'relative-only.mjs': 50 });
  });

  it('skips non-numeric and missing statement entries', () => {
    const summary = {
      total: { statements: { pct: 1 } },
      'a.mjs': { statements: { pct: 'not-a-number' } },
      'b.mjs': { lines: { pct: 90 } },
      'c.mjs': { statements: { pct: null } },
      'd.mjs': { statements: { pct: 12.5 } },
    };
    const readFile = () => JSON.stringify(summary);
    expect(readMeasuredStatements('x', readFile)).toEqual({ 'd.mjs': 12.5 });
  });

  it('returns null when the file is missing or malformed (absence is not drift)', () => {
    const missing = () => {
      throw new Error('ENOENT');
    };
    expect(readMeasuredStatements('x', missing)).toBeNull();
    const malformed = () => '{ not json';
    expect(readMeasuredStatements('x', malformed)).toBeNull();
  });
});

describe('listCliEntryPoints — the tree reader', { timeout: 30_000 }, () => {
  it('excludes config files the coverage include excludes', () => {
    // vitest.config.mjs is a top-level .mjs file but the coverage
    // include's .config. exclusion keeps it out of the measurement,
    // so it must stay out of the enumeration too or the gate fails a
    // clean tree.
    expect(listCliEntryPoints(SCRIPTS_DIR)).not.toContain('vitest.config.mjs');
  });

  it('returns a sorted list ending in .mjs only', () => {
    const entries = listCliEntryPoints(SCRIPTS_DIR);
    expect(entries.length).toBeGreaterThan(0);
    for (const name of entries) {
      expect(name.endsWith('.mjs')).toBe(true);
    }
    expect([...entries].sort()).toEqual(entries);
  });
});

describe('the per-file breach record fields and step-summary marker (issue #4149)', { timeout: 30_000 }, () => {
  // The record line's logger sanitization drops arrays (the same
  // reason coverage_below's array never reaches the JSON line), so
  // the wrapper folds the names into one capped joined string plus
  // two counts; the step summary renders the full row. These pins
  // hold that contract so a below-floor PR's failure names its file
  // everywhere a triaging maintainer looks.
  it('buildStepSummaryMarkdown names a below-floor file with the fix instruction', () => {
    const summary = buildSummary(GREEN_REPORT, 0);
    summary.per_file_below_count = 1;
    summary.per_file_unenumerated_count = 0;
    summary.per_file_breaches = 'workflow-failure-notify.mjs';
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).toContain('| Per-file floor breaches | 1 — workflow-failure-notify.mjs');
    expect(markdown).toContain('issue #4149');
  });

  it('buildStepSummaryMarkdown names an un-enumerated file with the add-a-floor instruction', () => {
    const summary = buildSummary(GREEN_REPORT, 0);
    summary.per_file_below_count = 0;
    summary.per_file_unenumerated_count = 1;
    summary.per_file_breaches = 'brand-new-cli.mjs';
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).toContain('1 un-enumerated — brand-new-cli.mjs');
    expect(markdown).toContain('add its floor to CLI_ENTRY_FLOORS');
  });

  it('renders no per-file row when the gate is clean', () => {
    const summary = buildSummary(GREEN_REPORT, 0);
    expect(buildStepSummaryMarkdown(summary)).not.toContain('Per-file floor breaches');
  });
});
