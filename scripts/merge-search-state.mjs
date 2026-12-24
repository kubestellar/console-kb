#!/usr/bin/env node
/**
 * CLI entry point for the "Merge search state files" step of
 * .github/workflows/cncf-mission-gen.yml (see kubestellar/console-kb#3197).
 *
 * Reads search-state.json (if present) plus any per-batch
 * search-state-<N>.json files in the current directory, deep-merges them
 * by project/source, and writes the result back to search-state.json.
 *
 * All I/O lives here; the merge algorithm itself is in
 * lib/search-state-merge.mjs so it can be unit-tested directly.
 *
 * Every run also emits one bounded `search-state-merge-summary` JSON line
 * on stdout through lib/logger.mjs's `summary()` helper (status,
 * base_projects, batch_files, batch_parse_failures, merged_projects) and
 * mirrors it into `$GITHUB_STEP_SUMMARY` as a table when that variable is
 * set - the convention every sibling workflow-invoked script already
 * carries (validate-schema, scan-pr, the generators, the patrol; see
 * lib/generation-run-summary.mjs's inventory). Before this record the
 * step's whole output was the free-text `Merged search state: N projects`
 * line, so the per-batch parse-failure count died unaggregated and the
 * corrupt-base paths (a self-heal below the #4176 ledger threshold, and
 * the guard-tripped exit-1) left only their `postSummary` warnings. The
 * record rides every path, emit-before-exit on the guard-tripped one.
 */
import { readdirSync, readFileSync, renameSync, writeFileSync, existsSync, appendFileSync } from 'fs'
import {
  mergeSearchStates,
  corruptBaseDecision,
  buildMergeSummaryRecord,
  SEARCH_STATE_MERGE_ROWS,
} from './lib/search-state-merge.mjs'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'

// Best-effort: append a warning to the GitHub Actions job summary so a
// self-healed corrupt base is visible in the run's UI, not just in raw logs.
// GITHUB_STEP_SUMMARY is a runner-provided env var available to every step
// without any .github/workflows/*.yml change — see
// https://docs.github.com/en/actions/using-workflows/workflow-commands-for-github-actions#adding-a-job-summary.
// Note the preserved `search-state.json.corrupt-<ts>` file itself is NOT
// retrievable after this: it lives only on the ephemeral runner's
// filesystem, is never uploaded as a workflow artifact, and is gone once
// the job ends — this summary line is the only surviving detection signal.
const log = createLogger('merge-search-state')
function postSummary(message) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    appendFileSync(summaryPath, `${message}\n`)
  } catch (_) {
    // Non-fatal: summary is a detection aid, not required for the merge itself.
  }
}

// Salvage the project keys out of a torn base file (issue #4176): a torn
// concurrent write leaves one COMPLETE state document followed by trailing
// bytes from another writer, so a JSONDecoder-style prefix parse recovers
// the ledger even though JSON.parse rejects the whole file. Only called on
// the corrupt path (a parseable base never reaches the guard), so no
// whole-file fast path: the scan below is the only reader. Local helper
// (I/O-free, pure): returns the salvaged project entries as [key, value]
// pairs, or [] when the first complete value is not a state object.
function salvagePrefixProjects(raw) {
  // Prefix scan: find the first complete JSON value and read its projects
  // map. Depth/quote tracking, no regex over the whole file: the torn tail
  // is irrelevant once the opening document closes.
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) {
        // The first complete value closes here: parse the prefix and
        // return its projects when it is a state object (anything else —
        // a bare array, a non-state object — salvages nothing).
        try {
          const prefix = JSON.parse(raw.slice(0, i + 1))
          if (prefix && typeof prefix === 'object' && prefix.projects && typeof prefix.projects === 'object') {
            return Object.entries(prefix.projects)
          }
          return []
        } catch (_) {
          return []
        }
      }
    }
  }
  return []
}

function main() {
  let baseState = null
  // Which merge path the run took, for the summary record: 'pass' (a
  // parseable or absent base), 'self_heal' (corrupt base below the
  // #4176 ledger threshold), or 'guard_tripped' (corrupt base carrying
  // a real ledger; the CLI exits 1 after emitting). 'base_projects'
  // counts the base's projects - the salvaged count on a corrupt base
  // (the number the guard decided on), the parsed count otherwise.
  let mergeStatus = 'pass'
  let baseProjects = 0
  if (existsSync('search-state.json')) {
    const rawBase = readFileSync('search-state.json', 'utf8')
    try {
      baseState = JSON.parse(rawBase)
      baseProjects = Object.keys(baseState?.projects || {}).length
    } catch (e) {
      // Base state is corrupt. The previous behaviour was to exit(1), which
      // permanently broke the scheduled cncf-mission-gen workflow (see
      // kubestellar/console-kb#3197 discussion and the daily run failure on
      // 2026-09-27) until a human hand-edited the file on master. #3568
      // replaced that with a self-heal: treat the base as empty and continue.
      //
      // The self-heal has its own failure direction, and it is the one that
      // has fired ~weekly since (48 wipe events in the ledger's history;
      // issue #4176): the base is the ONLY copy of the dedup ledger in this
      // job (the per-batch search-state-<N>.json files the merge half reads
      // never exist — every batch artifact carries the same flat filename —
      // so there is nothing to rebuild from), and self-healing a real ledger
      // erases it and lets the "Commit search state" step push the empty
      // state to master (2026-12-11: 60 projects / 571 processedIds -> 0 in
      // 47ed64f5).
      //
      // The guard (corruptBaseDecision, issue #4176): a corrupt base whose
      // salvageable project count is below CORRUPT_BASE_MIN_PROJECTS keeps
      // the #3568 self-heal (nothing to erase); a base carrying a real
      // ledger exits 1 so the run stops for triage instead of wiping it.
      // The corrupt bytes count via a lenient salvage parse: a torn read
      // (two documents concatenated) leaves a complete state document
      // before the trailing garbage, so raw_decode-style prefix parsing
      // recovers the project count even when JSON.parse rejects the file.
      const salvage = salvagePrefixProjects(rawBase)
      const decision = corruptBaseDecision({ projects: Object.fromEntries(salvage) })
      baseProjects = decision.projects
      if (!decision.selfHeal) {
        mergeStatus = 'guard_tripped'
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const preserved = `search-state.json.corrupt-${stamp}`
        try {
          renameSync('search-state.json', preserved)
        } catch (_) {
          // Non-fatal: the diagnostic below is the signal, not the copy.
        }
        log.error(
          `Error parsing search-state.json: ${e.message} — ${decision.reason} (preserved to ${preserved})`,
        )
        postSummary(
          `### 🛑 search-state.json corrupt-base guard tripped\n\n` +
            `\`search-state.json\` failed to parse (\`${e.message}\`) and carries a real ` +
            `dedup ledger (${decision.projects} projects). The merge refused to self-heal ` +
            `and exited 1 so this run stops for triage instead of erasing the ledger and ` +
            `committing an empty state to master (issue ` +
            `[kubestellar/console-kb#4176](https://github.com/kubestellar/console-kb/issues/4176); ` +
            `see ` +
            `[runbooks/incident-response-search-state-corruption.md](https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-search-state-corruption.md)).`,
        )
        // Emit-before-exit (the patrol-summary contract): the record
        // must ride the failed path too - the guard-tripped run is the
        // one whose counts a triage reads first, and nothing was merged
        // or written on this path, so merged_projects/batch counts
        // report the empty state honestly.
        emitSummaryRecord(
          buildMergeSummaryRecord({
            status: mergeStatus,
            baseProjects,
            batchFiles: 0,
            batchParseFailures: 0,
            mergedProjects: 0,
          }),
        )
        process.exit(1)
      }
      // Below the threshold: the #3568 wedge fix stands. Preserve the
      // corrupt file on disk under a timestamped name (best-effort — this
      // copy does not survive the runner and is not the detection
      // mechanism, see postSummary above), log loudly to stderr, post a
      // job-summary warning, and treat baseState as empty so incoming
      // batches still merge. The corrupt-<ts> file is NOT staged by
      // cncf-mission-gen.yml's "Commit search state" step (it only
      // `git add search-state.json`), so it stays out of the repo history.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const preserved = `search-state.json.corrupt-${stamp}`
      try {
        renameSync('search-state.json', preserved)
      } catch (_) {
        // Non-fatal: if we can't preserve it we still continue with empty base.
      }
      log.error(
        `Error parsing search-state.json: ${e.message} — treating base as empty and continuing (${decision.reason}; preserved to ${preserved})`,
      )
      postSummary(
        `### ⚠️ search-state.json self-healed from corrupt base\n\n` +
          `\`search-state.json\` failed to parse (\`${e.message}\`). The merge ` +
          `continued with an empty base state — this run's incoming batches ` +
          `were still recorded, but any dedup history from before this run ` +
          `was dropped. See ` +
          `[runbooks/incident-response-search-state-corruption.md](https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-search-state-corruption.md).`,
      )
      baseState = null
      mergeStatus = 'self_heal'
    }
  }

  const batchFiles = readdirSync('.').filter((f) => /^search-state-\d+\.json$/.test(f))
  const batchStates = []
  let batchParseFailures = 0
  for (const f of batchFiles) {
    try {
      batchStates.push(JSON.parse(readFileSync(f, 'utf8')))
    } catch (e) {
      batchParseFailures += 1
      log.warn(`Error merging ${f}: ${e.message}`)
    }
  }

  const merged = mergeSearchStates(baseState, batchStates)
  writeFileSync('search-state.json', JSON.stringify(merged, null, 2))
  console.log(`Merged search state: ${Object.keys(merged.projects).length} projects`)
  emitSummaryRecord(
    buildMergeSummaryRecord({
      status: mergeStatus,
      baseProjects,
      batchFiles: batchFiles.length,
      batchParseFailures,
      mergedProjects: Object.keys(merged.projects).length,
    }),
  )
}

// The merge's one bounded CI-observability record: the JSON line through
// the shared summary() helper (the event name stays a literal so the
// registry-drift scanner in
// __tests__/render-ci-step-summary-registry-drift.test.mjs keeps finding
// this emission site, the check-exec-sites-ledger convention for
// summary() calls) plus the step-summary table when the runner set the
// variable. No-op for the table when GITHUB_STEP_SUMMARY is unset
// (local runs, unit tests that don't set it).
function emitSummaryRecord(record) {
  log.summary('search-state-merge-summary', record)
  appendStepSummaryTable(
    'Search State Merge',
    SEARCH_STATE_MERGE_ROWS.map(([key, label]) => [label, record[key]]),
    // The appendFile injection the shared helper's callers all pass
    // (lint-summary.mjs's shape): tests drive the write in-process
    // without a real $GITHUB_STEP_SUMMARY file.
    { appendFile: appendFileSync },
  )
}

main()
