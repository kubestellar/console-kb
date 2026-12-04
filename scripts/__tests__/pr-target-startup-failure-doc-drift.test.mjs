/**
 * Documentation-drift invariants for the `pull_request_target`
 * `startup_failure` burst incident class documented in
 * runbooks/incident-response-scheduled-workflow-failure.md.
 *
 * The runbook's "Incident class: correlated `startup_failure` bursts
 * across all four `pull_request_target` workflows" section makes four
 * verifiable claims about files in this repository:
 *
 *   1. Exactly four workflows in .github/workflows/ trigger on
 *      `pull_request_target` (pr-verifier.yml, greetings.yml, ai-fix.yml,
 *      copilot-automation.yml). If a fifth is added, or one of these stops
 *      using that trigger, the runbook's "all four" framing is stale.
 *   2. The automated alert (scheduled-workflow-failure-issue.yml) gates on
 *      `conclusion == 'failure'` only, which is why it cannot see the
 *      bursts. If someone adds a `startup_failure` arm to that alert,
 *      the runbook's "not covered by the automated alert" claim must be
 *      updated in the same change — this test forces that pairing.
 *   3. pr-verifier.yml is self-contained (no external `uses:` workflow
 *      call), which is the evidence separating the burst class from the
 *      #3336 pin-drift class.
 *   4. The runbook section exists and carries the incident table.
 *
 * The 2026-11-09 and 2026-12-04 bursts were diagnosed from GitHub's
 * Actions API; the facts about this repository's own files are the part
 * that can silently rot, so they are pinned here. Pure filesystem reads:
 * no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure.md')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const ALERT_WORKFLOW = join(WORKFLOWS_DIR, 'scheduled-workflow-failure-issue.yml')

const PR_TARGET_WORKFLOWS = [
  'pr-verifier.yml',
  'greetings.yml',
  'ai-fix.yml',
  'copilot-automation.yml',
]

function readWorkflow(name) {
  return readFileSync(join(WORKFLOWS_DIR, name), 'utf-8')
}

function workflowsUsingTrigger(trigger) {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .filter((name) => {
      const body = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8')
      // Trigger key at top level of the `on:` block, not a nested mention
      // in a comment or elsewhere. A bare `pull_request_target:` line,
      // possibly followed by `types:`/`branches:` on subsequent lines.
      return new RegExp(`^\\s{0,2}${trigger}:`, 'm').test(body)
    })
    .sort()
}

describe('pull_request_target startup_failure burst runbook drift guards', () => {
  const runbook = readFileSync(RUNBOOK, 'utf-8')

  it('documents the burst incident class with its evidence table', () => {
    expect(runbook).toContain(
      'Incident class: correlated `startup_failure` bursts across all four `pull_request_target` workflows',
    )
    expect(runbook).toContain('2026-11-09 16:46:54-16:47:25')
    expect(runbook).toContain('2026-12-04 02:55:46-02:56:24')
  })

  it('lists exactly the four workflows that trigger on pull_request_target', () => {
    expect(workflowsUsingTrigger('pull_request_target')).toEqual(
      [...PR_TARGET_WORKFLOWS].sort(),
    )
  })

  it('documents all four pull_request_target workflow files by name', () => {
    for (const name of PR_TARGET_WORKFLOWS) {
      expect(runbook).toContain(`\`${name}\``)
    }
  })

  it('keeps the pr-verifier self-containment evidence true: no external workflow_call', () => {
    // #3441 replaced the reusable-workflow call with a self-contained
    // check. The runbook's "not the #3336 pin-drift class" argument rests
    // on this. `uses: owner/repo/...workflow.yml@ref` is the reusable
    // call shape; an action `uses:` (no .yml path) is fine.
    const body = readWorkflow('pr-verifier.yml')
    const reusableCall = /uses:\s*[\w.-]+\/[\w.-]+\/[^@\s]+\.yml\s*@/
    expect(reusableCall.test(body)).toBe(false)
  })

  it('keeps the "alert sees these bursts" claim true: alert gates on failure and startup_failure', () => {
    // The runbook and docs/slo.md claim the alert now covers the burst
    // class via a `startup_failure` arm. If this test fails because that
    // arm was removed, update the runbook's Prevention section and
    // slo.md's follow-up paragraph in the same change so they stop
    // claiming coverage.
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    expect(alert).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(alert).toContain("github.event.workflow_run.conclusion == 'startup_failure'")
    // The four pull_request_target workflow names stay on the watch list
    // so the startup_failure arm has bursts to see.
    for (const name of ['PR Verifier', 'Greetings', 'AI Fix with Copilot', 'Copilot PR Automation']) {
      expect(alert).toContain(`"${name}"`)
    }
  })

  it('records the burst class in docs/slo.md follow-up section', () => {
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A second alert blind spot was confirmed on 2026-12-04')
    expect(slo).toContain('`startup_failure` bursts')
  })

  it('cross-links the runbook from runbooks/README.md', () => {
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('correlated `startup_failure` bursts')
  })
})
