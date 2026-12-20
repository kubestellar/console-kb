#!/usr/bin/env node
/**
 * slo-prose-refresh.mjs
 *
 * Thin CLI for the generated-count prose refresh (issue #4363): reads
 * fixes/index.json, counts the generated missions, and rewrites the
 * one `<N> generated ones` number in docs/slo.md when it lags the
 * index. The pure half (count, format, splice) lives in
 * scripts/lib/slo-prose-refresh.mjs.
 *
 * Idempotent by construction: when the prose already quotes the
 * index's count the script writes nothing and exits 0 (so a workflow
 * step can run it on every auto-index commit without producing
 * timestamp-churn diffs); when the anchor sentence is absent the
 * script writes nothing and exits 0 (a reworded doc is the drift
 * pin's class to catch, not this tool's to paper over). Only a real
 * lag produces a write.
 *
 * This is the pushable script half of the split: the workflow half
 * is one line in build-index.yml's commit step (`git add` gains
 * docs/slo.md beside fixes/index.json, and this script runs between
 * `node scripts/build-index.mjs` and the commit), carried as
 * Prevention spec 20 in the scheduled-workflow-failure runbook; it
 * needs a workflows-capable lane, which this repository's App-tier
 * automation does not hold. Until that lane lands the step, the
 * refresh is runnable by hand from any checkout:
 *
 *   node scripts/slo-prose-refresh.mjs
 *
 * Env contract:
 *   INDEX_PATH - optional: override the index file read (tests;
 *                default `<repoRoot>/fixes/index.json`)
 *   SLO_PATH   - optional: override the doc file rewritten (tests;
 *                default `<repoRoot>/docs/slo.md`)
 *
 * Exit status: 0 on 'current' and 'absent' (nothing to do is not a
 * failure), 0 on 'updated' (the write itself succeeded), 1 on an
 * unreadable input file (a missing index or doc is a caller bug the
 * step must not silently absorb). Emits one bounded
 * `slo-prose-refresh-summary` JSON line on stdout via the shared
 * logger so the run's Actions log carries a machine-readable record
 * of what the refresh did.
 *
 * No network, no subprocess, no external data flow: filesystem
 * read/write of two repository files only.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createLogger } from './lib/logger.mjs'
import {
  countGeneratedMissions,
  formatGeneratedCount,
  refreshGeneratedCount,
} from './lib/slo-prose-refresh.mjs'

const log = createLogger('slo-prose-refresh')

// The repository root: this script is invoked from the repository
// root (CONTRIBUTING's convention) or scripts/, and resolves both
// input paths against the repo, not the caller's cwd.
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const DEFAULT_INDEX_PATH = join(REPO_ROOT, 'fixes', 'index.json')
const DEFAULT_SLO_PATH = join(REPO_ROOT, 'docs', 'slo.md')

/**
 * Testable entry point. Every dependency is injectable so the
 * in-process suite (scripts/__tests__/slo-prose-refresh.test.mjs)
 * drives the CLI path the v8 coverage gate measures (#3398/#4149):
 * v8 attributes no spawned-subprocess coverage to the file under
 * test. The POSIX exit code is the return value, never
 * process.exit.
 *
 * @param {object} [deps] - injectable seams
 * @param {object} [deps.env] - environment (INDEX_PATH, SLO_PATH)
 * @param {(p: string) => string} [deps.readFile] - UTF-8 file read
 * @param {(p: string, c: string) => void} [deps.writeFile] - file write
 * @param {(event: string, fields: object) => void} [deps.logger]
 * @param {string} [deps.repoRoot] - base the defaults resolve against
 * @returns {number} POSIX exit code
 */
export function runCli({
  env = process.env,
  readFile = (p) => readFileSync(p, 'utf8'),
  writeFile = writeFileSync,
  logger = log,
  repoRoot = REPO_ROOT,
} = {}) {
  const indexPath = env.INDEX_PATH || join(repoRoot, 'fixes', 'index.json')
  const sloPath = env.SLO_PATH || join(repoRoot, 'docs', 'slo.md')

  let indexRaw
  let sloText
  try {
    indexRaw = readFile(indexPath)
    sloText = readFile(sloPath)
  } catch (err) {
    logger.summary('slo-prose-refresh-summary', {
      level: 'error',
      status: 'input_error',
      error_message: err?.message ?? 'unreadable input',
      index_path: indexPath,
      slo_path: sloPath,
    })
    return 1
  }

  let index
  try {
    index = JSON.parse(indexRaw)
  } catch (err) {
    logger.summary('slo-prose-refresh-summary', {
      level: 'error',
      status: 'input_error',
      error_message: `index is not valid JSON: ${err?.message ?? 'parse error'}`,
      index_path: indexPath,
      slo_path: sloPath,
    })
    return 1
  }

  const generated = countGeneratedMissions(index)
  const { outcome, text, from, to } = refreshGeneratedCount(
    sloText,
    generated,
  )

  if (outcome === 'updated') {
    writeFile(sloPath, text, 'utf8')
  }

  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('slo-prose-refresh-summary', {
    level: 'info',
    status: outcome,
    generated,
    generated_formatted: formatGeneratedCount(generated),
    from: from ?? '',
    to: to ?? '',
    slo_path: sloPath,
    wrote: outcome === 'updated',
  })

  return 0
}

// Script-invocation guard: runCli() runs only when this file is the
// node entry point, never on import (the same guard shape the
// sibling summary CLIs carry).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
