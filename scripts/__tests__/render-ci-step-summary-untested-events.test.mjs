/**
 * render-ci-step-summary-untested-events.test.mjs
 *
 * The registry-drift suite (render-ci-step-summary-registry-drift.test.mjs)
 * keeps every emitted event *renderable* - an unregistered emitter fails
 * CI - but nothing kept a registered event's rows and result arm rendering
 * *correct* once registered (issue #4267): a label rename in a shared
 * *_SUMMARY_ROWS spec, a dropped field, or a result-arm regression in the
 * KNOWN_EVENTS entry would pass every existing suite while posting a wrong
 * or hole-filled table to the job summary.
 *
 * Six of the eighteen registered events reached no renderSummary()
 * (the count this header opened with; the twentieth registered
 * event, scheduled-staleness-summary, landed WITH its render test in
 * the same change - issue #4299 - so it never joins the backlog
 * table below)
 * assertion anywhere in the tree before this suite (the file sat at
 * 88.00% statements / 63.35% branches, the lowest branch coverage
 * measured in scripts/):
 *
 * | Event | Emitter | render path before |
 * |---|---|---|
 * | fuzz-json-fixtures-summary | fuzz-json-fixtures.mjs | emission only |
 * | fuzz-mission-scanner-summary | fuzz-mission-scanner.mjs | emission only |
 * | mission-safety-catalog-scan-summary | mission-safety-catalog-scan.mjs | emission only |
 * | issue-labels-summary | check-issue-labels.mjs | record shape only |
 * | alert-canary-summary | workflow-failure-notify.mjs | record shape only |
 * | actionlint-summary | lint-summary.mjs | registry entry object only |
 *
 * Each test below drives renderSummary() directly with records shaped
 * exactly as their emitters build them - buildCanarySummaryRecord and
 * buildLintSummaryRecord (the lib builders), buildSummaryRecord's shape
 * from check-issue-labels.mjs, and the fuzz/catalog-scan log.summary()
 * literals - asserting every row label and every result arm. The
 * riskiest instance is alert-canary-summary: its result arm
 * distinguishes query_error (a dead count query that must read
 * ❌ query_error) from pass - the exact false-all-clear class this
 * suite exists to guard at the render seam.
 */
import { describe, it, expect } from 'vitest'
import { renderSummary } from '../render-ci-step-summary.mjs'

describe('render-ci-step-summary.mjs renderSummary - previously unrendered events (issue #4267)', () => {
  it('renders a passing fuzz-json-fixtures-summary as a markdown table', () => {
    // Shape fuzz-json-fixtures.mjs's summary() call emits.
    const input = [
      '✓ fuzzed 214 fixture files',
      JSON.stringify({
        event: 'fuzz-json-fixtures-summary',
        level: 'info',
        scanned: 214,
        errors: 0,
        durationMs: 187,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Files scanned | 214 |')
    expect(out).toContain('| Parse errors | 0 |')
    expect(out).toContain('| Duration (ms) | 187 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a fuzz-json-fixtures-summary with parse errors as a fail', () => {
    const input = JSON.stringify({
      event: 'fuzz-json-fixtures-summary',
      level: 'error',
      scanned: 214,
      errors: 3,
      durationMs: 201,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Parse errors | 3 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders a passing fuzz-mission-scanner-summary as a markdown table', () => {
    // Shape fuzz-mission-scanner.mjs's summary() call emits: the
    // scanner handled every malformed input it was fed.
    const input = [
      '✓ Handled 60/60 malformed inputs gracefully',
      JSON.stringify({
        event: 'fuzz-mission-scanner-summary',
        level: 'info',
        total: 60,
        handled: 60,
        durationMs: 42,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Malformed inputs | 60 |')
    expect(out).toContain('| Rejected by scanner | 60 |')
    expect(out).toContain('| Duration (ms) | 42 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a fuzz-mission-scanner-summary an unhandled input made fail', () => {
    const input = JSON.stringify({
      event: 'fuzz-mission-scanner-summary',
      level: 'error',
      total: 60,
      handled: 59,
      durationMs: 45,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Rejected by scanner | 59 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders the catalog-scan status split: pass at baseline, ratchet-down below it, regression above it', () => {
    // mission-safety-catalog-scan.mjs's classifyCatalogBaseline() is
    // the three-arm status the result function mirrors; each arm
    // needs its own record shape from the emitter's summary() call.
    const atBaseline = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'info',
      filesScanned: 120,
      findings: 12,
      baseline: 12,
      status: 'pass',
      durationMs: 950,
    })
    expect(renderSummary(atBaseline)).toContain('| Files scanned | 120 |')
    expect(renderSummary(atBaseline)).toContain('| Findings | 12 |')
    expect(renderSummary(atBaseline)).toContain('| Baseline | 12 |')
    expect(renderSummary(atBaseline)).toContain('| Duration (ms) | 950 |')
    expect(renderSummary(atBaseline)).toContain('| Result | ✅ pass |')

    const ratchetDown = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'warn',
      filesScanned: 120,
      findings: 9,
      baseline: 12,
      status: 'ratchet-down',
      durationMs: 931,
    })
    expect(renderSummary(ratchetDown)).toContain('| Result | ⬇️ ratchet-down |')

    const regression = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'error',
      filesScanned: 120,
      findings: 13,
      baseline: 12,
      status: 'regression',
      durationMs: 967,
    })
    expect(renderSummary(regression)).toContain('| Findings | 13 |')
    expect(renderSummary(regression)).toContain('| Result | ❌ regression |')
  })

  it('renders a clean issue-labels-summary as a pass and a drifting one as a fail', () => {
    // Shape check-issue-labels.mjs's buildSummaryRecord() emits (the
    // malformed leg is not a table row, so a clean-shaped record
    // carries only the five rendered keys).
    const clean = JSON.stringify({
      event: 'issue-labels-summary',
      level: 'info',
      total: 48,
      unknown: 0,
      dynamic: 0,
      unregistered: 0,
      stale: 0,
      malformed: 0,
    })
    expect(renderSummary(clean)).toContain('| Label sites found | 48 |')
    expect(renderSummary(clean)).toContain('| Unknown labels (L) | 0 |')
    expect(renderSummary(clean)).toContain('| Dynamic labels (L) | 0 |')
    expect(renderSummary(clean)).toContain('| Unregistered targets (T) | 0 |')
    expect(renderSummary(clean)).toContain('| Stale entries (S) | 0 |')
    expect(renderSummary(clean)).toContain('| Result | ✅ pass |')

    // The fail arm: every drift class the result function ORs over.
    const drifting = JSON.stringify({
      event: 'issue-labels-summary',
      level: 'error',
      total: 48,
      unknown: 1,
      dynamic: 2,
      unregistered: 1,
      stale: 3,
      malformed: 0,
    })
    expect(renderSummary(drifting)).toContain('| Unknown labels (L) | 1 |')
    expect(renderSummary(drifting)).toContain('| Dynamic labels (L) | 2 |')
    expect(renderSummary(drifting)).toContain('| Unregistered targets (T) | 1 |')
    expect(renderSummary(drifting)).toContain('| Stale entries (S) | 3 |')
    expect(renderSummary(drifting)).toContain('| Result | ❌ fail |')
  })

  it('renders the alert-canary-summary polarity: pass, stale, and query_error (issue #4267 riskiest arm)', () => {
    // Shape workflow-failure-notify.mjs's canary-summary mode emits
    // via buildCanarySummaryRecord(): run_count is a string, the
    // liveness/staleness legs carry the step-outcome vocabulary.
    const pass = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'pass',
      run_count: '5',
      patrol_liveness: 'success',
      scheduled_staleness: 'success',
      window_hours: 24,
      action: 'none',
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Runs in window | 5 |')
    expect(renderSummary(pass)).toContain('| Patrol liveness | success |')
    expect(renderSummary(pass)).toContain('| Scheduled-set staleness | success |')
    expect(renderSummary(pass)).toContain('| Window (h) | 24 |')
    expect(renderSummary(pass)).toContain('| Action | none |')
    expect(renderSummary(pass)).toContain('| Result | ✅ pass |')

    // `stale` is the canary DETECTING its class (a watched workflow
    // with zero runs in the window) - the alarm condition, not a
    // canary failure.
    const stale = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'stale',
      run_count: '0',
      patrol_liveness: 'unknown',
      scheduled_staleness: 'unknown',
      window_hours: 24,
      action: 'issue',
    })
    expect(renderSummary(stale)).toContain('| Runs in window | 0 |')
    expect(renderSummary(stale)).toContain('| Result | 🚨 stale |')
    expect(renderSummary(stale)).not.toContain('| Result | ✅ pass |')

    // `query_error` is the canary's own count query failing; run_count
    // is the literal "unknown" there, never zero, and the record must
    // never read as a healthy pass window (the false-all-clear class).
    const queryError = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'error',
      status: 'query_error',
      run_count: 'unknown',
      patrol_liveness: 'unknown',
      scheduled_staleness: 'unknown',
      window_hours: 24,
      action: 'skipped',
    })
    expect(renderSummary(queryError)).toContain('| Runs in window | unknown |')
    expect(renderSummary(queryError)).toContain('| Result | ❌ query_error |')
    expect(renderSummary(queryError)).not.toContain('| Result | ✅ pass |')
  })

  it('renders the scheduled-staleness-summary polarity: pass, late, and query_error (issue #4299)', () => {
    // Shape workflow-failure-notify.mjs's scheduled-staleness-summary
    // mode emits via buildScheduledStalenessSummaryRecord(): the
    // watched set size, the late count (textual - the literal
    // "unknown" after a dead query), and the window's verdict.
    const pass = JSON.stringify({
      event: 'scheduled-staleness-summary',
      level: 'info',
      watched: 11,
      late_count: '0',
      status: 'pass',
    })
    expect(renderSummary(pass)).toContain('| Scheduled workflows watched | 11 |')
    expect(renderSummary(pass)).toContain('| Overdue workflows | 0 |')
    expect(renderSummary(pass)).toContain('| Staleness verdict | pass |')
    expect(renderSummary(pass)).toContain('| Result | ✅ pass |')

    // `late` is the staleness window DETECTING its class - a watched
    // scheduled workflow overdue beyond its period plus grace, the
    // alarm condition the canary's staleness step files on.
    const late = JSON.stringify({
      event: 'scheduled-staleness-summary',
      level: 'info',
      watched: 11,
      late_count: '3',
      status: 'late',
    })
    expect(renderSummary(late)).toContain('| Overdue workflows | 3 |')
    expect(renderSummary(late)).toContain('| Result | 🚨 late |')
    expect(renderSummary(late)).not.toContain('| Result | ✅ pass |')

    // `query_error` is the count query failing; late_count is the
    // literal "unknown" there, never zero, and the record must never
    // read as a healthy pass window (the false-all-clear class).
    const queryError = JSON.stringify({
      event: 'scheduled-staleness-summary',
      level: 'error',
      watched: 11,
      late_count: 'unknown',
      status: 'query_error',
    })
    expect(renderSummary(queryError)).toContain('| Overdue workflows | unknown |')
    expect(renderSummary(queryError)).toContain('| Result | ❌ query_error |')
    expect(renderSummary(queryError)).not.toContain('| Result | ✅ pass |')
  })

  it('renders the actionlint-summary status split: pass, fail, and unknown (issue #4267)', () => {
    // Shape lint-summary.mjs's buildLintSummaryRecord() emits via its
    // logger.summary() call: `status` keys on the lint JOB's own
    // outcome, never on the job's log (the log is exactly what the
    // gap leaves empty on a green run).
    const pass = JSON.stringify({
      event: 'actionlint-summary',
      level: 'info',
      status: 'pass',
      job: 'actionlint',
      file_count: 21,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Job | actionlint |')
    expect(renderSummary(pass)).toContain('| Workflow files linted | 21 |')
    expect(renderSummary(pass)).toContain('| Repository | kubestellar/console-kb |')
    expect(renderSummary(pass)).toContain('| Result | ✅ pass |')

    // failure/cancelled/skipped job outcomes all map to `fail` via
    // lintStatus(): all three leave the workflows directory
    // unlinter-verified by that run.
    const fail = JSON.stringify({
      event: 'actionlint-summary',
      level: 'error',
      status: 'fail',
      job: 'actionlint',
      file_count: 21,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(fail)).toContain('| Status | fail |')
    expect(renderSummary(fail)).toContain('| Result | ❌ fail |')

    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    const unknown = JSON.stringify({
      event: 'actionlint-summary',
      level: 'error',
      status: 'unknown',
      job: 'actionlint',
      file_count: 0,
      repository: 'unknown',
    })
    expect(renderSummary(unknown)).toContain('| Status | unknown |')
    expect(renderSummary(unknown)).toContain('| Result | ❓ unknown |')
    expect(renderSummary(unknown)).not.toContain('| Result | ✅ pass |')
  })

  it('renders the scan-summary status split: pass, fail, and unknown (the nineteenth registered event, wired by issue #4282)', () => {
    // Shape buildScanSummaryRecord() in lib/scan-summary.mjs emits
    // through the thin CLI's logger.summary() call - now wired into
    // codeql.yml, scorecard.yml and stale.yml by the workflow half of
    // issue #4282 (run 49835957154 and 49835957751 already carry the
    // record). `status` keys on the scan JOB's own outcome, never on
    // the job's log.
    const pass = JSON.stringify({
      event: 'scan-summary',
      level: 'info',
      status: 'pass',
      workflow: 'codeql',
      job: 'analyze-javascript',
      matrix: 1,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Workflow | codeql |')
    expect(renderSummary(pass)).toContain('| Job | analyze-javascript |')
    expect(renderSummary(pass)).toContain('| Matrix jobs | 1 |')
    expect(renderSummary(pass)).toContain('| Repository | kubestellar/console-kb |')
    expect(renderSummary(pass)).toContain('| Result | ✅ pass |')

    // failure/cancelled/skipped job outcomes all map to `fail` via
    // scanStatus(): all three leave the scanned surface unverified by
    // that run - a skipped check is no window at all, not a clean one.
    const fail = JSON.stringify({
      event: 'scan-summary',
      level: 'error',
      status: 'fail',
      workflow: 'stale',
      job: 'stale',
      matrix: 1,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(fail)).toContain('| Status | fail |')
    expect(renderSummary(fail)).toContain('| Result | ❌ fail |')

    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    const unknown = JSON.stringify({
      event: 'scan-summary',
      level: 'error',
      status: 'unknown',
      workflow: 'unknown',
      job: 'unknown',
      matrix: 0,
      repository: 'unknown',
    })
    expect(renderSummary(unknown)).toContain('| Status | unknown |')
    expect(renderSummary(unknown)).toContain('| Result | ❓ unknown |')
    expect(renderSummary(unknown)).not.toContain('| Result | ✅ pass |')
  })

  it('renders the slo-prose-refresh-summary outcome split: updated, current, absent, and input_error (issue #4363)', () => {
    // Shape scripts/slo-prose-refresh.mjs's logger.summary() call
    // emits. `status` keys on what the refresh DID: `updated` is the
    // tool closing a real lag, `current` the idempotent no-op,
    // `absent` a reworded doc the tool refuses to paper over, and
    // `input_error` an unreadable input the CLI exits 1 on.
    const updated = JSON.stringify({
      event: 'slo-prose-refresh-summary',
      level: 'info',
      status: 'updated',
      generated: 1713,
      generated_formatted: '1,713',
      from: '1,712',
      to: '1,713',
      slo_path: 'docs/slo.md',
      wrote: true,
    })
    expect(renderSummary(updated)).toContain('| Outcome | updated |')
    expect(renderSummary(updated)).toContain('| Generated missions | 1713 |')
    expect(renderSummary(updated)).toContain('| Generated (formatted) | 1,713 |')
    expect(renderSummary(updated)).toContain('| Prose said | 1,712 |')
    expect(renderSummary(updated)).toContain('| Index says | 1,713 |')
    expect(renderSummary(updated)).toContain('| Doc rewritten | true |')
    expect(renderSummary(updated)).toContain('| Result | ✍️ updated |')

    // `current` is the idempotent rerun: nothing written, info level.
    const current = JSON.stringify({
      event: 'slo-prose-refresh-summary',
      level: 'info',
      status: 'current',
      generated: 1713,
      generated_formatted: '1,713',
      from: '',
      to: '',
      slo_path: 'docs/slo.md',
      wrote: false,
    })
    expect(renderSummary(current)).toContain('| Outcome | current |')
    expect(renderSummary(current)).toContain('| Doc rewritten | false |')
    expect(renderSummary(current)).toContain('| Result | ✅ current |')

    // `absent` is a reworded doc the drift pin (not this tool) must
    // catch: it must never read as a fail here either - the tool did
    // its job by refusing to guess.
    const absent = JSON.stringify({
      event: 'slo-prose-refresh-summary',
      level: 'info',
      status: 'absent',
      generated: 1713,
      generated_formatted: '1,713',
      from: '',
      to: '',
      slo_path: 'docs/slo.md',
      wrote: false,
    })
    expect(renderSummary(absent)).toContain('| Outcome | absent |')
    expect(renderSummary(absent)).toContain('| Result | ❓ absent |')

    // `input_error` is the only fail arm (the CLI exits 1 on it): an
    // unreadable index or doc must not read as green.
    const inputError = JSON.stringify({
      event: 'slo-prose-refresh-summary',
      level: 'error',
      status: 'input_error',
      error_message: 'ENOENT',
      index_path: 'fixes/index.json',
      slo_path: 'docs/slo.md',
    })
    expect(renderSummary(inputError)).toContain('| Result | ❌ fail |')
    expect(renderSummary(inputError)).not.toContain('| Result | ✅ current |')
  })

  it('renders the inline-drift-summary status split: pass, warn, fail, and unknown (the workflow-inline-drift gate record, issue #4432)', () => {
    // Shape scripts/inline-drift-summary.mjs's runCli sends through
    // log.summary(): buildInlineDriftSummaryRecord's keys, all bounded
    // primitives (a status vocabulary word, two derived counts, the
    // gate's pair measurement, the warning-only ceiling marker).
    // `pass` is a green job over a measured-clean window; `warn` is
    // the gate DETECTING drifted copies its warning-only ceiling held
    // green (info level - the detection working, not a failure, the
    // same polarity `stale` carries in the canary record); `fail` is
    // every concrete non-success job outcome; `unknown` is the
    // caller's absent-value default.
    const pass = JSON.stringify({
      event: 'inline-drift-summary',
      level: 'info',
      status: 'pass',
      job: 'workflow-inline-drift',
      workflow_count: 28,
      run_block_count: 86,
      pair_count: 0,
      warning_only: true,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Workflows scanned | 28 |')
    expect(renderSummary(pass)).toContain('| Run blocks compared | 86 |')
    expect(renderSummary(pass)).toContain('| Drifted pairs | 0 |')
    expect(renderSummary(pass)).toContain('| Warning-only ceiling | true |')
    expect(renderSummary(pass)).toContain('| Repository | kubestellar/console-kb |')
    expect(renderSummary(pass)).toContain('| Result | \u2705 pass |')

    // `warn` is the ceiling-suppressed detection: the gate measured
    // drifted pairs, the job stayed green, the record must not read
    // as a clean window.
    const warn = JSON.stringify({
      event: 'inline-drift-summary',
      level: 'info',
      status: 'warn',
      job: 'workflow-inline-drift',
      workflow_count: 28,
      run_block_count: 86,
      pair_count: 3,
      warning_only: true,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(warn)).toContain('| Drifted pairs | 3 |')
    expect(renderSummary(warn)).toContain('| Result | \u26a0\ufe0f warn |')
    expect(renderSummary(warn)).not.toContain('| Result | \u2705 pass |')

    // `fail` is a failed/cancelled/skipped job: no window at all, not
    // a clean one, whatever the counts carry.
    const fail = JSON.stringify({
      event: 'inline-drift-summary',
      level: 'error',
      status: 'fail',
      job: 'workflow-inline-drift',
      workflow_count: 28,
      run_block_count: 86,
      pair_count: 0,
      warning_only: true,
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(fail)).toContain('| Status | fail |')
    expect(renderSummary(fail)).toContain('| Result | \u274c fail |')

    // `unknown` (the caller's absent-value default) must never read
    // as a pass; the unmeasured pair count rides the literal
    // "unknown", never a coerced zero.
    const unknown = JSON.stringify({
      event: 'inline-drift-summary',
      level: 'error',
      status: 'unknown',
      job: 'workflow-inline-drift',
      workflow_count: 0,
      run_block_count: 0,
      pair_count: 'unknown',
      warning_only: true,
      repository: 'unknown',
    })
    expect(renderSummary(unknown)).toContain('| Drifted pairs | unknown |')
    expect(renderSummary(unknown)).toContain('| Result | \u2753 unknown |')
    expect(renderSummary(unknown)).not.toContain('| Result | \u2705 pass |')
  })

  it('renders the search-state-merge-summary status split: pass, self_heal, and guard_tripped (the merge CLI record, issue #4421 folded variant)', () => {
    // Shape scripts/merge-search-state.mjs's emitSummaryRecord sends
    // through log.summary(): buildMergeSummaryRecord's keys, all
    // bounded primitives (a status vocabulary word and four counts).
    // `pass` is the normal merge; `self_heal` is the #3568 wedge fix
    // firing on a corrupt base below the #4176 ledger threshold
    // (info level - the detection working, not a failure);
    // `guard_tripped` is the guard refusing to erase a real ledger
    // (the CLI exits 1 after emitting).
    const pass = JSON.stringify({
      event: 'search-state-merge-summary',
      level: 'info',
      status: 'pass',
      base_projects: 264,
      batch_files: 14,
      batch_parse_failures: 0,
      merged_projects: 264,
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Base projects | 264 |')
    expect(renderSummary(pass)).toContain('| Batch files | 14 |')
    expect(renderSummary(pass)).toContain('| Batch parse failures | 0 |')
    expect(renderSummary(pass)).toContain('| Merged projects | 264 |')
    expect(renderSummary(pass)).toContain('| Result | ✅ pass |')

    const selfHeal = JSON.stringify({
      event: 'search-state-merge-summary',
      level: 'info',
      status: 'self_heal',
      base_projects: 0,
      batch_files: 14,
      batch_parse_failures: 1,
      merged_projects: 212,
    })
    expect(renderSummary(selfHeal)).toContain('| Status | self_heal |')
    // The aggregated parse-failure count the per-batch log.warn lines
    // never totaled, now a row a reader can see.
    expect(renderSummary(selfHeal)).toContain('| Batch parse failures | 1 |')
    expect(renderSummary(selfHeal)).toContain('| Result | ⚠️ self_heal |')
    expect(renderSummary(selfHeal)).not.toContain('| Result | ❌')

    const guardTripped = JSON.stringify({
      event: 'search-state-merge-summary',
      level: 'error',
      status: 'guard_tripped',
      base_projects: 60,
      batch_files: 0,
      batch_parse_failures: 0,
      merged_projects: 0,
    })
    expect(renderSummary(guardTripped)).toContain('| Status | guard_tripped |')
    expect(renderSummary(guardTripped)).toContain('| Base projects | 60 |')
    expect(renderSummary(guardTripped)).toContain('| Result | 🛑 guard_tripped |')
    expect(renderSummary(guardTripped)).not.toContain('| Result | ✅')
  })
})

describe('render-ci-step-summary.mjs renderSummary - pr-verifier-summary (the PR Verifier check record)', () => {
  it('renders the pr-verifier-summary status split: pass, skip, fail, and unknown', () => {
    // Shape scripts/pr-verifier-summary.mjs's runCli sends through
    // log.summary(): buildPrVerifierSummaryRecord's keys, all bounded
    // primitives (a status vocabulary word, the job key, the checked
    // vocabulary, the repository name). `pass` is a green verify job
    // that measured both title and body present; `skip` is the
    // job-level `if:` gate correctly rejecting a fork PR (the
    // by-design outcome, info level, never a fail - the same polarity
    // the alert-issue-summary record carries for its gate-skipped
    // majority); `fail` is a failed or cancelled job; `unknown` is
    // the caller's absent-value default.
    const pass = JSON.stringify({
      event: 'pr-verifier-summary',
      level: 'info',
      status: 'pass',
      job: 'verify',
      checked: 'both',
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(pass)).toContain('| Status | pass |')
    expect(renderSummary(pass)).toContain('| Job | verify |')
    expect(renderSummary(pass)).toContain('| Check outcome | both |')
    expect(renderSummary(pass)).toContain('| Repository | kubestellar/console-kb |')
    expect(renderSummary(pass)).toContain('| Result | \u2705 pass |')

    // `skip` is the fork-PR gate working as designed: a named state,
    // not a failure, and never a green-read either.
    const skip = JSON.stringify({
      event: 'pr-verifier-summary',
      level: 'info',
      status: 'skip',
      job: 'verify',
      checked: 'unknown',
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(skip)).toContain('| Status | skip |')
    expect(renderSummary(skip)).toContain('| Check outcome | unknown |')
    expect(renderSummary(skip)).toContain('| Result | \u23ed\ufe0f skip |')
    expect(renderSummary(skip)).not.toContain('| Result | \u2705 pass |')

    // `fail` is a failed or cancelled job: the PR's verify duty
    // unperformed by that run, whatever the checked leg carries.
    const fail = JSON.stringify({
      event: 'pr-verifier-summary',
      level: 'error',
      status: 'fail',
      job: 'verify',
      checked: 'fail',
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(fail)).toContain('| Status | fail |')
    expect(renderSummary(fail)).toContain('| Check outcome | fail |')
    expect(renderSummary(fail)).toContain('| Result | \u274c fail |')

    // `unknown` (the caller's absent-value default) must never read
    // as a pass.
    const unknown = JSON.stringify({
      event: 'pr-verifier-summary',
      level: 'error',
      status: 'unknown',
      job: 'verify',
      checked: 'unknown',
      repository: 'kubestellar/console-kb',
    })
    expect(renderSummary(unknown)).toContain('| Status | unknown |')
    expect(renderSummary(unknown)).toContain('| Result | \u2753 unknown |')
    expect(renderSummary(unknown)).not.toContain('| Result | \u2705')
  })
})

describe('render-ci-step-summary.mjs renderSummary - mission-branch-sweep-summary (the #4571 sweeper record)', () => {
  it('renders the mission-branch-sweep-summary mode split: dry-run, applied, and delete-failed', () => {
    // Shape scripts/sweep-mission-branches.mjs's log.summary() calls
    // emit: both modes carry the same record shape (deleted/failed
    // ride the dry-run record as 0, because a dry run deletes
    // nothing, so the KNOWN_EVENTS table renders no absent-field
    // rows). `dry-run` always passes (it deletes nothing by design);
    // `applied` passes when every classified delete succeeded;
    // `delete-failed` fails because a ref stayed live (the next run
    // re-classifies it, so the failure is the signal, not noise).
    const dryRun = JSON.stringify({
      event: 'mission-branch-sweep-summary',
      level: 'info',
      mode: 'dry-run',
      total: 87,
      deletable: 78,
      deleted: 0,
      failed: 0,
      kept: 9,
      durationMs: 4210,
    })
    expect(renderSummary(dryRun)).toContain('| Mode | dry-run |')
    expect(renderSummary(dryRun)).toContain('| Mission refs found | 87 |')
    expect(renderSummary(dryRun)).toContain('| Deletable | 78 |')
    expect(renderSummary(dryRun)).toContain('| Deleted (apply only) | 0 |')
    expect(renderSummary(dryRun)).toContain('| Kept | 9 |')
    expect(renderSummary(dryRun)).toContain('| Result | \u2705 dry-run |')

    const applied = JSON.stringify({
      event: 'mission-branch-sweep-summary',
      level: 'info',
      mode: 'apply',
      total: 87,
      deletable: 78,
      deleted: 78,
      failed: 0,
      kept: 9,
      durationMs: 61230,
    })
    expect(renderSummary(applied)).toContain('| Mode | apply |')
    expect(renderSummary(applied)).toContain('| Deleted (apply only) | 78 |')
    expect(renderSummary(applied)).toContain('| Delete failures (apply only) | 0 |')
    expect(renderSummary(applied)).toContain('| Result | \u2705 applied |')

    const deleteFailed = JSON.stringify({
      event: 'mission-branch-sweep-summary',
      level: 'error',
      mode: 'apply',
      total: 87,
      deletable: 78,
      deleted: 76,
      failed: 2,
      kept: 9,
      durationMs: 59800,
    })
    expect(renderSummary(deleteFailed)).toContain('| Delete failures (apply only) | 2 |')
    expect(renderSummary(deleteFailed)).toContain('| Result | \u274c delete-failed |')
    expect(renderSummary(deleteFailed)).not.toContain('| Result | \u2705')
  })
})
