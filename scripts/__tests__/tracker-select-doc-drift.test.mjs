/**
 * tracker-select-doc-drift.test.mjs
 *
 * Pins the runbook's record of the `select-tracker` mode (spec 11 in
 * runbooks/incident-response-scheduled-workflow-failure/
 * prevention-specs.md) against both stale directions, the lesson
 * console's #25601 review caught: a spec that records
 * "landed, not yet wired" must flip when the wiring lands, and a
 * spec that records the wiring must not survive the mode's removal.
 *
 * The mode is the script half of issue #4156 (this repository's
 * instance of the accepted console-marketplace#1245 ruling); the
 * five-site rewiring and the copy-identity drift gate landed on top
 * of it, so the spec now records the wired state. The pin flipped in
 * the same PR as the rewiring - the same pin-then-flip pattern spec
 * 1's landing used.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SPECS = readFileSync(
  join(__dirname, '../../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md'),
  'utf8',
)
const WORKFLOWS_DIR = join(__dirname, '..', '..', '.github', 'workflows')

function workflowBodies() {
  return ['scheduled-workflow-failure-issue.yml', 'alert-canary.yml', 'startup-failure-patrol.yml'].map(
    (name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf8'),
  )
}

describe('tracker-select doc drift guards', () => {
  it('spec 11 exists and names the mode, the issue, and the ruling', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('`select-tracker`')
    expect(spec11).toContain('#4156')
    expect(spec11).toContain('console-marketplace#1245')
    expect(spec11).toContain('scripts/lib/tracker-select.mjs')
    expect(spec11).toContain('scripts/workflow-failure-notify.mjs')
  })

  it('spec 11 records both halves as landed (the mode exists in the CLI, the workflows invoke it)', () => {
    const cli = readFileSync(join(__dirname, '..', 'workflow-failure-notify.mjs'), 'utf8')
    expect(cli).toContain("case 'select-tracker'")
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    // The flip: the paragraph no longer carries the script-half-only
    // wording (the "Script half landed, workflow half not yet wired"
    // banner is gone), and names both landed halves.
    expect(spec11).toContain('**Landed** (both halves')
    expect(spec11).not.toContain('not yet wired')
    expect(spec11).not.toContain('No workflow invokes the mode at this head')
  })

  it('the five named sites invoke the mode in their workflow files (the wired state)', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    const sites = [
      'scheduled-workflow-failure-issue.yml',
      'alert-canary.yml',
      'startup-failure-patrol.yml',
    ]
    for (const site of sites) {
      expect(spec11).toContain(site)
    }
    for (const body of workflowBodies()) {
      expect(body).toContain('workflow-failure-notify.mjs select-tracker')
    }
    // The census the spec records: one site in the alert, four in the
    // canary (the #4256 scheduled-staleness step added the third, the
    // #4268 alert-health step the fourth), six in the patrol (the
    // spec 13 stuck-queued step added the sixth, the spec 14
    // merged-without-validation step added the seventh, the spec 18
    // event-caller step added the eighth, the spec 23 stuck-inprogress
    // step issue #4528 landed added the ninth) - eleven invocations
    // total.
    const total = workflowBodies().reduce(
      (sum, body) => sum + body.split('workflow-failure-notify.mjs select-tracker').length - 1,
      0,
    )
    expect(total).toBe(11)
  })

  it('spec 11 records the drift gate that landed with the rewiring', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('check_workflow_inline_drift.py')
    expect(spec11).toContain('workflow-inline-drift')
    expect(spec11).toContain('warning-only')
    const gate = readFileSync(join(__dirname, '..', 'check_workflow_inline_drift.py'), 'utf8')
    expect(gate).toContain('WARNING_ONLY = True')
  })

  it('spec 11 records the env-binding rule (env.SEARCH_TITLE, never --arg, never interpolation)', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('env.SEARCH_TITLE')
    expect(spec11).toContain('never `--arg`')
  })
})
