/**
 * patrol-canary.test.mjs
 *
 * Unit tests for scripts/lib/patrol-canary.mjs's pure helpers: the
 * watched-file constant, the runs-endpoint URL, the liveness-status
 * vocabulary and the alarm body. These pin the contract the future
 * patrol-liveness step of alert-canary.yml (issue #4135's workflow
 * half) consumes, so the wiring step carries no inline logic of its
 * own and cannot silently drift from the tested half - the same
 * lib-first shape scripts/__tests__/alert-canary.test.mjs established
 * for the alert canary's own two modes.
 *
 * Guard list (each assertion exists because its failure mode is a
 * false all-clear for the burst class's only detector - the failure
 * class this canary exists to prevent):
 *   - the watched file is the patrol workflow itself, never any other
 *     workflow (counting the alert's runs would report a healthy
 *     patrol while the patrol is dead: the #4135 finding);
 *   - the query URL scopes to that file's runs endpoint, states the
 *     window once server-side as an open-ended `created=<ISO>..*`
 *     range, and keeps `per_page=1` so the count is the API's own
 *     `.total_count`, exact no matter how many runs the window holds
 *     (a fetched-page count is capped by whatever limit fetched it);
 *   - the status vocabulary distinguishes pass / stale (the detected
 *     state) / query_error (never a clean or stale window), through
 *     the same shared rule the alert canary and the patrol use;
 *   - the alarm body names the patrol file, the burst class it is
 *     the only detector for, the schedule-trigger failure modes (NOT
 *     the alert's `workflow_run` wording, which would misdirect
 *     triage at a trigger the patrol does not have), the workflows
 *     URL, the runbook link and the canary run URL, and is a single
 *     line.
 */
import { describe, it, expect } from 'vitest'
import {
  PATROL_WORKFLOW_FILE,
  DEFAULT_WINDOW_HOURS,
  buildPatrolRunsUrl,
  patrolCanaryStatus,
  renderPatrolCanaryBody,
} from '../lib/patrol-canary.mjs'

const BASE = {
  repository: 'kubestellar/console-kb',
  githubServerUrl: 'https://github.com',
  canaryRunId: '48246413770',
  windowHours: '24',
}

describe('PATROL_WORKFLOW_FILE', () => {
  it('names the patrol workflow, not the alert workflow or any other workflow', () => {
    // The #4135 finding: the alert canary counts the ALERT's runs, so
    // a patrol canary that drifted to the same file would re-open the
    // exact one-workflow-short hole it exists to close.
    expect(PATROL_WORKFLOW_FILE).toBe('startup-failure-patrol.yml')
    expect(PATROL_WORKFLOW_FILE).not.toBe('scheduled-workflow-failure-issue.yml')
    expect(PATROL_WORKFLOW_FILE).not.toBe('alert-canary.yml')
  })
})

describe('buildPatrolRunsUrl', () => {
  it('scopes the query to the patrol workflow\'s runs endpoint with a server-side window and per_page=1', () => {
    const url = buildPatrolRunsUrl('kubestellar/console-kb', '2026-12-08T23:40:00Z')
    expect(url).toBe(
      'repos/kubestellar/console-kb/actions/workflows/startup-failure-patrol.yml/runs' +
        '?created=2026-12-08T23:40:00Z..*&per_page=1',
    )
    // The window is stated once, server-side, as an open-ended range:
    // no client-side clock filter has to agree with a server boundary.
    expect(url).toMatch(/created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\.\.\*/)
    // per_page=1 keeps one run body on the wire while .total_count
    // stays exact: the count is the server's own total, not a page
    // length (the page-ceiling class a fetched-page count re-opens).
    expect(url).toContain('per_page=1')
  })

  it('bakes the patrol file into the URL, so a caller cannot silently point it at another workflow', () => {
    const url = buildPatrolRunsUrl('kubestellar/console-kb', '2026-12-08T23:40:00Z')
    expect(url).toContain('actions/workflows/startup-failure-patrol.yml/runs')
    expect(url).not.toContain('scheduled-workflow-failure-issue.yml')
  })
})

describe('patrolCanaryStatus', () => {
  it('maps a positive count to pass', () => {
    expect(patrolCanaryStatus('1')).toBe('pass')
    expect(patrolCanaryStatus(2)).toBe('pass')
  })

  it('maps zero to stale, the detected state, not an error', () => {
    // Zero patrol runs in the window is the alarm condition the
    // workflow step acts on (file + exit 1); the count query itself
    // succeeded, so the mode must not treat it as its own failure.
    expect(patrolCanaryStatus('0')).toBe('stale')
    expect(patrolCanaryStatus(0)).toBe('stale')
  })

  it('maps the literal unknown and any non-numeric value to query_error', () => {
    expect(patrolCanaryStatus('unknown')).toBe('query_error')
    expect(patrolCanaryStatus('')).toBe('query_error')
    expect(patrolCanaryStatus('NaN')).toBe('query_error')
    expect(patrolCanaryStatus('-3')).toBe('query_error')
  })
})

describe('renderPatrolCanaryBody', () => {
  it('names the file, the only-detector consequence, the failure modes, both URLs and the runbook', () => {
    const body = renderPatrolCanaryBody(BASE)
    expect(body).toContain('`startup-failure-patrol.yml`')
    expect(body).toContain('burst class is unwatched')
    expect(body).toContain('the patrol is the only detector')
    expect(body).toContain('disabled (60 days of')
    expect(body).toContain('`schedule:` trigger')
    expect(body).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/startup-failure-patrol.yml',
    )
    expect(body).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(body).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/48246413770',
    )
    expect(body).toContain('last 24h')
  })

  it('does not carry the alert workflow\'s failure-mode wording: the patrol has no workflow_run trigger', () => {
    // Telling an operator to check a `workflow_run.workflows` list the
    // patrol does not have would send them hunting for a trigger that
    // cannot be the cause (the tap's patrol-canary-body Case 9).
    const body = renderPatrolCanaryBody(BASE)
    expect(body).not.toContain('workflow_run')
    expect(body).not.toContain('workflow_run.workflows')
  })

  it('renders a single line, matching the plain --body usage of the alarm branch', () => {
    const body = renderPatrolCanaryBody(BASE)
    expect(body.endsWith('\n')).toBe(true)
    expect(body.slice(0, -1)).not.toContain('\n')
  })

  it('carries the given window hours', () => {
    const body = renderPatrolCanaryBody({ ...BASE, windowHours: '12' })
    expect(body).toContain('last 12h')
  })

  it('renders an explicit workflow file override for the pin that the default never silently changes', () => {
    const body = renderPatrolCanaryBody({ ...BASE, patrolWorkflowFile: 'other-patrol.yml' })
    expect(body).toContain('`other-patrol.yml`')
  })
})

describe('DEFAULT_WINDOW_HOURS', () => {
  it('is 24h, one daily patrol slot plus schedule jitter slack', () => {
    expect(DEFAULT_WINDOW_HOURS).toBe(24)
  })
})
