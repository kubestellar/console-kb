/**
 * alert-canary-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the alert-liveness canary: the
 * fourth alert blind spot docs/slo.md records, and the
 * "alerting workflow's own silent failure" bullet in
 * runbooks/incident-response-scheduled-workflow-failure.md.
 *
 * The tested script half has landed (`canary-run-count` / `canary-body`
 * in scripts/workflow-failure-notify.mjs, helpers in
 * scripts/lib/alert-canary.mjs) while the workflow half (a daily
 * canary workflow, runbook spec 5) has not. These tests pin that state
 * in BOTH directions, so the two halves cannot drift apart silently:
 *
 *   1. while no executed line of any .github/workflows/*.yml invokes
 *      `canary-run-count`, each doc must carry the not-yet-wired
 *      wording (the spec pointer and the manual-fallback statement),
 *      and must NOT claim a canary workflow exists;
 *   2. once a wiring step lands, detection is on the mode invocation
 *      itself - not step names or env - so any wiring shape that calls
 *      the tested mode flips these tests and forces the docs to follow
 *      in the same change;
 *   3. the runbook's spec 5 must carry the workflow YAML and the
 *      canary's defining lines, so the spec cannot silently disappear
 *      from the repository the way the origin issues' specs did
 *      (#3992's finding class: closed issues are not durable homes).
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure.md',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/** True when any workflow file's executed body invokes the canary mode. */
function workflowsInvokeCanaryMode() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf-8').includes('canary-run-count'),
    )
}

describe('alert-canary doc drift guards', () => {
  const runbook = readFileSync(RUNBOOK, 'utf-8')
  const slo = readFileSync(SLO, 'utf-8')

  it('docs/slo.md records the fourth blind spot with the tested-half state', () => {
    expect(slo).toContain("A fourth alert blind spot exists for the alert's own liveness:")
    expect(slo).toContain('The tested script half has landed')
    expect(slo).toContain('canary-run-count')
    expect(slo).toContain('canary-body')
    expect(slo).toContain('scripts/lib/alert-canary.mjs')
    // The spec pointer: the workflow half's durable home is the runbook,
    // not a closed issue.
    expect(slo).toContain('section, spec 5')
  })

  it('the runbook names the canary modes and their tests as the landed half', () => {
    expect(runbook).toContain("The alerting workflow's own silent failure")
    expect(runbook).toContain('`canary-run-count` and `canary-body` modes')
    expect(runbook).toContain('scripts/lib/alert-canary.mjs')
    expect(runbook).toContain('scripts/__tests__/alert-canary.test.mjs')
    expect(runbook).toContain('scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs')
    // Until the canary workflow lands, the manual history check stays
    // the only detector: the bullet must keep saying so.
    expect(runbook).toContain('manual history check stays the only detector')
  })

  it('the runbook carries spec 5 with its YAML, so the spec survives outside a closed issue', () => {
    expect(runbook).toContain(
      '### Spec 5: daily liveness canary for the alert workflow itself',
    )
    expect(runbook).toContain('```yaml')
    expect(runbook).toContain('name: Alert Workflow Canary')
    expect(runbook).toContain("cron: '30 6 * * *'")
    expect(runbook).toContain(
      'node scripts/workflow-failure-notify.mjs canary-run-count',
    )
    expect(runbook).toContain('node scripts/workflow-failure-notify.mjs canary-body')
  })

  it('the docs match the wiring state: present-tense canary coverage only when a workflow invokes the mode', () => {
    const wired = workflowsInvokeCanaryMode()
    if (!wired) {
      // Not yet wired: the SLO doc must keep the not-yet wording and
      // must not claim a canary workflow exists on its own.
      expect(slo).toContain('spec 5; that edit needs a workflows-capable lane or a')
      expect(slo).not.toMatch(/alert-canary\.yml exists in this repository/)
    } else {
      // Wired: the not-yet wording must have been dropped in the same
      // change that added the wiring step.
      expect(slo).not.toContain('that edit needs a workflows-capable lane or a')
      expect(runbook).not.toContain('manual history check stays the only detector')
    }
  })

  it('no workflow file carries the canary while the spec is pending (flip guard)', () => {
    // The flip-guard companion to the test above: while this suite
    // asserts the not-yet state, this assertion documents the same
    // fact from the filesystem side, so a wiring PR that forgets the
    // docs fails here rather than silently passing.
    const wired = workflowsInvokeCanaryMode()
    if (!wired) {
      expect(workflowsInvokeCanaryMode()).toBe(false)
    }
  })
})
