/**
 * alert-canary.test.mjs
 *
 * Unit tests for scripts/lib/alert-canary.mjs's pure helpers: the
 * liveness-window math, the canary-status vocabulary, the count-query
 * argv, and the alarm body. These pin the contract the future canary
 * workflow step (spec 5 in the scheduled-workflow-failure runbook's
 * "Prevention" section) consumes, so the wiring step carries no inline
 * logic of its own and cannot silently drift from the tested half.
 *
 * Guard list (each assertion exists because its failure mode is a
 * false all-clear, the failure class this canary exists to prevent):
 *   - the watched file is the alert workflow itself, never any other
 *     workflow (counting anything else reports a healthy alert while
 *     the alert is dead);
 *   - the query argv scopes --workflow to that file, keeps --limit 100
 *     past gh's 20-run default, and projects to a single count;
 *   - the window boundary is second-precision ISO so string
 *     comparison against gh's createdAt values cannot mis-order;
 *   - the status vocabulary distinguishes pass / stale (the detected
 *     state) / query_error (never a clean or stale window);
 *   - the alarm body names the file, the offline-coverage consequence,
 *     the three never-runs failure modes, the workflows URL, the
 *     runbook link, and the canary run URL, and is a single line.
 */
import { describe, it, expect } from 'vitest'
import {
  ALERT_WORKFLOW_FILE,
  DEFAULT_WINDOW_HOURS,
  alertHealthStatus,
  buildCountArgv,
  buildHealthArgv,
  buildCanarySummaryRecord,
  CANARY_ACTION_VOCABULARY,
  CANARY_SUMMARY_ROWS,
  canaryActionCoheres,
  canaryStatus,
  countJq,
  healthJq,
  isCanaryActionValue,
  isPatrolLivenessValue,
  PATROL_LIVENESS_VOCABULARY,
  renderAlertHealthBody,
  renderCanaryBody,
  windowCutoffIso,
} from '../lib/alert-canary.mjs'

const BASE = {
  repository: 'kubestellar/console-kb',
  githubServerUrl: 'https://github.com',
  canaryRunId: '47618887175',
  windowHours: '24',
}

describe('ALERT_WORKFLOW_FILE', () => {
  it('names the alert workflow, not any other workflow', () => {
    expect(ALERT_WORKFLOW_FILE).toBe('scheduled-workflow-failure-issue.yml')
  })
})

describe('buildCountArgv', () => {
  it('scopes the query to the alert workflow with a 100-run limit and a windowed count projection', () => {
    const since = '2026-12-06T17:00:00Z'
    const argv = buildCountArgv('kubestellar/console-kb', since)
    expect(argv[0]).toBe('gh')
    expect(argv).toContain('run')
    expect(argv).toContain('list')
    expect(argv).toContain('--repo')
    expect(argv).toContain('kubestellar/console-kb')
    expect(argv).toContain('--workflow')
    expect(argv).toContain('scheduled-workflow-failure-issue.yml')
    expect(argv).toContain('--limit')
    expect(argv).toContain('100')
    expect(argv).toContain('--json')
    expect(argv).toContain('createdAt')
    // The projection must be a WINDOWED length, not a conclusion filter
    // (#4077): the alert's runs are overwhelmingly `skipped`, so
    // filtering on any conclusion cannot answer "did it run" — but
    // without the createdAt >= cutoff comparison the count is the
    // newest-100 page's length and reads 100 for a dead workflow too.
    expect(argv).toContain(countJq(since))
    expect(argv).not.toContain('. | length')
    expect(argv.filter((a) => a === '--workflow')).toHaveLength(1)
  })

  it('bakes the cutoff into the projection so a run older than the window cannot count', () => {
    const since = '2026-12-06T17:00:00Z'
    expect(countJq(since)).toBe(
      `[.[] | select(.createdAt >= "2026-12-06T17:00:00Z")] | length`,
    )
    // The comparison string must be second-precision (windowCutoffIso's
    // shape): a millisecond-carrying boundary mis-orders against gh's
    // createdAt strings.
    expect(countJq(windowCutoffIso(24, new Date('2026-12-07T17:00:00.999Z')))).toContain(
      '2026-12-06T17:00:00Z',
    )
    // A windowless argv (legacy callers only) keeps the old projection.
    expect(buildCountArgv('kubestellar/console-kb')).toContain('. | length')
  })

  it('honors an explicit workflow override and limit', () => {
    const argv = buildCountArgv('kubestellar/console-kb', '2026-12-06T17:00:00Z', 'some-other.yml', 50)
    expect(argv).toContain('some-other.yml')
    expect(argv).toContain('50')
    expect(argv).not.toContain('100')
  })
})

describe('windowCutoffIso', () => {
  it('subtracts whole hours from the given clock at second precision', () => {
    const now = new Date('2026-12-06T18:00:00.250Z')
    expect(windowCutoffIso(24, now)).toBe('2026-12-05T18:00:00Z')
    expect(windowCutoffIso(1, now)).toBe('2026-12-06T17:00:00Z')
  })

  it('drops milliseconds so the boundary compares against gh createdAt strings without mis-ordering', () => {
    const cutoff = windowCutoffIso(24, new Date('2026-12-06T18:00:00.999Z'))
    expect(cutoff).toBe('2026-12-05T18:00:00Z')
    expect(cutoff).not.toMatch(/\.\d/)
  })
})

describe('canaryStatus', () => {
  it('maps a positive count to pass', () => {
    expect(canaryStatus('100')).toBe('pass')
    expect(canaryStatus(1)).toBe('pass')
  })

  it('maps zero to stale, the detected state, not an error', () => {
    expect(canaryStatus('0')).toBe('stale')
    expect(canaryStatus(0)).toBe('stale')
  })

  it('maps the literal unknown and any non-numeric value to query_error', () => {
    expect(canaryStatus('unknown')).toBe('query_error')
    expect(canaryStatus('')).toBe('query_error')
    expect(canaryStatus('NaN')).toBe('query_error')
    expect(canaryStatus('-3')).toBe('query_error')
    expect(canaryStatus('1.5')).toBe('pass')
  })
})

describe('healthJq / buildHealthArgv (issue #4268)', () => {
  it('projects the failure/total pair with the window boundary baked in', () => {
    const since = '2026-12-06T17:00:00Z'
    expect(healthJq(since)).toBe(
      '[.[] | select(.createdAt >= "2026-12-06T17:00:00Z")] ' +
        'as $w | ([($w[] | select(.conclusion == "failure" or .conclusion == "startup_failure"))] | length | tostring) ' +
        '+ "/" + ($w | length | tostring)',
    )
  })

  it('counts startup_failure beside failure: a run stuck there keeps the liveness count alive', () => {
    // The exact combination this mode exists for: the alert runs
    // (liveness pass) but every run concludes startup_failure. The
    // projection must select both conclusions.
    expect(healthJq('2026-12-06T17:00:00Z')).toContain('.conclusion == "failure"')
    expect(healthJq('2026-12-06T17:00:00Z')).toContain('.conclusion == "startup_failure"')
  })

  it('scopes the health argv to the alert workflow, reading both createdAt and conclusion', () => {
    const argv = buildHealthArgv('kubestellar/console-kb', '2026-12-06T17:00:00Z')
    expect(argv[0]).toBe('gh')
    expect(argv).toEqual(
      expect.arrayContaining(['run', 'list', '--repo', 'kubestellar/console-kb', '--workflow', 'scheduled-workflow-failure-issue.yml']),
    )
    // Both fields the projection consumes: the window boundary and
    // the conclusion vocabulary.
    expect(argv).toContain('createdAt,conclusion')
    expect(argv[argv.length - 1]).toBe(healthJq('2026-12-06T17:00:00Z'))
    // The same 100-run ceiling the liveness query carries.
    expect(argv).toContain('100')
  })

  it('has no windowless legacy arm: the health question is meaningless without a window', () => {
    expect(buildHealthArgv('kubestellar/console-kb').length).toBe(13)
  })

  it('honors an explicit workflow override and limit', () => {
    const argv = buildHealthArgv('kubestellar/console-kb', '2026-12-06T17:00:00Z', 'some-other.yml', 50)
    expect(argv).toContain('some-other.yml')
    expect(argv).toContain('50')
  })
})

describe('alertHealthStatus - the health verdict vocabulary (issue #4268)', () => {
  it('maps a positive failure count over a positive total to failing, the detected state', () => {
    expect(alertHealthStatus('2', '100')).toBe('failing')
    expect(alertHealthStatus(1, 55)).toBe('failing')
  })

  it('maps zero failures over a non-zero total to pass: skipped is the alert\'s healthy conclusion', () => {
    // The alert runs overwhelmingly `skipped`; a window of nothing but
    // skipped/green runs is the healthy shape, not a failing one.
    expect(alertHealthStatus('0', '100')).toBe('pass')
    expect(alertHealthStatus(0, 55)).toBe('pass')
  })

  it('maps an empty window (total 0) to pass here: zero runs at all is the LIVENESS step\'s alarm', () => {
    // The polarity split with canaryStatus: an empty window means the
    // trigger is dead - the existing Check-alert-ran step owns that
    // alarm. A health alarm on an empty window would double-file that
    // step's tracker with different wording.
    expect(alertHealthStatus('0', '0')).toBe('pass')
  })

  it('maps the literal unknown or a non-numeric pair to query_error, never a pass or failing verdict', () => {
    expect(alertHealthStatus('unknown', '100')).toBe('query_error')
    expect(alertHealthStatus('2', 'unknown')).toBe('query_error')
    expect(alertHealthStatus('', '100')).toBe('query_error')
    expect(alertHealthStatus('2', '')).toBe('query_error')
    expect(alertHealthStatus('NaN', '100')).toBe('query_error')
    expect(alertHealthStatus('-3', '100')).toBe('query_error')
    expect(alertHealthStatus('2', '-3')).toBe('query_error')
    expect(alertHealthStatus(undefined, undefined)).toBe('query_error')
  })
})

describe('renderAlertHealthBody (issue #4268)', () => {
  it('names the counts, the running-but-not-filing consequence, the failure modes, both URLs and the runbook', () => {
    const body = renderAlertHealthBody({ ...BASE, failureCount: '3', totalRuns: '100' })
    expect(body).toContain('3 of the alert workflow\'s last 100 run(s)')
    expect(body).toContain('running but NOT filing')
    expect(body).toContain('self-listing boundary')
    // The job-level failure modes, never the never-runs modes the
    // liveness body names: naming "disabled" or "broken trigger list"
    // here would send an operator hunting for a trigger that is
    // provably alive (the liveness step counted these runs).
    expect(body).toContain('npm ci')
    expect(body).toContain('dedup')
    expect(body).not.toContain('60 days of repository inactivity')
    expect(body).not.toContain('broken `on.workflow_run.workflows` list')
    // The links: the watched workflow's Actions URL and the runbook.
    expect(body).toContain('https://github.com/kubestellar/console-kb/actions/workflows/scheduled-workflow-failure-issue.yml')
    expect(body).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    // The canary's own run URL.
    expect(body).toContain('https://github.com/kubestellar/console-kb/actions/runs/47618887175')
  })

  it('renders a single line, matching the plain --body usage of the alarm branch', () => {
    const body = renderAlertHealthBody({ ...BASE, failureCount: '1', totalRuns: '4' })
    expect(body.endsWith('\n')).toBe(true)
    expect(body.slice(0, -1)).not.toContain('\n')
  })

  it('carries the given window hours and an explicit workflow file', () => {
    const body = renderAlertHealthBody({
      ...BASE,
      workflowFile: 'some-other.yml',
      windowHours: '12',
      failureCount: '1',
      totalRuns: '2',
    })
    expect(body).toContain('last 12h')
    expect(body).toContain('some-other.yml')
  })
})

describe('renderCanaryBody', () => {
  it('names the file, the offline-coverage consequence, the failure modes, both URLs and the runbook', () => {
    const body = renderCanaryBody(BASE)
    expect(body).toContain('`scheduled-workflow-failure-issue.yml`')
    expect(body).toContain('every job-level failure alert it files is offline')
    expect(body).toContain('disabled (60 days of repository inactivity)')
    expect(body).toContain('broken `on.workflow_run.workflows` list')
    expect(body).toContain('watch-list name that no longer matches')
    expect(body).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/scheduled-workflow-failure-issue.yml',
    )
    expect(body).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(body).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/47618887175',
    )
    expect(body).toContain('last 24h')
  })

  it('renders a single line, matching the plain --body usage of the alarm branch', () => {
    const body = renderCanaryBody(BASE)
    expect(body.endsWith('\n')).toBe(true)
    expect(body.slice(0, -1)).not.toContain('\n')
  })

  it('carries the given window hours and an explicit workflow file', () => {
    const body = renderCanaryBody({ ...BASE, workflowFile: 'other.yml', windowHours: '12' })
    expect(body).toContain('`other.yml`')
    expect(body).toContain('last 12h')
  })
})

describe('DEFAULT_WINDOW_HOURS', () => {
  it('is 24h, a same-day detection window for a workflow that triggers on every source completion', () => {
    expect(DEFAULT_WINDOW_HOURS).toBe(24)
  })
})

describe('buildCanarySummaryRecord', () => {
  // The canary's outcome record (the patrol-summary shape applied one
  // workflow short): without it the canary job's green runs leave
  // nothing grep-able behind, so a clean window, a detected stale
  // alert/patrol, and a dead query are indistinguishable from the job
  // log alone. Every guard here exists because its failure mode is a
  // false all-clear for the alerting layer's own watchdog.

  it('maps pass to info level and keeps the count textual', () => {
    const record = buildCanarySummaryRecord({ status: 'pass', runCount: '100' })
    expect(record.level).toBe('info')
    expect(record.status).toBe('pass')
    // run_count stays a string: 0-vs-unknown must stay distinguishable
    // to anything parsing the record numerically, the same rule
    // buildPatrolSummaryRecord's run_count carries.
    expect(record.run_count).toBe('100')
    expect(typeof record.run_count).toBe('string')
    expect(record.window_hours).toBe(24)
    expect(record.action).toBe('unknown')
  })

  it('maps stale to info level: the detected state, not a canary failure', () => {
    // The alarm branch belongs to the workflow's issue/comment steps;
    // the record must not pre-judge a stale window as an error.
    const record = buildCanarySummaryRecord({ status: 'stale', runCount: '0' })
    expect(record.level).toBe('info')
    expect(record.status).toBe('stale')
    expect(record.run_count).toBe('0')
  })

  it('maps query_error to error level and keeps the literal unknown count', () => {
    // The polarity rule: a dead query must never read as a clean or a
    // stale window. RUN_COUNT is the literal "unknown" after a failed
    // query so the record cannot be mistaken for a clean zero.
    const record = buildCanarySummaryRecord({ status: 'query_error', runCount: 'unknown' })
    expect(record.level).toBe('error')
    expect(record.status).toBe('query_error')
    expect(record.run_count).toBe('unknown')
  })

  it('carries the given window hours and action', () => {
    const record = buildCanarySummaryRecord({
      status: 'stale',
      runCount: '0',
      windowHours: 12,
      action: 'issue',
    })
    expect(record.window_hours).toBe(12)
    expect(record.action).toBe('issue')
  })

  it('defaults the patrol_liveness leg to the literal unknown, never success', () => {
    // The absent-measurement polarity (the tap #978 shape): the
    // patrol-liveness window is the canary's SECOND detector window,
    // and an unbound leg must read as unmeasured, never as
    // measured-clean - a future workflow edit that drops the binding
    // surfaces as "unknown" in the record instead of silently
    // converting every canary run into an all-clear for the patrol
    // window.
    const record = buildCanarySummaryRecord({ status: 'pass', runCount: '100' })
    expect(record.patrol_liveness).toBe('unknown')
    // And it stays a string: "unknown" must never parse as a number.
    expect(typeof record.patrol_liveness).toBe('string')
  })

  it('carries a measured patrol_liveness outcome through to the record', () => {
    const record = buildCanarySummaryRecord({
      status: 'pass',
      runCount: '100',
      patrolLiveness: 'success',
    })
    expect(record.patrol_liveness).toBe('success')
    // A detected patrol window (the patrol-liveness step's failure:
    // that step filed its tracker and exited 1) stays info level -
    // the alarm belongs to the step that filed it, the same
    // distinction the record's own "stale" status carries.
    const detected = buildCanarySummaryRecord({
      status: 'pass',
      runCount: '100',
      patrolLiveness: 'failure',
    })
    expect(detected.level).toBe('info')
    expect(detected.patrol_liveness).toBe('failure')
  })

  it('defaults both magnitude legs to the literal unknown, never a number (issue #4299)', () => {
    // The absent-measurement polarity applied to the counts: the
    // patrol-liveness and scheduled-staleness steps each publish a
    // count to $GITHUB_OUTPUT, and an unbound magnitude leg must read
    // as unmeasured - the literal "unknown", never a clean zero - so
    // a future workflow edit that drops the binding surfaces as
    // "unknown" instead of converting every canary run into an
    // all-clear magnitude.
    const record = buildCanarySummaryRecord({ status: 'pass', runCount: '100' })
    expect(record.patrol_run_count).toBe('unknown')
    expect(record.late_count).toBe('unknown')
    // And they stay strings: "unknown" must never parse as a number.
    expect(typeof record.patrol_run_count).toBe('string')
    expect(typeof record.late_count).toBe('string')
  })

  it('carries measured magnitude legs through to the record, keeping their textual form', () => {
    // A bound count keeps its caller-given form through String(...):
    // the digit-only shape the steps' -gt 0 / -eq 0 guards publish,
    // so the record's magnitude matches the step log's own number.
    const record = buildCanarySummaryRecord({
      status: 'pass',
      runCount: '100',
      patrolLiveness: 'success',
      patrolRunCount: '2',
      scheduledStaleness: 'failure',
      lateCount: '3',
    })
    expect(record.patrol_run_count).toBe('2')
    expect(record.late_count).toBe('3')
    // A detected third window (the scheduled-staleness step's failure
    // - that step filed its tracker and exited 1) keeps the record at
    // info level: the alarm belongs to the step that filed it, the
    // same distinction the patrol_liveness leg carries.
    expect(record.level).toBe('info')
  })

  it('defaults the fourth window\'s magnitude legs to the literal unknown, never a number', () => {
    // The alert-health window's pair (the #4299 magnitude class one
    // window later): the health step publishes failure_count/total to
    // $GITHUB_OUTPUT ahead of its -eq 0 guard, and an unbound
    // magnitude leg must read as unmeasured - the literal "unknown",
    // never a clean zero - so a future workflow edit that drops the
    // binding surfaces as "unknown" instead of converting every
    // canary run into an all-clear magnitude for the health window.
    const record = buildCanarySummaryRecord({ status: 'pass', runCount: '100' })
    expect(record.alert_failure_count).toBe('unknown')
    expect(record.alert_total_runs).toBe('unknown')
    // And they stay strings: "unknown" must never parse as a number.
    expect(typeof record.alert_failure_count).toBe('string')
    expect(typeof record.alert_total_runs).toBe('string')
  })

  it('carries the health window\'s measured pair through to the record, keeping its textual form', () => {
    // The pair a measured health window publishes: the failing count
    // over the window total, both digit-only (the count mode's
    // `failure_count=<N>` / `total=<M>` lines). The pair is the
    // verdict's denominator story - failure_count=0 over total=0 is
    // the liveness step's alarm, failure_count=0 over total=100 a
    // measured-clean fleet - so both legs ride the record together.
    const record = buildCanarySummaryRecord({
      status: 'pass',
      runCount: '100',
      alertHealth: 'success',
      alertFailureCount: '0',
      alertTotalRuns: '55',
    })
    expect(record.alert_failure_count).toBe('0')
    expect(record.alert_total_runs).toBe('55')
    // A detected health window (the alert-health step's failure: that
    // step filed its tracker and exited 1) keeps the record at info
    // level with its magnitude beside it - the alarm belongs to the
    // step that filed it, the same distinction every window leg
    // carries.
    const detected = buildCanarySummaryRecord({
      status: 'pass',
      runCount: '100',
      alertHealth: 'failure',
      alertFailureCount: '7',
      alertTotalRuns: '55',
    })
    expect(detected.level).toBe('info')
    expect(detected.alert_failure_count).toBe('7')
    expect(detected.alert_total_runs).toBe('55')
  })
})

describe('isPatrolLivenessValue', () => {
  it('accepts every step-outcome word plus unknown, and nothing else', () => {
    // The vocabulary guard's contract: the four conclusions an
    // Actions step outcome context can carry, plus the unbound leg's
    // literal - a mis-bound env var must fail the mode rather than
    // ride the record as though it were measured.
    for (const value of PATROL_LIVENESS_VOCABULARY) {
      expect(isPatrolLivenessValue(value), `value ${value}`).toBe(true)
    }
    expect(PATROL_LIVENESS_VOCABULARY).toEqual([
      'success',
      'failure',
      'skipped',
      'cancelled',
      'unknown',
    ])
    expect(isPatrolLivenessValue('pass')).toBe(false)
    expect(isPatrolLivenessValue('')).toBe(false)
    expect(isPatrolLivenessValue('SUCCESS')).toBe(false)
    expect(isPatrolLivenessValue(undefined)).toBe(false)
  })
})

describe('CANARY_SUMMARY_ROWS', () => {
  it('renders the record keys in table order with stable labels', () => {
    // The (record key, table label) pairs live beside the record
    // builder so the in-process table the CLI appends and the
    // registry-driven table render-ci-step-summary.mjs posts from a
    // tee'd log cannot drift apart (the PATROL_SUMMARY_ROWS
    // convention).
    expect(CANARY_SUMMARY_ROWS).toEqual([
      ['status', 'Status'],
      ['run_count', 'Runs in window'],
      ['patrol_liveness', 'Patrol liveness'],
      ['scheduled_staleness', 'Scheduled-set staleness'],
      ['late_count', 'Overdue workflows'],
      ['patrol_run_count', 'Patrol runs in window'],
      ['alert_health', 'Alert health'],
      ['alert_failure_count', 'Alert runs failing'],
      ['alert_total_runs', 'Alert runs in window'],
      ['window_hours', 'Window (h)'],
      ['action', 'Action'],
    ])
  })

  it('names every key the record builder emits (no silent table hole)', () => {
    const record = buildCanarySummaryRecord({ status: 'pass', runCount: '1' })
    const rowKeys = CANARY_SUMMARY_ROWS.map(([key]) => key)
    // `level` is the only record key without a row: the renderer's
    // result icon derives from status, so the table never needs it.
    expect(Object.keys(record).filter((k) => k !== 'level')).toEqual(rowKeys)
  })
})

describe('CANARY_ACTION_VOCABULARY / isCanaryActionValue', () => {
  it('accepts the two filing words, the measured did-nothing word, the reserved dead-query word, and unknown - nothing else', () => {
    // The run-wide action leg's vocabulary guard (issue #4249's fold,
    // the #4238 PATROL_ACTION class): the words the workflow's own
    // writing sites produce (issue/comment from the alarm branches,
    // none from the pass arm the workflow half will write) plus the
    // two reserved words (skipped for the alarm-steps-skipped state,
    // unknown for the absent measurement). A value outside the set
    // is a typo'd binding and must fail the mode rather than ride
    // the record as though it were measured.
    expect(CANARY_ACTION_VOCABULARY).toEqual([
      'none',
      'issue',
      'comment',
      'skipped',
      'unknown',
    ])
    for (const value of CANARY_ACTION_VOCABULARY) {
      expect(isCanaryActionValue(value), `value ${value}`).toBe(true)
    }
    expect(isCanaryActionValue('comet')).toBe(false)
    expect(isCanaryActionValue('')).toBe(false)
    expect(isCanaryActionValue('NONE')).toBe(false)
    expect(isCanaryActionValue('clean_window')).toBe(false)
    expect(isCanaryActionValue(undefined)).toBe(false)
  })
})

describe('canaryActionCoheres - the status/action pair check keyed on the workflow\'s step gating', () => {
  // Every pair a wired run can produce, per the alert-canary.yml
  // gating: the alert-liveness step runs first (a pass status means
  // its alarm never ran), the patrol-liveness step runs after a
  // successful alert step (so a filing on a pass status can only be
  // the patrol window's alarm, which reads patrol_liveness failure),
  // and a failed alert step skips the patrol step entirely.

  it('pass pairs none, skipped and unknown for any patrol_liveness', () => {
    for (const action of ['none', 'skipped', 'unknown']) {
      for (const leg of ['success', 'failure', 'skipped', 'unknown']) {
        expect(
          canaryActionCoheres({ status: 'pass', action, patrolLiveness: leg }),
          `pass+${action}/${leg}`,
        ).toBe(true)
      }
    }
  })

  it('pass pairs a filing ONLY when the patrol window detected (patrol_liveness failure)', () => {
    // The one reachable writer of a filing action on a pass-status
    // run is the patrol-liveness step's alarm; anything else is a
    // crossed binding.
    expect(
      canaryActionCoheres({ status: 'pass', action: 'comment', patrolLiveness: 'failure' }),
    ).toBe(true)
    expect(
      canaryActionCoheres({ status: 'pass', action: 'issue', patrolLiveness: 'failure' }),
    ).toBe(true)
    for (const leg of ['success', 'skipped', 'cancelled', 'unknown']) {
      expect(
        canaryActionCoheres({ status: 'pass', action: 'comment', patrolLiveness: leg }),
        `pass+comment/${leg}`,
      ).toBe(false)
      expect(
        canaryActionCoheres({ status: 'pass', action: 'issue', patrolLiveness: leg }),
        `pass+issue/${leg}`,
      ).toBe(false)
    }
  })

  it('pass pairs a filing when the scheduled-set window detected (scheduled_staleness failure, the third leg #4256 landed)', () => {
    // The scheduled-staleness step's alarm is the second independent
    // writer of a filing on a pass-status run: it runs after a
    // successful alert step and its alarm fires while the alert
    // window stays green (issue #4256's detector). Before the third
    // leg was conditioned into the pair check, the first real
    // staleness detection would have been refused as a crossed
    // binding - the record step exiting 1 on the canary's own
    // successful detection.
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'comment',
        patrolLiveness: 'success',
        scheduledStaleness: 'failure',
      }),
    ).toBe(true)
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'issue',
        patrolLiveness: 'success',
        scheduledStaleness: 'failure',
      }),
    ).toBe(true)
    // A green third window is not a writer: with both liveness legs
    // green, a filing on a pass status stays a crossed binding.
    for (const leg of ['success', 'skipped', 'cancelled', 'unknown']) {
      expect(
        canaryActionCoheres({
          status: 'pass',
          action: 'comment',
          patrolLiveness: 'failure',
          scheduledStaleness: leg,
        }),
        `pass+comment/failure-${leg}`,
      ).toBe(true)
      expect(
        canaryActionCoheres({
          status: 'pass',
          action: 'comment',
          patrolLiveness: 'success',
          scheduledStaleness: leg,
        }),
        `pass+comment/success-${leg}`,
      ).toBe(leg === 'failure')
    }
  })

  it('pass pairs a filing when the health window detected (both liveness legs skipped, the fourth writer)', () => {
    // The alert-health step's alarm (spec 16, issue #4268) is the
    // third independent writer of a filing on a pass-status run,
    // and the reachability shape is unique among the three: the
    // health step runs SECOND (after a successful alert-liveness
    // step, before patrol-liveness), so its detected exit 1 SKIPS
    // both later windows - the wired record of the first real
    // health detection reads patrol_liveness skipped,
    // scheduled_staleness skipped and CANARY_ACTION the health
    // step's own filing. Before the health outcome was conditioned
    // into the pair check, that record was refused as a crossed
    // binding - the record step exiting 1 on the canary's own
    // successful detection, with no emission (the #4263 refusal
    // shape, one window over).
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'comment',
        patrolLiveness: 'skipped',
        scheduledStaleness: 'skipped',
        alertHealth: 'failure',
      }),
    ).toBe(true)
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'issue',
        patrolLiveness: 'skipped',
        scheduledStaleness: 'skipped',
        alertHealth: 'failure',
      }),
    ).toBe(true)
    // Without the health outcome leg, the both-skipped pair stays
    // a crossed binding: no writer of a filing can reach it.
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'issue',
        patrolLiveness: 'skipped',
        scheduledStaleness: 'skipped',
      }),
    ).toBe(false)
    // A health window that measured green is not a writer either:
    // only its detected state writes a filing.
    expect(
      canaryActionCoheres({
        status: 'pass',
        action: 'issue',
        patrolLiveness: 'skipped',
        scheduledStaleness: 'skipped',
        alertHealth: 'success',
      }),
    ).toBe(false)
  })

  it('stale pairs the two filings and unknown, never none or skipped (the invisible-filing shape)', () => {
    // A stale window's alarm branch always reached its write (the
    // write precedes the gh call it precedes), so none/skipped on a
    // stale status means a run that filed reading as an idle run.
    for (const action of ['issue', 'comment', 'unknown']) {
      expect(canaryActionCoheres({ status: 'stale', action }), `stale+${action}`).toBe(true)
    }
    expect(canaryActionCoheres({ status: 'stale', action: 'none' })).toBe(false)
    expect(canaryActionCoheres({ status: 'stale', action: 'skipped' })).toBe(false)
  })

  it('query_error pairs unknown and skipped only (the dead alert query skips the patrol step, so nothing could have filed)', () => {
    expect(canaryActionCoheres({ status: 'query_error', action: 'unknown' })).toBe(true)
    expect(canaryActionCoheres({ status: 'query_error', action: 'skipped' })).toBe(true)
    for (const action of ['none', 'issue', 'comment']) {
      expect(
        canaryActionCoheres({ status: 'query_error', action }),
        `query_error+${action}`,
      ).toBe(false)
    }
  })

  it('an unknown action keeps every status (the one-sided rule: unmeasured, not wrong)', () => {
    for (const status of ['pass', 'stale', 'query_error', 'garbage']) {
      expect(
        canaryActionCoheres({ status, action: 'unknown' }),
        `${status}+unknown`,
      ).toBe(true)
    }
  })

  it('a status outside the vocabulary is not this check\'s to judge (the passthrough contract is unchanged)', () => {
    // The CLI's existing contract for an unexpected CANARY_STATUS
    // passes it through to the record and exits 1 after the
    // emission; the coherence check must not pre-empt it.
    expect(canaryActionCoheres({ status: 'garbage', action: 'none' })).toBe(true)
    expect(canaryActionCoheres({ status: 'garbage', action: 'issue' })).toBe(true)
  })
})
