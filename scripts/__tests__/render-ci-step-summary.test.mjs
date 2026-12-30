/**
 * render-ci-step-summary.test.mjs
 *
 * render-ci-step-summary.mjs is a standalone CLI that turns the
 * bounded `summary()` JSON line already emitted by validate-schema.mjs
 * (`schema-validation-summary`) and test-kb-quality-ci.mjs
 * (`kb-quality-ci-summary`) into a GitHub-flavored markdown table
 * suitable for `$GITHUB_STEP_SUMMARY`. It exists because neither
 * validate-schema.yml nor kb-quality-enforcement.yml surfaces that
 * already-computed structured data to the job summary today — a
 * reviewer has to open raw step logs to find the JSON line by eye.
 *
 * These tests exercise the exported `renderSummary()` directly against
 * realistic mixed stdout (human-readable lines + the JSON summary
 * line), plus the "no summary present" fallback path so the CLI is
 * safe to call unconditionally from an `if: always()` step.
 */
import { describe, it, expect } from 'vitest'
import { renderSummary } from '../render-ci-step-summary.mjs'

describe('render-ci-step-summary.mjs renderSummary', () => {
  it('renders a passing schema-validation-summary as a markdown table', () => {
    const input = [
      '✅ fixes/foo.json: Valid kc-mission-v1',
      JSON.stringify({
        event: 'schema-validation-summary',
        level: 'info',
        trigger: 'changed-files',
        total: 1,
        validCount: 1,
        invalidCount: 0,
        durationMs: 12,
      }),
      '',
      '✅ All files passed schema validation.',
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Trigger | changed-files |')
    expect(out).toContain('| Total files | 1 |')
    expect(out).toContain('| Valid | 1 |')
    expect(out).toContain('| Invalid | 0 |')
    expect(out).toContain('| Duration (ms) | 12 |')
    expect(out).toContain('| Result | ✅ info |')
  })

  it('renders a failing schema-validation-summary with the error icon', () => {
    const input = JSON.stringify({
      event: 'schema-validation-summary',
      level: 'error',
      trigger: 'all',
      total: 2,
      validCount: 1,
      invalidCount: 1,
      durationMs: 30,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ error |')
    expect(out).toContain('| Invalid | 1 |')
  })

  it('renders a passing kb-quality-ci-summary as a markdown table', () => {
    const input = JSON.stringify({ event: 'kb-quality-ci-summary', total: 3, passed: 3, failed: 0 })

    const out = renderSummary(input)

    expect(out).toContain('| Total files | 3 |')
    expect(out).toContain('| Passed | 3 |')
    expect(out).toContain('| Failed | 0 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a failing kb-quality-ci-summary with the fail icon', () => {
    const input = JSON.stringify({ event: 'kb-quality-ci-summary', total: 2, passed: 1, failed: 1 })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ fail |')
  })

  it('uses the LAST matching summary line when more than one is present', () => {
    const input = [
      JSON.stringify({ event: 'kb-quality-ci-summary', total: 1, passed: 0, failed: 1 }),
      JSON.stringify({ event: 'kb-quality-ci-summary', total: 5, passed: 5, failed: 0 }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Total files | 5 |')
    expect(out).toContain('| Result | ✅ pass |')
    expect(out).not.toContain('| Total files | 1 |')
  })

  it('ignores unrelated JSON lines and non-JSON log noise', () => {
    const input = [
      'plain text line',
      JSON.stringify({ event: 'some-other-event', foo: 'bar' }),
      '{not valid json',
      JSON.stringify({ event: 'schema-validation-summary', level: 'info', trigger: 'all', total: 0, validCount: 0, invalidCount: 0, durationMs: 1 }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Total files | 0 |')
    expect(out).not.toContain('foo')
  })

  it('returns a placeholder message and does not throw when no summary line is present', () => {
    expect(() => renderSummary('nothing structured here\njust logs')).not.toThrow()
    expect(renderSummary('nothing structured here')).toContain('No structured CI summary line found')
  })

  it('returns the placeholder message for empty or undefined input', () => {
    expect(renderSummary('')).toContain('No structured CI summary line found')
    expect(renderSummary(undefined)).toContain('No structured CI summary line found')
  })

  it('renders a passing mission-safety-scan-summary as a markdown table', () => {
    const input = JSON.stringify({
      event: 'mission-safety-scan-summary',
      level: 'info',
      filesScanned: 4,
      errors: 0,
      warnings: 1,
      durationMs: 8,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Files scanned | 4 |')
    expect(out).toContain('| Errors | 0 |')
    expect(out).toContain('| Warnings | 1 |')
    expect(out).toContain('| Duration (ms) | 8 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a failing mission-safety-scan-summary with the fail icon', () => {
    const input = JSON.stringify({
      event: 'mission-safety-scan-summary',
      level: 'error',
      filesScanned: 2,
      errors: 1,
      warnings: 0,
      durationMs: 3,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders a passing mission-content-validation-summary as a markdown table', () => {
    const input = [
      '::warning file=fixes/cncf-install/install-foo.json::Image tag not pinned',
      JSON.stringify({
        event: 'mission-content-validation-summary',
        level: 'info',
        filesValidated: 3,
        errors: 0,
        warnings: 1,
        durationMs: 42,
      }),
      '',
      '=== Validation Summary ===',
      'Errors: 0',
      'Warnings: 1',
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Files validated | 3 |')
    expect(out).toContain('| Errors | 0 |')
    expect(out).toContain('| Warnings | 1 |')
    expect(out).toContain('| Duration (ms) | 42 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a failing mission-content-validation-summary with the fail icon', () => {
    const input = JSON.stringify({
      event: 'mission-content-validation-summary',
      level: 'error',
      filesValidated: 2,
      errors: 1,
      warnings: 0,
      durationMs: 7,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ fail |')
    expect(out).toContain('| Errors | 1 |')
  })

  it('renders the mission-content-validation-summary when --event names it explicitly', () => {
    // mission-content-validation.yml pipes the validation step's log
    // through `--event mission-content-validation-summary`; before the
    // event was registered in KNOWN_EVENTS this returned the placeholder
    // on every run (issue #3978).
    const input = JSON.stringify({
      event: 'mission-content-validation-summary',
      level: 'info',
      filesValidated: 1,
      errors: 0,
      warnings: 0,
      durationMs: 5,
    })

    const out = renderSummary(input, { event: 'mission-content-validation-summary' })

    expect(out).toContain('| Files validated | 1 |')
    expect(out).not.toContain('No structured CI summary line found')
  })

  it('renders a passing mission-freshness-audit-summary as a markdown table', () => {
    // Shape mission-freshness-audit.mjs's summary() call emits (#3977,
    // widened to the multi-directory scope by #4388), including the
    // ghAuth auth-mode marker.
    const input = [
      'auditing fixes/cncf-install,fixes/platform-install ...',
      JSON.stringify({
        event: 'mission-freshness-audit-summary',
        fixesDirs: 'fixes/cncf-install,fixes/platform-install',
        ghAuth: 'token',
        total: 120,
        current: 100,
        'stale-chart': 15,
        broken: 0,
        'stale-app': 4,
        'behind-prerelease': 1,
        unknown: 0,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Fixes dirs | fixes/cncf-install,fixes/platform-install |')
    expect(out).toContain('| GitHub auth | token |')
    expect(out).toContain('| Missions audited | 120 |')
    expect(out).toContain('| Current | 100 |')
    expect(out).toContain('| Stale chart pins | 15 |')
    expect(out).toContain('| Broken pins | 0 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders the legacy single-directory fixesDir row for a pre-#4388 summary line', () => {
    // An old artifact's summary line carries fixesDir (singular); the
    // renderer keeps the legacy row so re-rendering an old log does
    // not lose the scope record. The legacy field must not collide
    // with the new fixesDirs row when both are present.
    const input = JSON.stringify({
      event: 'mission-freshness-audit-summary',
      fixesDir: 'fixes/cncf-install',
      ghAuth: 'token',
      total: 1,
      current: 1,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Fixes dir (legacy) | fixes/cncf-install |')
    expect(out).toContain('| Missions audited | 1 |')
  })

  it('renders a mission-freshness-audit-summary with broken pins as a fail', () => {
    const input = JSON.stringify({
      event: 'mission-freshness-audit-summary',
      fixesDir: 'fixes/cncf-install',
      ghAuth: 'token',
      total: 3,
      current: 1,
      'stale-chart': 1,
      broken: 1,
      'stale-app': 0,
      'behind-prerelease': 0,
      unknown: 0,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Broken pins | 1 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders the mission-freshness-audit-summary when --event names it explicitly', () => {
    // Before the event was registered in KNOWN_EVENTS (issue #3998),
    // piping the audit's log through the renderer with
    // --event mission-freshness-audit-summary returned the placeholder.
    const input = JSON.stringify({
      event: 'mission-freshness-audit-summary',
      fixesDir: 'fixes/cncf-install',
      ghAuth: 'token',
      total: 1,
      current: 1,
      'stale-chart': 0,
      broken: 0,
      'stale-app': 0,
      'behind-prerelease': 0,
      unknown: 0,
    })

    const out = renderSummary(input, { event: 'mission-freshness-audit-summary' })

    expect(out).toContain('| Missions audited | 1 |')
    expect(out).not.toContain('No structured CI summary line found')
  })

  it('renders the mission-freshness-audit-summary with an anonymous auth row', () => {
    // The auth-mode row exists because an anonymous run (60/hour GitHub
    // budget vs ~100 non-Helm missions) reclassifies rate-limit misses
    // as `unknown`: the 2026-12-06 local pair read 13 vs 0 stale-app and
    // 93 vs 108 unknown minutes apart, and only the marker told them
    // apart. An anonymous count table must say so.
    const input = JSON.stringify({
      event: 'mission-freshness-audit-summary',
      fixesDir: 'fixes/cncf-install',
      ghAuth: 'anonymous',
      total: 200,
      current: 88,
      'stale-chart': 4,
      broken: 0,
      'stale-app': 0,
      'behind-prerelease': 0,
      unknown: 108,
    })

    const out = renderSummary(input)

    expect(out).toContain('| GitHub auth | anonymous |')
    expect(out).toContain('| Unknown | 108 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a passing cncf-mission-generation-summary as a markdown table', () => {
    // Shape generate-cncf-missions.mjs's per-batch summary() call emits.
    const input = [
      'Report written to: generation-report-0.md',
      JSON.stringify({
        event: 'cncf-mission-generation-summary',
        batchIndex: 0,
        projectsProcessed: 12,
        generated: 5,
        skipped: 7,
        errors: 0,
        durationMs: 9000,
      }),
    ].join('\n')

    const out = renderSummary(input)

    expect(out).toContain('| Batch | 0 |')
    expect(out).toContain('| Projects processed | 12 |')
    expect(out).toContain('| Mission PRs created | 5 |')
    expect(out).toContain('| Skipped | 7 |')
    expect(out).toContain('| Errors | 0 |')
    expect(out).toContain('| Duration (ms) | 9000 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a cncf-mission-generation-summary with errors as a fail', () => {
    const input = JSON.stringify({
      event: 'cncf-mission-generation-summary',
      batchIndex: 1,
      projectsProcessed: 4,
      generated: 0,
      skipped: 1,
      errors: 3,
      durationMs: 2500,
    })

    const out = renderSummary(input)

    expect(out).toContain('| Errors | 3 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('prepends a "### <title>" heading when --title is set', () => {
    const input = JSON.stringify({ event: 'kb-quality-ci-summary', total: 1, passed: 1, failed: 0 })

    const out = renderSummary(input, { title: 'KB Quality Enforcement Summary' })

    expect(out.startsWith('### KB Quality Enforcement Summary\n\n')).toBe(true)
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('prepends the title to the placeholder message when no summary line matches', () => {
    const out = renderSummary('no json here', { title: 'Schema Validation Summary' })

    expect(out.startsWith('### Schema Validation Summary\n\n')).toBe(true)
    expect(out).toContain('No structured CI summary line found')
  })

  it('narrows rendering to just the --event when multiple known events are present', () => {
    const input = [
      JSON.stringify({ event: 'kb-quality-ci-summary', total: 1, passed: 1, failed: 0 }),
      JSON.stringify({ event: 'schema-validation-summary', level: 'info', trigger: 'all', total: 2, validCount: 2, invalidCount: 0, durationMs: 5 }),
    ].join('\n')

    const out = renderSummary(input, { event: 'schema-validation-summary' })

    expect(out).toContain('| Trigger | all |')
    expect(out).not.toContain('| Total files | 1 |')
  })

  it('returns the placeholder when --event is set but no matching line is present', () => {
    const out = renderSummary('plain log line, no json', { event: 'mission-safety-scan-summary' })

    expect(out).toContain('No structured CI summary line found')
  })

  it('renders a passing jscpd-ratchet-summary (at baseline) as a markdown table', () => {
    const input = JSON.stringify({ event: 'jscpd-ratchet-summary', level: 'info', clones: 5, baseline: 5, status: 'pass' })

    const out = renderSummary(input)

    expect(out).toContain('| Clones found | 5 |')
    expect(out).toContain('| Baseline | 5 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a jscpd-ratchet-summary regression with the regression icon', () => {
    const input = JSON.stringify({ event: 'jscpd-ratchet-summary', level: 'error', clones: 8, baseline: 5, status: 'regression' })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ regression |')
  })

  it('renders a ratchet-down jscpd-ratchet-summary as a pass with the ratchet-down note', () => {
    const input = JSON.stringify({ event: 'jscpd-ratchet-summary', level: 'info', clones: 2, baseline: 5, status: 'ratchet-down' })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ✅ pass (ratchet down) |')
  })

  it('renders a clean exec-sites-ledger-summary as a markdown table', () => {
    const input = JSON.stringify({ event: 'exec-sites-ledger-summary', level: 'info', total: 7, missing: 0, stale: 0 })

    const out = renderSummary(input)

    expect(out).toContain('| Sites found | 7 |')
    expect(out).toContain('| Missing from ledger | 0 |')
    expect(out).toContain('| Stale entries | 0 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders a drifting exec-sites-ledger-summary with the drift icon', () => {
    const input = JSON.stringify({ event: 'exec-sites-ledger-summary', level: 'error', total: 3, missing: 1, stale: 2 })

    const out = renderSummary(input)

    expect(out).toContain('| Missing from ledger | 1 |')
    expect(out).toContain('| Stale entries | 2 |')
    expect(out).toContain('| Result | ❌ drift |')
  })

  // The patrol record's verdict keys on BOTH windows (#4189's review
  // finding): a stuck query_error riding a passing burst window is an
  // error-level record whose CLI exits 1, and must never render the
  // clean "✅ pass" the burst window alone would give it.
  it('renders a stuck query_error patrol record as a failure even on a passing burst window', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'error',
      status: 'pass',
      run_count: '0',
      stuck_status: 'query_error',
      stuck_run_count: 'unknown',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Stuck-queued status | query_error |')
    expect(out).toContain('| Runs stuck queued | unknown |')
    expect(out).toContain('| Result | ❌ stuck query_error |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  it('renders a burst-window query_error patrol record with the query_error icon', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'error',
      status: 'query_error',
      run_count: 'unknown',
      stuck_status: 'unknown',
      stuck_run_count: 'unknown',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Result | ❌ query_error |')
  })

  it('renders a detected stuck patrol record as a stuck incident, not a failure', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'info',
      status: 'pass',
      run_count: '0',
      stuck_status: 'stuck',
      stuck_run_count: '3',
      lookback_hours: 26,
      action: 'issue',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Result | 🚨 stuck |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  it('renders a clean two-window patrol record as a pass', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'info',
      status: 'pass',
      run_count: '0',
      stuck_status: 'clean',
      stuck_run_count: '0',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Stuck-queued status | clean |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  // The fourth window (#4311): an event-caller query_error riding a
  // passing burst window must render the error result, the same
  // both-window rule the stuck legs carry (#4189's finding), and a
  // detected event-caller window renders the incident marker.
  it('renders an event-caller query_error patrol record as a failure even on a passing burst window', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'error',
      status: 'pass',
      run_count: '0',
      stuck_status: 'clean',
      stuck_run_count: '0',
      unvalidated_status: 'clean',
      unvalidated_run_count: '0',
      event_caller_status: 'query_error',
      event_caller_run_count: 'unknown',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Event-caller status | query_error |')
    expect(out).toContain('| Event-caller startup failures | unknown |')
    expect(out).toContain('| Result | ❌ event-caller query_error |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  it('renders a detected event-caller patrol record as the event-caller incident, not a failure', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'info',
      status: 'pass',
      run_count: '0',
      stuck_status: 'clean',
      stuck_run_count: '0',
      unvalidated_status: 'clean',
      unvalidated_run_count: '0',
      event_caller_status: 'detected',
      event_caller_run_count: '5',
      event_caller_action: 'issue',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Event-caller startup failures | 5 |')
    expect(out).toContain('| Event-caller arm action | issue |')
    expect(out).toContain('| Result | 🚨 event-caller |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  // The fifth window (#4532): a stuck-inprogress query_error riding a
  // passing burst window must render the error result, the same
  // both-window rule the stuck and event-caller legs carry (#4189's
  // finding), and a detected stuck-inprogress window renders the
  // incident marker.
  it('renders a stuck-inprogress query_error patrol record as a failure even on a passing burst window', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'error',
      status: 'pass',
      run_count: '0',
      stuck_status: 'clean',
      stuck_run_count: '0',
      stuck_inprogress_status: 'query_error',
      stuck_inprogress_run_count: 'unknown',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Stuck-inprogress status | query_error |')
    expect(out).toContain('| Runs stuck in_progress | unknown |')
    expect(out).toContain('| Result | ❌ stuck-inprogress query_error |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  it('renders a detected stuck-inprogress patrol record as the stuck-inprogress incident, not a failure', () => {
    const input = JSON.stringify({
      event: 'startup-failure-patrol-summary',
      level: 'info',
      status: 'pass',
      run_count: '0',
      stuck_status: 'clean',
      stuck_run_count: '0',
      stuck_inprogress_status: 'stuck',
      stuck_inprogress_run_count: '2',
      stuck_inprogress_action: 'issue',
      lookback_hours: 26,
      action: 'none',
    })

    const out = renderSummary(input)

    expect(out).toContain('| Runs stuck in_progress | 2 |')
    expect(out).toContain('| Stuck-inprogress arm action | issue |')
    expect(out).toContain('| Result | 🚨 stuck-inprogress |')
    expect(out).not.toContain('| Result | ✅ pass |')
  })

  it('renders the close audit at its baseline as violations-warn, and a fresh breach as the breach result (issue #4229)', () => {
    // The steady state over the recorded war debt: the settled census
    // at its committed baseline keeps the warn result nothing reading
    // this table today depends on.
    const steady = JSON.stringify({
      event: 'burst-tracker-close-audit-summary',
      level: 'warn',
      status: 'violations',
      trackers: 2,
      closes: 7,
      violations: 6,
      baseline: 6,
      breach: 0,
    })
    expect(renderSummary(steady)).toContain('| Result | ⚠️ violations |')
    expect(renderSummary(steady)).toContain('| Settled-violation baseline | 6 |')
    expect(renderSummary(steady)).toContain('| New violations (breach) | 0 |')

    // The one event the audit exists to catch: a breach beyond the
    // baseline reads the error-level result, not the steady state's
    // warn result.
    const breach = JSON.stringify({
      event: 'burst-tracker-close-audit-summary',
      level: 'error',
      status: 'violations',
      trackers: 2,
      closes: 8,
      violations: 7,
      baseline: 6,
      breach: 1,
    })
    expect(renderSummary(breach)).toContain('| Result | ❌ breach |')
    expect(renderSummary(breach)).toContain('| New violations (breach) | 1 |')
  })
})
