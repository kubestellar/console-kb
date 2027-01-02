#!/usr/bin/env node
/**
 * render-ci-step-summary.mjs
 *
 * Reads a CI script's mixed stdout (its normal human-readable output
 * plus one bounded structured summary JSON line emitted via
 * scripts/lib/logger.mjs's `summary()` helper — e.g.
 * `schema-validation-summary` from validate-schema.mjs,
 * `kb-quality-ci-summary` from test-kb-quality-ci.mjs,
 * `fuzz-json-fixtures-summary` from fuzz-json-fixtures.mjs,
 * `fuzz-mission-scanner-summary` from fuzz-mission-scanner.mjs,
 * `mission-safety-scan-summary` from mission-safety-scan.mjs,
 * `mission-content-validation-summary` from
 * mission-content-validation.mjs,
 * `mission-freshness-audit-summary` from mission-freshness-audit.mjs,
 * `cncf-mission-generation-summary` from generate-cncf-missions.mjs,
 * `cncf-install-generation-summary` from
 * generate-cncf-install-missions.mjs,
 * `platform-install-generation-summary` from
 * generate-platform-missions.mjs,
 * `jscpd-ratchet-summary` from jscpd-ratchet.mjs, and
 * `exec-sites-ledger-summary` from check-exec-sites-ledger.mjs,
 * `startup-failure-patrol-summary` from startup-failure-patrol.mjs's
 * patrol-summary mode, and `burst-tracker-close-audit-summary` from
 * check-burst-tracker-closes.mjs's --audit mode, and
 * `search-state-merge-summary` from merge-search-state.mjs) from
 * stdin, and renders that summary as a GitHub Actions job-summary
 * markdown table on stdout.
 *
 * This is the SINGLE, STANDALONE, unit-tested renderer for every
 * workflow that posts a structured `$GITHUB_STEP_SUMMARY` table (see
 * console-kb#3630, which folded the formerly-separate
 * render-step-summary.mjs into this file so the four callers below
 * share one schema and one CLI shape):
 *
 *   # .github/workflows/fuzz.yml (see console-kb#3383) — auto-detects
 *   # the known event, no --event/--title needed:
 *   - name: Post fuzz summary
 *     if: always()
 *     run: |
 *       node scripts/render-ci-step-summary.mjs \
 *         < fuzz-json-fixtures-output.log >> $GITHUB_STEP_SUMMARY
 *
 *   # .github/workflows/validate-schema.yml, after each existing
 *   # "Validate schema" run step (piped through `tee
 *   # validate-schema-output.log` so this script can read it):
 *   - name: Write schema validation summary
 *     if: always()
 *     run: |
 *       node scripts/render-ci-step-summary.mjs \
 *         --event schema-validation-summary \
 *         --title "Schema Validation Summary" \
 *         < validate-schema-output.log >> "$GITHUB_STEP_SUMMARY"
 *
 *   # .github/workflows/kb-quality-enforcement.yml, after the existing
 *   # "Run Quality Scorer" step (piped through `tee
 *   # kb-quality-ci-output.log`):
 *   - name: Write KB quality summary
 *     if: always()
 *     run: |
 *       node scripts/render-ci-step-summary.mjs \
 *         --event kb-quality-ci-summary \
 *         --title "KB Quality Enforcement Summary" \
 *         < kb-quality-ci-output.log >> "$GITHUB_STEP_SUMMARY"
 *
 *   # .github/workflows/mission-safety-scan.yml, after the existing
 *   # "Scan for dangerous commands" step (piped through `tee
 *   # mission-safety-scan-output.log`):
 *   - name: Write mission safety scan summary
 *     if: always()
 *     run: |
 *       node scripts/render-ci-step-summary.mjs \
 *         --event mission-safety-scan-summary \
 *         --title "Mission Safety Scan Summary" \
 *         < mission-safety-scan-output.log >> "$GITHUB_STEP_SUMMARY"
 *
 * `--event` narrows rendering to just that summary line (ignoring any
 * other JSON lines present); `--title`, when given, prepends a
 * `### <title>` heading to the rendered output. Both flags are
 * optional — omitting them keeps the original auto-detect-every-known-
 * event behaviour `fuzz.yml` relies on.
 *
 * Only the small, already-bounded set of fields each script's
 * summary() call emits is ever rendered — no free-form or
 * caller-controlled labels, keeping cardinality bounded.
 *
 * The registry is exported (and pinned by
 * __tests__/render-ci-step-summary-registry-drift.test.mjs against every
 * `summary()` emitter in scripts/) because an unregistered event is
 * silently dropped, not an error: the renderer prints its placeholder
 * and the structured record computed on that run never reaches the job
 * summary. console-kb#3978/#3979 (mission-content-validation-summary)
 * and #3998 (this registry-drift guard) both landed to close that gap
 * after the fact.
 */

import {
  INSTALL_GENERATION_SUMMARY_ROWS,
  PLATFORM_GENERATION_SUMMARY_ROWS,
  CNCF_MISSION_GENERATION_SUMMARY_ROWS,
} from './lib/generation-run-summary.mjs'
import { PATROL_SUMMARY_ROWS } from './lib/startup-failure-patrol.mjs'
import { AUDIT_SUMMARY_ROWS } from './lib/burst-tracker-close-audit.mjs'
import { CANARY_SUMMARY_ROWS } from './lib/alert-canary.mjs'
import { SCHEDULED_STALENESS_ROWS } from './lib/scheduled-set-staleness.mjs'
import { LINT_SUMMARY_ROWS } from './lib/lint-summary.mjs'
import { SCAN_SUMMARY_ROWS } from './lib/scan-summary.mjs'
import { ALERT_ISSUE_SUMMARY_ROWS } from './lib/alert-issue-summary.mjs'
import { PR_VERIFIER_SUMMARY_ROWS } from './lib/pr-verifier-summary.mjs'
import { SLO_PROSE_REFRESH_ROWS } from './lib/slo-prose-refresh.mjs'
import { SEARCH_STATE_MERGE_ROWS } from './lib/search-state-merge.mjs'
import { INLINE_DRIFT_SUMMARY_ROWS } from './lib/inline-drift-summary.mjs'
import { PR_GATE_SKIP_SUMMARY_ROWS } from './lib/pr-gate-skip-summary.mjs'

/**
 * Known summary events this renderer understands, and how to format them.
 * Exported so the registry-drift test can diff it against the set of
 * events scripts actually emit (see issue #3998).
 */
export const KNOWN_EVENTS = {
  'schema-validation-summary': {
    fields: [
      ['trigger', 'Trigger'],
      ['total', 'Total files'],
      ['validCount', 'Valid'],
      ['invalidCount', 'Invalid'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s => (s.level === 'error' ? '❌ error' : '✅ info'),
  },
  'kb-quality-ci-summary': {
    fields: [
      ['total', 'Total files'],
      ['passed', 'Passed'],
      ['failed', 'Failed'],
    ],
    result: s => ((s.failed ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'fuzz-json-fixtures-summary': {
    fields: [
      ['scanned', 'Files scanned'],
      ['errors', 'Parse errors'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s => ((s.errors ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'fuzz-mission-scanner-summary': {
    fields: [
      ['total', 'Malformed inputs'],
      ['handled', 'Rejected by scanner'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s => (s.handled === s.total ? '✅ pass' : '❌ fail'),
  },
  'mission-safety-scan-summary': {
    fields: [
      ['filesScanned', 'Files scanned'],
      ['errors', 'Errors'],
      ['warnings', 'Warnings'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s => ((s.errors ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'mission-safety-catalog-scan-summary': {
    // Emitted by scripts/mission-safety-catalog-scan.mjs (the catalog-wide
    // coherence check for these same rules; see the drift suite
    // scripts/__tests__/mission-safety-catalog-scan.test.mjs).
    fields: [
      ['filesScanned', 'Files scanned'],
      ['findings', 'Findings'],
      ['baseline', 'Baseline'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s =>
      s.status === 'regression'
        ? '❌ regression'
        : s.status === 'ratchet-down'
          ? '⬇️ ratchet-down'
          : '✅ pass',
  },
  'mission-content-validation-summary': {
    fields: [
      ['filesValidated', 'Files validated'],
      ['errors', 'Errors'],
      ['warnings', 'Warnings'],
      ['durationMs', 'Duration (ms)'],
    ],
    result: s => ((s.errors ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'mission-freshness-audit-summary': {
    fields: [
      // fixesDirs (comma-joined) since #4388 widened the audit to both
      // install-mission directories; a summary line from a pre-#4388
      // script carries no fixesDirs and the row renders empty, which
      // the fixesDir legacy read below keeps filled for old artifacts.
      ['fixesDirs', 'Fixes dirs'],
      ['fixesDir', 'Fixes dir (legacy)'],
      ['ghAuth', 'GitHub auth'],
      ['total', 'Missions audited'],
      ['current', 'Current'],
      ['stale-chart', 'Stale chart pins'],
      ['broken', 'Broken pins'],
      ['stale-app', 'Stale app pins'],
      ['behind-prerelease', 'Behind prerelease'],
      ['unknown', 'Unknown'],
    ],
    // The audit is a reporting tool (exit 0 always), but a `broken` pin
    // is a mission whose install command cannot resolve at all — the
    // class issue #3975 filed 26 of — so surface it as a fail while
    // stale/unknown counts stay informational. The `ghAuth` row exists
    // because an anonymous run (60/hour GitHub budget vs the catalog's
    // ~100 non-Helm missions) reclassifies un-looked-up drift as
    // `unknown`: a count table without the auth mode cannot say whether
    // `unknown: 108` is real or just rate-limited.
    result: s => ((s.broken ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'cncf-mission-generation-summary': {
    // The (record key, table label) pairs live in
    // lib/generation-run-summary.mjs next to the sibling generators'
    // row specs, so the table this renderer posts from a tee'd log
    // and the table generate-cncf-missions.mjs appends in-process
    // cannot drift apart (issue #4450).
    fields: CNCF_MISSION_GENERATION_SUMMARY_ROWS,
    // Matches the script's own exit rule: >30% errors fails the batch.
    result: s => ((s.errors ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'cncf-install-generation-summary': {
    // The (record key, table label) pairs live in
    // lib/generation-run-summary.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table the
    // generator appends in-process cannot drift apart.
    fields: INSTALL_GENERATION_SUMMARY_ROWS,
    // Rejections are a quality-gate outcome, not a run failure; only
    // errors mark the batch failed (matching the record's level).
    result: s => ((s.errors ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'platform-install-generation-summary': {
    // Same shared row spec as above (see the install entry's comment).
    fields: PLATFORM_GENERATION_SUMMARY_ROWS,
    // Matches the record's level rule: platform failures (LLM returned
    // null etc.) fail the batch; quality-gate rejections stay a pass.
    result: s => ((s.failed ?? 0) > 0 ? '❌ fail' : '✅ pass'),
  },
  'jscpd-ratchet-summary': {
    fields: [
      ['clones', 'Clones found'],
      ['baseline', 'Baseline'],
    ],
    // 'ratchet-down' is a pass with a nudge to lower the baseline in the
    // same PR; only 'regression' fails the gate.
    result: s => (s.status === 'regression' ? '❌ regression' : s.status === 'ratchet-down' ? '✅ pass (ratchet down)' : '✅ pass'),
  },
  'exec-sites-ledger-summary': {
    fields: [
      ['total', 'Sites found'],
      ['missing', 'Missing from ledger'],
      ['stale', 'Stale entries'],
    ],
    result: s => ((s.missing ?? 0) > 0 || (s.stale ?? 0) > 0 ? '❌ drift' : '✅ pass'),
  },
  'startup-failure-patrol-summary': {
    // The (record key, table label) pairs live in
    // lib/startup-failure-patrol.mjs next to the record builder, so
    // the table this renderer posts from a tee'd log and the table the
    // patrol's patrol-summary mode appends in-process cannot drift
    // apart (the generation-run-summary convention).
    fields: PATROL_SUMMARY_ROWS,
    // `burst` is the patrol detecting its class - the incident the
    // tracker issue carries, not a patrol failure; `query_error` in
    // ANY window (burst `status`, `stuck_status`, the #4532
    // stuck-inprogress `stuck_inprogress_status`, the #7929-port
    // `unvalidated_status`, or the #4311 event-caller
    // `event_caller_status`) is a patrol query failing and must never
    // read as the clean `pass` window (that window's count is the
    // literal "unknown" there). The stuck and unvalidated legs are
    // keyed directly, not through the record's `level`, so the
    // verdict names which window died - and a stuck `query_error`
    // riding a passing burst window no longer renders "✅ pass" while
    // the record's own level is error and the patrol-summary CLI
    // exited 1 on the same input (the #4189 review finding).
    result: s =>
      (s.status === 'query_error' ? '❌ query_error'
        : s.stuck_status === 'query_error' ? '❌ stuck query_error'
        : s.stuck_inprogress_status === 'query_error' ? '❌ stuck-inprogress query_error'
        : s.unvalidated_status === 'query_error' ? '❌ unvalidated query_error'
        : s.event_caller_status === 'query_error' ? '❌ event-caller query_error'
        : s.status === 'burst' ? '🚨 burst'
        : s.stuck_status === 'stuck' ? '🚨 stuck'
        : s.stuck_inprogress_status === 'stuck' ? '🚨 stuck-inprogress'
        : s.unvalidated_status === 'detected' ? '🚨 unvalidated'
        : s.event_caller_status === 'detected' ? '🚨 event-caller'
        : '✅ pass'),
  },
  'mission-branch-sweep-summary': {
    // Emitted by scripts/sweep-mission-branches.mjs (issue #4571), the
    // cncf-mission/* dead-ref sweeper, in both its dry-run (default)
    // and --apply modes. The counts exist to answer "what did the
    // sweep see" on a tree where the ref population only grows: total
    // is every cncf-mission/* head on origin, deletable the dead ones
    // the run classified, deleted/failed the --apply outcomes (a
    // failed delete is reported, never retried in-run), kept the live
    // or unknown ones the never-delete-on-unknown polarity holds.
    fields: [
      ['mode', 'Mode'],
      ['total', 'Mission refs found'],
      ['deletable', 'Deletable'],
      ['deleted', 'Deleted (apply only)'],
      ['failed', 'Delete failures (apply only)'],
      ['kept', 'Kept'],
      ['durationMs', 'Duration (ms)'],
    ],
    // A dry run always passes (it deletes nothing by design); an apply
    // run fails when a delete failed - the ref stays live and the next
    // run re-classifies it, so the failure is the signal, not noise.
    result: s =>
      (s.mode === 'apply' && (s.failed ?? 0) > 0 ? '❌ delete-failed'
        : s.mode === 'apply' ? '✅ applied'
        : '✅ dry-run'),
  },
  'issue-labels-summary': {
    fields: [
      ['total', 'Label sites found'],
      ['unknown', 'Unknown labels (L)'],
      ['dynamic', 'Dynamic labels (L)'],
      ['unregistered', 'Unregistered targets (T)'],
      ['stale', 'Stale entries (S)'],
    ],
    result: s =>
      (s.unknown ?? 0) > 0 || (s.dynamic ?? 0) > 0 || (s.unregistered ?? 0) > 0 || (s.stale ?? 0) > 0
        ? '❌ fail'
        : '✅ pass',
  },
  'burst-tracker-close-audit-summary': {
    // The (record key, table label) pairs live in
    // lib/burst-tracker-close-audit.mjs next to the record builder, so
    // the table this renderer posts from a tee'd log and the table the
    // audit CLI appends in-process cannot drift apart (the
    // generation-run-summary / PATROL_SUMMARY_ROWS convention).
    fields: AUDIT_SUMMARY_ROWS,
    // `violations` is the audit detecting historical collateral closes
    // of the burst tracker - recorded facts reported at warn level,
    // not an audit failure (the exit code stays 0); `breach` beyond
    // the committed baseline (issue #4229, the #1365 port) is a NEW
    // uncontracted close, the one event the audit exists to catch, and
    // reads the error-level result the record's own level carries; the
    // settled census keeps the warn result nothing reading this table
    // today depends on; `query_error` is the audit's own query failing
    // and must never read as a clean `pass` audit.
    result: s =>
      (s.status === 'query_error' ? '❌ query_error'
        : Number(s.breach) > 0 ? '❌ breach'
        : s.status === 'violations' ? '⚠️ violations'
        : '✅ pass'),
  },
  'alert-canary-summary': {
    // The (record key, table label) pairs live in
    // lib/alert-canary.mjs next to the record builder, so the table
    // this renderer posts from a tee'd log and the table the canary's
    // canary-summary mode appends in-process cannot drift apart (the
    // generation-run-summary / PATROL_SUMMARY_ROWS convention).
    fields: CANARY_SUMMARY_ROWS,
    // `stale` is the canary DETECTING its class - a watched workflow
    // with zero runs in the window, the alarm condition its issue/
    // comment steps act on, not a canary failure; `query_error` is
    // the canary's own count query failing and must never read as a
    // healthy `pass` window (run_count is the literal "unknown"
    // there, never zero).
    result: s =>
      (s.status === 'query_error' ? '❌ query_error'
        : s.status === 'stale' ? '🚨 stale'
        : '✅ pass'),
  },
  'scheduled-staleness-summary': {
    // The (record key, table label) pairs live in
    // lib/scheduled-set-staleness.mjs next to the record builder
    // (issue #4299), so the table this renderer posts from a tee'd
    // log and the table the scheduled-staleness-summary mode appends
    // in-process cannot drift apart (the CANARY_SUMMARY_ROWS
    // convention).
    fields: SCHEDULED_STALENESS_ROWS,
    // `late` is the staleness window DETECTING its class - a watched
    // scheduled workflow overdue beyond its period plus grace, the
    // alarm condition the canary's staleness step files on, not a
    // record failure; `query_error` is the count query failing and
    // must never read as a clean `pass` window (late_count is the
    // literal "unknown" there, never zero).
    result: s =>
      (s.status === 'query_error' ? '❌ query_error'
        : s.status === 'late' ? '🚨 late'
        : '✅ pass'),
  },
  'actionlint-summary': {
    // The (record key, table label) pairs live in lib/lint-summary.mjs
    // next to the record builder, so the table this renderer posts
    // from a tee'd log and the table scripts/lint-summary.mjs appends
    // in-process cannot drift apart (the generation-run-summary /
    // PATROL_SUMMARY_ROWS convention).
    fields: LINT_SUMMARY_ROWS,
    // `status` keys on the lint JOB's own outcome, never on the job's
    // log (the log is exactly what the gap leaves empty on a green
    // run): `fail` covers failure/cancelled/skipped alike because all
    // three leave the workflows directory unlinter-verified by that
    // run - a skipped check is no window at all, not a clean one.
    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    result: s =>
      (s.status === 'pass' ? '✅ pass'
        : s.status === 'fail' ? '❌ fail'
        : '❓ unknown'),
  },
  'scan-summary': {
    // The (record key, table label) pairs live in lib/scan-summary.mjs
    // next to the record builder, so the table this renderer posts
    // from a tee'd log and the table scripts/scan-summary.mjs appends
    // in-process cannot drift apart (the LINT_SUMMARY_ROWS /
    // PATROL_SUMMARY_ROWS convention).
    fields: SCAN_SUMMARY_ROWS,
    // `status` keys on the scan JOB's own outcome, never on the job's
    // log (the log is exactly what the gap leaves empty on a green
    // run): `fail` covers failure/cancelled/skipped alike because all
    // three leave the workflow's scanned surface unverified by that
    // run - a skipped check is no window at all, not a clean one.
    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    result: s =>
      (s.status === 'pass' ? '✅ pass'
        : s.status === 'fail' ? '❌ fail'
        : '❓ unknown'),
  },
  'alert-issue-summary': {
    // The (record key, table label) pairs live in
    // lib/alert-issue-summary.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table
    // scripts/alert-issue-summary.mjs appends in-process cannot drift
    // apart (the SCAN_SUMMARY_ROWS / PATROL_SUMMARY_ROWS convention).
    fields: ALERT_ISSUE_SUMMARY_ROWS,
    // `status` keys on the dispatch JOB's own outcome, never on the
    // job's log (the log is exactly what the gap leaves empty on a
    // firing run): `skip` is the job's correct, by-design state for a
    // green source run (the `if:` gate correctly rejected it - the
    // record exists to name that state, not to fail it, the polarity
    // the homebrew-tap sibling's landed script carries), `fail`
    // covers failure/cancelled alike because both leave the alert's
    // filing duty unperformed by that run, and `unknown` (the
    // caller's absent-value default) must never read as a pass.
    result: s =>
      (s.status === 'pass' ? '✅ pass'
        : s.status === 'skip' ? '⏭️ skip'
        : s.status === 'fail' ? '❌ fail'
        : '❓ unknown'),
  },
  'pr-verifier-summary': {
    // The (record key, table label) pairs live in
    // lib/pr-verifier-summary.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table
    // scripts/pr-verifier-summary.mjs appends in-process cannot drift
    // apart (the ALERT_ISSUE_SUMMARY_ROWS / SCAN_SUMMARY_ROWS
    // convention).
    fields: PR_VERIFIER_SUMMARY_ROWS,
    // `status` keys on the verify JOB's own outcome, never on the
    // job's log (the log is exactly what the gap leaves empty on a
    // green run): `skip` is the job's correct, by-design state for a
    // fork PR (the job-level `if:` gate correctly rejected it - the
    // record exists to name that state, not to fail it, the same
    // polarity the alert-issue-summary record carries for its
    // gate-skipped majority), `fail` covers failure/cancelled alike
    // because both leave the PR's verify duty unperformed by that
    // run, and `unknown` (the caller's absent-value default) must
    // never read as a pass.
    result: s =>
      (s.status === 'pass' ? '✅ pass'
        : s.status === 'skip' ? '⏭️ skip'
        : s.status === 'fail' ? '❌ fail'
        : '❓ unknown'),
  },
  'slo-prose-refresh-summary': {
    // The (record key, table label) pairs live in
    // lib/slo-prose-refresh.mjs next to the splice helpers, so the
    // table this renderer posts from a tee'd log and any in-process
    // table cannot drift apart (the SCAN_SUMMARY_ROWS convention).
    fields: SLO_PROSE_REFRESH_ROWS,
    // `status` keys on what the refresh DID, never on the count
    // itself: `updated` is the tool closing a real lag (the run's
    // own diff is the artifact), `current` the idempotent no-op on
    // an already-matching prose, `absent` a reworded doc this tool
    // must not paper over, and `input_error` an unreadable index or
    // doc the caller must not silently absorb. Only `input_error`
    // reads as a fail (the CLI exits 1 on it); every other outcome
    // is the refresh doing its job on a healthy tree.
    result: s =>
      (s.status === 'input_error' ? '❌ fail'
        : s.status === 'updated' ? '✍️ updated'
        : s.status === 'current' ? '✅ current'
        : s.status === 'absent' ? '❓ absent'
        : '❓ unknown'),
  },
  'search-state-merge-summary': {
    // The (record key, table label) pairs live in
    // lib/search-state-merge.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table
    // scripts/merge-search-state.mjs appends in-process cannot drift
    // apart (the LINT_SUMMARY_ROWS / PATROL_SUMMARY_ROWS convention).
    fields: SEARCH_STATE_MERGE_ROWS,
    // `self_heal` is the merge DETECTING its class - a corrupt base
    // below the #4176 ledger threshold, the #3568 wedge fix firing -
    // recorded at info level, not a merge failure; `guard_tripped` is
    // the #4176 guard refusing to erase a real ledger (the CLI exits
    // 1 on it, emit-before-exit) and reads error; `pass` is the normal
    // merge. A batch_parse_failures count above zero is a warning
    // grade the record carries but the verdict does not fail on (the
    // merge's own exit rule: a skipped batch is non-fatal by design,
    // and the count exists precisely because the free-text log could
    // not aggregate it).
    result: s =>
      (s.status === 'guard_tripped' ? '🛑 guard_tripped'
        : s.status === 'self_heal' ? '⚠️ self_heal'
        : s.status === 'pass' ? '✅ pass'
        : '❓ unknown'),
  },
  'inline-drift-summary': {
    // The (record key, table label) pairs live in
    // lib/inline-drift-summary.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table
    // scripts/inline-drift-summary.mjs appends in-process cannot drift
    // apart (the LINT_SUMMARY_ROWS / SCAN_SUMMARY_ROWS convention).
    fields: INLINE_DRIFT_SUMMARY_ROWS,
    // `status` keys on the gate JOB's own outcome plus the gate's
    // published pair count, never on the job's log (the log is
    // exactly what the gap leaves empty): `warn` is the gate
    // DETECTING its class - drifted inline copies the gate measured
    // and its warning-only ceiling (WARNING_ONLY, the #1200
    // one-release ruling shape) suppressed to ::warning:: annotations
    // while the job stays green - recorded at info level, not a gate
    // failure (the same polarity `stale` carries in the canary record
    // and `burst` in the patrol's); `fail` covers
    // failure/cancelled/skipped job outcomes alike because all three
    // leave the workflows directory un-drift-verified by that run - a
    // skipped check is no window at all, not a clean one; `unknown`
    // (the caller's absent-value default) must never read as a pass.
    result: s =>
      (s.status === 'fail' ? '❌ fail'
        : s.status === 'warn' ? '⚠️ warn'
        : s.status === 'pass' ? '✅ pass'
        : '❓ unknown'),
  },
  'pr-gate-skip-summary': {
    // The (record key, table label) pairs live in
    // lib/pr-gate-skip-summary.mjs next to the record builder, so the
    // table this renderer posts from a tee'd log and the table
    // scripts/pr-gate-skip-summary.mjs appends in-process cannot
    // drift apart (the PR_VERIFIER_SUMMARY_ROWS convention).
    fields: PR_GATE_SKIP_SUMMARY_ROWS,
    // `status` keys on the gate JOB's own outcome and `scan_status`
    // on the count the gate's detect step published, never on the
    // job's log (the log is exactly what the gap leaves empty):
    // `skip` with changed_count=0 is the MEASURED zero-scan window -
    // the count gate working as designed on the md-only PR class -
    // recorded at info level, not a gate failure (the same polarity
    // the pr-verifier-summary record carries for the fork-PR gate
    // skip); `fail` covers failure/cancelled job outcomes alike
    // because both leave the PR's gate duty unperformed by that run;
    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    result: s =>
      (s.status === 'fail' ? '❌ fail'
        : s.status === 'pass' ? '✅ pass'
        : s.status === 'skip' ? '⏭️ skip'
        : '❓ unknown'),
  },
}

/**
 * Scans `input` line by line for JSON lines whose `event` field matches a
 * known summary event. Returns a map of event name -> parsed summary
 * object, keeping the LAST occurrence of each event (matching how the
 * scripts always emit their summary as the final stdout line).
 *
 * When `targetEvent` is given, only that event is tracked (and only if
 * it is itself a known event) — this is how single-event callers (the
 * three `--event`-passing workflow steps) narrow the scan to just the
 * summary line they care about, ignoring any other JSON lines present.
 */
function parseSummaryLines(input, targetEvent) {
  const found = {}
  for (const line of input.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!parsed || typeof parsed.event !== 'string') continue
    if (targetEvent) {
      if (parsed.event === targetEvent && KNOWN_EVENTS[targetEvent]) {
        found[targetEvent] = parsed
      }
    } else if (KNOWN_EVENTS[parsed.event]) {
      found[parsed.event] = parsed
    }
  }
  return found
}

/**
 * Renders any known structured summary line(s) found in `input` as
 * GitHub-flavored markdown table(s). Returns a placeholder message
 * (never throws, never exits non-zero) when no known summary line is
 * present, so this is always safe to call from an `if: always()` step
 * even when the upstream script was skipped or produced no output.
 *
 * `event`, when given, narrows rendering to just that summary event
 * (see `parseSummaryLines`). `title`, when given, is prepended as a
 * `### <title>` markdown heading — this lets single-event callers drop
 * their own `echo "### …" >> $GITHUB_STEP_SUMMARY` line.
 */
export function renderSummary(input, { event, title } = {}) {
  const heading = title ? `### ${title}\n\n` : ''
  const found = parseSummaryLines(input || '', event)
  const events = Object.keys(found)
  if (events.length === 0) {
    return `${heading}_No structured CI summary line found in the step output._\n`
  }

  const lines = []
  for (const ev of events) {
    const summary = found[ev]
    const spec = KNOWN_EVENTS[ev]
    lines.push('| Metric | Value |')
    lines.push('|--------|-------|')
    for (const [key, label] of spec.fields) {
      lines.push(`| ${label} | ${summary[key]} |`)
    }
    lines.push(`| Result | ${spec.result(summary)} |`)
    lines.push('')
  }
  return heading + lines.join('\n')
}

/** Parses `--event <name>` and `--title <title>`, both optional (auto-detect/no-heading when absent). */
function parseArgs(argv) {
  const args = { event: '', title: '' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--event') args.event = argv[++i] ?? ''
    else if (arg === '--title') args.title = argv[++i] ?? ''
  }
  return args
}

function readStdin() {
  return new Promise(resolve => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => {
      data += chunk
    })
    process.stdin.on('end', () => resolve(data))
  })
}

/**
 * In-process CLI entry point. Parses optional `--event`/`--title` from
 * `argv`, reads CI stdout from `readStdin`, renders the (optionally
 * narrowed/titled) summary as markdown, writes it to `stdout`, and
 * returns a POSIX exit code (always 0 — an unrecognised or empty input
 * is a placeholder, not an error, so an `if: always()` step keeps
 * working when the upstream script was skipped).
 *
 * Injectables are exposed so tests can drive the CLI in-process — v8
 * does not attribute subprocess `spawnSync` coverage back to the parent
 * process, which is why the sibling render-ci-step-summary-cli.test.mjs
 * spawn tests leave `main()` and `readStdin()` reading as uncovered
 * (see console-kb#3398).
 */
export async function runCli({
  argv = process.argv.slice(2),
  stdout = (s) => process.stdout.write(s),
  readStdin: readStdinFn = readStdin,
} = {}) {
  const { event, title } = parseArgs(argv)
  const input = await readStdinFn()
  stdout(renderSummary(input, { event: event || undefined, title: title || undefined }))
  return 0
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli().then((code) => process.exit(code))
}
