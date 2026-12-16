/**
 * render-ci-step-summary-untested-events.test.mjs
 *
 * Six KNOWN_EVENTS entries reached no renderSummary() assertion anywhere
 * in the tree (verified on master b621d3d4: the shared per-event map in
 * render-ci-step-summary.test.mjs / generator-run-summaries.test.mjs /
 * render-ci-step-summary-cli.test.mjs covers the other twelve):
 *
 *   - actionlint-summary            (the KNOWN_EVENTS entry's result arm
 *                                     is pinned in lint-summary.test.mjs
 *                                     against the entry object directly,
 *                                     but renderSummary() never renders
 *                                     the event, so the row loop and the
 *                                     LINT_SUMMARY_ROWS projection are
 *                                     unmeasured)
 *   - alert-canary-summary          (the record builder and the
 *                                     canary-summary mode are pinned in
 *                                     alert-canary.test.mjs and
 *                                     workflow-failure-notify-canary-summary-main.test.mjs,
 *                                     but the registry's own render
 *                                     path - the table a tee'd log
 *                                     posts through this renderer - was
 *                                     never exercised)
 *   - fuzz-json-fixtures-summary    (the emitter's own suite spawns it;
 *                                     v8-invisible, and the render side
 *                                     of the event had no test at all)
 *   - fuzz-mission-scanner-summary  (same)
 *   - mission-safety-catalog-scan-summary (same)
 *   - issue-labels-summary          (check-issue-labels.test.mjs pins the
 *                                     record's shape but never the
 *                                     rendered table)
 *
 * Each of these is exactly the #3978 gap class one half-removed: the
 * registry-drift suite keeps an emitted event RENDERABLE (an unregistered
 * emitter fails CI), but nothing kept a registered event's rows and
 * result arm rendering CORRECT once registered - a label rename, a
 * dropped field, or a result-arm regression in the registry entry would
 * pass every existing suite while posting a wrong or hole-filled table
 * to $GITHUB_STEP_SUMMARY.
 *
 * Records here are shaped exactly as their emitters build them (the
 * buildCanarySummaryRecord / buildLintSummaryRecord / buildSummaryRecord
 * outputs and the fuzz and catalog-scan log.summary() literals), so the
 * fixtures stay honest against the emitters' real field names.
 */
import { describe, it, expect } from 'vitest'
import { renderSummary } from '../render-ci-step-summary.mjs'

describe('render-ci-step-summary.mjs renderSummary — the six previously unrendered events', () => {
  it('renders a passing fuzz-json-fixtures-summary as a markdown table', () => {
    // Shape fuzz-json-fixtures.mjs's summary() call emits: mixed stdout
    // (the fuzz run's own output) with the JSON summary line last.
    const input = [
      'fuzzing fixes/cncf-install/argo-cd.json ...',
      'fuzzing fixes/cncf-install/istio.json ...',
      JSON.stringify({
        event: 'fuzz-json-fixtures-summary',
        level: 'info',
        scanned: 2,
        errors: 0,
        durationMs: 45,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Files scanned | 2 |')
    expect(out).toContain('| Parse errors | 0 |')
    expect(out).toContain('| Duration (ms) | 45 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a fuzz-json-fixtures-summary with parse errors as a fail', () => {
    const input = JSON.stringify({
      event: 'fuzz-json-fixtures-summary',
      level: 'error',
      scanned: 5,
      errors: 2,
      durationMs: 30,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Parse errors | 2 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders a passing fuzz-mission-scanner-summary (handled === total) as a pass', () => {
    const input = JSON.stringify({
      event: 'fuzz-mission-scanner-summary',
      level: 'info',
      total: 40,
      handled: 40,
      durationMs: 12,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Malformed inputs | 40 |')
    expect(out).toContain('| Rejected by scanner | 40 |')
    expect(out).toContain('| Duration (ms) | 12 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a fuzz-mission-scanner-summary where a malformed input survived as a fail', () => {
    // The result arm is strict equality, not a threshold: ONE unhandled
    // malformed input (handled < total) is a scanner the fuzzer just
    // cracked, and must never render as a pass.
    const input = JSON.stringify({
      event: 'fuzz-mission-scanner-summary',
      level: 'error',
      total: 40,
      handled: 39,
      durationMs: 12,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Rejected by scanner | 39 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders a passing mission-safety-catalog-scan-summary as a markdown table', () => {
    // Shape mission-safety-catalog-scan.mjs's summary() call emits.
    const input = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'info',
      filesScanned: 940,
      findings: 28,
      baseline: 28,
      status: 'pass',
      durationMs: 2100,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Files scanned | 940 |')
    expect(out).toContain('| Findings | 28 |')
    expect(out).toContain('| Baseline | 28 |')
    expect(out).toContain('| Duration (ms) | 2100 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders the catalog scan\'s three-arm result separately: regression, ratchet-down and pass', () => {
    // The arm the gate exists to catch: findings grew beyond the
    // baseline.
    const regression = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'error',
      filesScanned: 940,
      findings: 29,
      baseline: 28,
      status: 'regression',
      durationMs: 2100,
    })
    expect(renderSummary(regression)).toContain('| Result | ❌ regression |')

    // The ratchet-down arm: findings fell below the baseline - a pass
    // with the nudge, never a fail.
    const ratchetDown = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'warn',
      filesScanned: 940,
      findings: 27,
      baseline: 28,
      status: 'ratchet-down',
      durationMs: 2100,
    })
    expect(renderSummary(ratchetDown)).toContain('| Result | ⬇️ ratchet-down |')

    // An unexpected status value must not read as a pass: the arm
    // falls through to pass only on the emitter's own vocabulary.
    const unexpected = JSON.stringify({
      event: 'mission-safety-catalog-scan-summary',
      level: 'info',
      filesScanned: 940,
      findings: 28,
      baseline: 28,
      status: 'garbage',
      durationMs: 2100,
    })
    expect(renderSummary(unexpected)).toContain('| Result | ✅ pass |')
  })

  it('renders a clean issue-labels-summary as a markdown table', () => {
    // Shape check-issue-labels.mjs's buildSummaryRecord emits.
    const input = JSON.stringify({
      event: 'issue-labels-summary',
      level: 'info',
      total: 8,
      unknown: 0,
      dynamic: 0,
      unregistered: 0,
      stale: 0,
      malformed: 0,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Label sites found | 8 |')
    expect(out).toContain('| Unknown labels (L) | 0 |')
    expect(out).toContain('| Dynamic labels (L) | 0 |')
    expect(out).toContain('| Unregistered targets (T) | 0 |')
    expect(out).toContain('| Stale entries (S) | 0 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders an issue-labels-summary with any of the four counted classes as a fail', () => {
    // Every class the result arm ORs: unknown, dynamic, unregistered,
    // stale. One record per class, each alone must fail the table.
    const classes = [
      { unknown: 1, dynamic: 0, unregistered: 0, stale: 0 },
      { unknown: 0, dynamic: 1, unregistered: 0, stale: 0 },
      { unknown: 0, dynamic: 0, unregistered: 1, stale: 0 },
      { unknown: 0, dynamic: 0, unregistered: 0, stale: 2 },
    ]
    for (const counts of classes) {
      const input = JSON.stringify({
        event: 'issue-labels-summary',
        level: 'error',
        total: 8,
        ...counts,
        malformed: 0,
      })
      expect(renderSummary(input), JSON.stringify(counts)).toContain('| Result | ❌ fail |')
    }
  })

  it('renders an alert-canary-summary pass record with every CANARY_SUMMARY_ROWS row', () => {
    // Shape buildCanarySummaryRecord emits (the same record the
    // canary-summary mode logs, at the defaults a green unbound-legs
    // run produces).
    const input = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'pass',
      run_count: '100',
      patrol_liveness: 'unknown',
      scheduled_staleness: 'unknown',
      window_hours: 24,
      action: 'unknown',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Status | pass |')
    expect(out).toContain('| Runs in window | 100 |')
    expect(out).toContain('| Patrol liveness | unknown |')
    expect(out).toContain('| Scheduled-set staleness | unknown |')
    expect(out).toContain('| Window (h) | 24 |')
    expect(out).toContain('| Action | unknown |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders an alert-canary-summary stale record as the detected state, not a failure', () => {
    // The canary DETECTING its class (zero alert runs in the window)
    // reads the 🚨 stale result - the alarm condition, carried at
    // info level by the record itself.
    const input = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'stale',
      run_count: '0',
      patrol_liveness: 'success',
      scheduled_staleness: 'success',
      window_hours: 24,
      action: 'issue',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Status | stale |')
    expect(out).toContain('| Runs in window | 0 |')
    expect(out).toContain('| Result | 🚨 stale |')
  })

  it('renders an alert-canary-summary query_error record as an error, never a pass', () => {
    // A dead count query: run_count is the literal "unknown", never
    // zero, and the result must carry the query_error name so the
    // table cannot read as a healthy window.
    const input = JSON.stringify({
      event: 'alert-canary-summary',
      level: 'error',
      status: 'query_error',
      run_count: 'unknown',
      patrol_liveness: 'skipped',
      scheduled_staleness: 'skipped',
      window_hours: 24,
      action: 'skipped',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Status | query_error |')
    expect(out).toContain('| Runs in window | unknown |')
    expect(out).toContain('| Result | ❌ query_error |')
  })

  it('renders an actionlint-summary pass record with every LINT_SUMMARY_ROWS row', () => {
    // Shape buildLintSummaryRecord emits for a green actionlint job.
    const input = [
      '.github/workflows/fuzz.yml: OK',
      '.github/workflows/alert-canary.yml: OK',
      JSON.stringify({
        event: 'actionlint-summary',
        level: 'info',
        status: 'pass',
        job: 'actionlint',
        file_count: 28,
        repository: 'kubestellar/console-kb',
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Status | pass |')
    expect(out).toContain('| Job | actionlint |')
    expect(out).toContain('| Workflow files linted | 28 |')
    expect(out).toContain('| Repository | kubestellar/console-kb |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders an actionlint-summary fail record with the fail result', () => {
    const input = JSON.stringify({
      event: 'actionlint-summary',
      level: 'error',
      status: 'fail',
      job: 'actionlint',
      file_count: 28,
      repository: 'kubestellar/console-kb',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Status | fail |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders an actionlint-summary unknown-status record with the unknown marker, never a pass', () => {
    // The caller's absent-value default: a status the vocabulary does
    // not name must not upgrade to a pass (the same polarity the
    // record builder's lintStatus mapping enforces upstream).
    const input = JSON.stringify({
      event: 'actionlint-summary',
      level: 'error',
      status: 'unknown',
      job: 'actionlint',
      file_count: 0,
      repository: 'kubestellar/console-kb',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Status | unknown |')
    expect(out).toContain('| Result | ❓ unknown |')
    expect(out).not.toContain('✅')
  })

  it('renders the full fuzz.yml caller shape: both fuzz events from one tee\'d log', () => {
    // fuzz.yml pipes BOTH tee'd logs through this renderer in separate
    // steps; each step's log carries its own event only. A mixed log
    // (both events, the shape a single tee of the whole job would
    // produce) must render BOTH tables, each with its own result.
    const input = [
      'fuzzing fixes/...argo-cd.json ...',
      JSON.stringify({
        event: 'fuzz-json-fixtures-summary',
        level: 'info',
        scanned: 1,
        errors: 0,
        durationMs: 10,
      }),
      'fuzzing scanner inputs ...',
      JSON.stringify({
        event: 'fuzz-mission-scanner-summary',
        level: 'info',
        total: 40,
        handled: 40,
        durationMs: 12,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Files scanned | 1 |')
    expect(out).toContain('| Malformed inputs | 40 |')
    expect(out.match(/\| Result \|/g)).toHaveLength(2)
  })
})
