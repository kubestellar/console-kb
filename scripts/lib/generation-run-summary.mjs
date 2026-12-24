/**
 * Shared CI-observability emission for the LLM mission-generator scripts.
 *
 * generate-cncf-install-missions.mjs and generate-platform-missions.mjs
 * ended their runs with free-text console.log output and a Markdown
 * report file only — no `log.summary()` structured line and no
 * $GITHUB_STEP_SUMMARY table, the gap class console-kb#3978/#3998 closed
 * for the other CI-invoked scripts that report script outcomes
 * (validate-schema, scan-pr, build-index, generate-cncf-missions,
 * jscpd-ratchet, check-exec-sites-ledger, ci-test-summary). Two
 * workflow-invoked scripts still emit no such record — mission-executor.mjs
 * (writes a mission-execution-report.json the workflow parses instead) and
 * workflow-failure-notify.mjs (its whole output is the rendered body it
 * prints) — so the premise "every CI-invoked script has a structured
 * summary" still excepts those. A weekly run's published/draft/rejected
 * counts were readable only by opening the raw job log.
 *
 * The two scripts' run records differ in field names but share the
 * exact same shape: a batch index, a set of outcome counters, an
 * average score, and a level rule ("any run error marks the line
 * error"). Building the record + table + emission twice would have
 * grown scripts/' jscpd clone count past the committed baseline
 * (jscpd-baseline.json: 5), which the ratchet in
 * scripts-tests.yml/duplication-check fails on — so the shared
 * emission lives here, parameterized per generator, in the same
 * lib/*.mjs slot the repo already uses for shared generator policy
 * (mission-sanitizer.mjs, mission-file.mjs, batch-env.mjs).
 */

import { appendStepSummaryTable } from './step-summary-table.mjs'
import { appendFileSync } from 'node:fs'

/**
 * The single home of each generator's summary-table row spec: the
 * (record key, table label) pairs, in table order. render-ci-step-
 * summary.mjs's KNOWN_EVENTS registry consumes the same arrays for its
 * `fields` lists, so the job-summary table a workflow renders from a
 * tee'd log and the table appendGenerationSummaryTable appends
 * in-process can never drift apart — one shape, one home (the
 * alternative — a hand-copied field list per consumer — was exactly
 * the clone the jscpd ratchet caught when this emission was first
 * added).
 */
export const INSTALL_GENERATION_SUMMARY_ROWS = [
  ['batchIndex', 'Batch'],
  ['published', 'Published'],
  ['drafts', 'Drafts'],
  ['rejected', 'Rejected'],
  ['skipped', 'Skipped'],
  ['errors', 'Errors'],
  ['avgScore', 'Average score'],
]

export const PLATFORM_GENERATION_SUMMARY_ROWS = [
  ['batchIndex', 'Batch'],
  ['platformsProcessed', 'Platforms processed'],
  ['published', 'Published'],
  ['drafted', 'Drafted'],
  ['rejected', 'Rejected'],
  ['skipped', 'Skipped'],
  ['failed', 'Failed'],
  ['avgScore', 'Average score'],
]

/**
 * The original CNCF mission generator's row spec
 * (`cncf-mission-generation-summary`, issue #4450): the same
 * (record key, table label) shape as the two sibling generators, so
 * the table generate-cncf-missions.mjs appends in-process and the
 * renderer's KNOWN_EVENTS `fields` list (which moved onto this
 * constant in the same change) can never drift apart. The record has
 * no avgScore and no verdict split - it counts generated/skipped/
 * errors over the projects processed - so the row set is its own,
 * not a copy of a sibling's.
 */
export const CNCF_MISSION_GENERATION_SUMMARY_ROWS = [
  ['batchIndex', 'Batch'],
  ['projectsProcessed', 'Projects processed'],
  ['generated', 'Mission PRs created'],
  ['skipped', 'Skipped'],
  ['errors', 'Errors'],
  ['durationMs', 'Duration (ms)'],
]

/**
 * Normalizes a run's outcome counters into the bounded summary record
 * both generators emit on stdout as one JSON line via
 * `lib/logger.mjs`'s `summary()`.
 *
 * `counters` names the record keys and how each is read from the run's
 * own bookkeeping: the install generator reads count fields off its
 * `report` object, the platform generator tallies verdicts off its
 * `results` array. Every value in the produced record is a primitive —
 * no project or platform names, no per-item scores or issue strings —
 * keeping log cardinality bounded.
 *
 * @param {object} spec
 * @param {string} spec.event - the summary event name (registered in
 *   render-ci-step-summary.mjs's KNOWN_EVENTS).
 * @param {Record<string, string>} spec.counters - map of record key ->
 *   count field on the run report or verdict name on the results array.
 * @param {string[]} spec.errorCounters - record keys that mark the run
 *   'error' when > 0 (the level rule; all other counters are
 *   quality-gate outcomes, not run failures).
 * @param {(key: string) => number} spec.readCount - returns the count
 *   for a counter key from the run's own bookkeeping.
 * @returns {Record<string, string|number>} the bounded summary record
 */
function buildCountersRecord({ event, counters, errorCounters, readCount }) {
  const record = { event, level: 'info' }
  let errored = false
  for (const key of Object.keys(counters)) {
    const value = readCount(key)
    record[key] = value
    if (errorCounters.includes(key) && value > 0) errored = true
  }
  if (errored) record.level = 'error'
  return record
}

/**
 * Builds the install generator's summary record
 * (`cncf-install-generation-summary`) from `main()`'s run report.
 * Pure and exported so tests pin the shape without driving `main()`
 * (which performs network I/O against the LLM proxy and GitHub).
 *
 * @param {object} report - main()'s run report
 * @param {number|null} batchIndex - BATCH_INDEX (null when unbatched)
 * @returns {Record<string, string|number>}
 */
export function buildInstallGenerationSummaryRecord(report, batchIndex) {
  const counters = {
    published: 'published',
    drafts: 'drafts',
    rejected: 'rejected',
    skipped: 'skipped',
    errors: 'errors',
  }
  const record = buildCountersRecord({
    event: 'cncf-install-generation-summary',
    counters,
    errorCounters: ['errors'],
    readCount: (key) => report[counters[key]] ?? 0,
  })
  record.batchIndex = batchIndex ?? -1
  record.avgScore = Number((report.avgScore ?? 0).toFixed(1))
  return record
}

/**
 * Builds the platform generator's summary record
 * (`platform-install-generation-summary`) from `main()`'s per-platform
 * results array. Pure and exported for the same reason.
 *
 * @param {Array<{ verdict: string, score: number }>} results - main()'s per-platform results
 * @param {number|null} batchIndex - BATCH_INDEX (null when unbatched)
 * @returns {Record<string, string|number>}
 */
export function buildPlatformGenerationSummaryRecord(results, batchIndex) {
  const counterKeys = [
    'published',
    'drafted',
    'rejected',
    'skipped',
    'failed',
  ]
  const verdictForKey = {
    published: 'pass',
    drafted: 'draft',
    rejected: 'rejected',
    skipped: 'skipped',
    failed: 'failed',
  }
  const record = buildCountersRecord({
    event: 'platform-install-generation-summary',
    counters: Object.fromEntries(counterKeys.map(k => [k, k])),
    errorCounters: ['failed'],
    readCount: (key) => results.filter(r => r.verdict === verdictForKey[key]).length,
  })
  record.batchIndex = batchIndex ?? -1
  record.platformsProcessed = results.length
  const scored = results.filter(r => typeof r.score === 'number' && r.score > 0)
  record.avgScore = scored.length > 0
    ? Number((scored.reduce((a, r) => a + r.score, 0) / scored.length).toFixed(1))
    : 0
  return record
}

/**
 * Appends the generator's step-summary table to
 * `$GITHUB_STEP_SUMMARY`, when set. No-op otherwise (local runs,
 * unit tests that don't set the var). The JSON summary line is NOT
 * emitted here: each generator keeps its own literal-string summary()
 * call at its emit site (the check-exec-sites-ledger.mjs convention)
 * so the registry-drift scanner in
 * __tests__/render-ci-step-summary-registry-drift.test.mjs keeps
 * finding the event.
 *
 * @param {object} spec
 * @param {string} spec.title - step-summary table heading
 * @param {Array<[string, string]>} spec.rows - (record key, table label)
 *   pairs, in table order (INSTALL_GENERATION_SUMMARY_ROWS /
 *   PLATFORM_GENERATION_SUMMARY_ROWS)
 * @param {Record<string, string|number>} spec.record - the record from
 *   {@link buildInstallGenerationSummaryRecord} or
 *   {@link buildPlatformGenerationSummaryRecord}
 */
export function appendGenerationSummaryTable({ title, rows, record }) {
  appendStepSummaryTable(
    title,
    rows.map(([key, label]) => [label, record[key]]),
    { appendFile: appendFileSync },
  )
}
