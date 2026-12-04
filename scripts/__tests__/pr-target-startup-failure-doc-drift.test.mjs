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
 *   2. The automated alert (scheduled-workflow-failure-issue.yml) cannot
 *      see the bursts: its `workflow_run` events are only delivered for
 *      source runs that actually started jobs, so the `startup_failure`
 *      arm added by #3972 never fires. The runbook, docs/slo.md and
 *      runbooks/README.md must keep saying the class is NOT covered until
 *      a detector that queries the Actions API exists — its spec is
 *      carried in-repo by the runbook's "Prevention (spec tracked in this
 *      runbook, not implemented)" section, item 1 (originally issue
 *      #3980, now closed) — this test forces that pairing.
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

  it('keeps the "alert cannot see these bursts" claim true: docs record the arm as ineffective', () => {
    // Verified 2026-12-04: GitHub never starts a workflow_run-triggered
    // run for a source run that failed at startup, so the startup_failure
    // arm added to the alert by #3972 is unreachable. If this test fails
    // because the docs were changed back to claiming coverage, either a
    // working detector (see the runbook's spec-tracked Prevention
    // section, item 1) landed and the runbook's
    // Prevention section plus slo.md's follow-up paragraph were updated
    // in the same change (fine), or the false coverage claim is being
    // reintroduced (not fine).
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    // The arm's text being present is what the docs' "cannot fire" claim
    // describes; pin both halves so they move together.
    expect(alert).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(alert).toContain("github.event.workflow_run.conclusion == 'startup_failure'")
    expect(runbook).toContain('cannot see these runs')
    expect(runbook).toContain('remains uncovered despite')
    expect(runbook).toContain(
      'GitHub never starts a\n  `workflow_run`-triggered run for a source run that failed at startup',
    )
  })

  it('records the burst class in docs/slo.md follow-up section', () => {
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A second alert blind spot was confirmed on 2026-12-04')
    expect(slo).toContain('`startup_failure` bursts')
    // The attempted coverage must be recorded as not working, with the
    // verified evidence window and the follow-up issue.
    expect(slo).toContain('Attempted coverage does not\nwork')
    expect(slo).toContain('remains open for every workflow')
  })

  it('cross-links the runbook from runbooks/README.md', () => {
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('correlated `startup_failure` bursts')
    // The index row must not regress to claiming automated coverage.
    expect(readme).toContain('still not covered by the automated alert')
    expect(readme).toContain('#3980')
  })

  it('carries the unlanded workflow specs in-repo, not only in closed issues', () => {
    // The patrol spec (and the three smaller workflow-file specs) originally
    // lived only inside issues #3980/#3774/#3785; #3980 and #3774 closed
    // docs-only without the workflow halves landing, so the only complete
    // spec for the sole viable startup_failure detector was buried in a
    // closed issue (issue #3992). This pins that the specs now have a
    // durable in-repo home: the runbook's "spec tracked" Prevention section
    // exists, carries the patrol's defining lines, and names which lane can
    // land each spec. If a workflows-lane PR lands one of the specs, update
    // this test together with the runbook's "not covered" claims.
    const section = '## Prevention (spec tracked in this runbook, not implemented)'
    expect(runbook).toContain(section)

    // The patrol's defining lines (workflow name, cron cadence, lookback,
    // and the Actions-API query it exists to run).
    expect(runbook).toContain('name: Startup Failure Patrol')
    expect(runbook).toContain("cron: '23 * * * *'")
    expect(runbook).toContain("'2 hours ago'")
    expect(runbook).toContain('select(.conclusion == "startup_failure"')
    // The three smaller specs are carried too.
    expect(runbook).toContain('The `Scripts Tests` watch-list + gate extension')
    expect(runbook).toContain('The `mission-safety-scan.yml` `startup_failure` arm')
    expect(runbook).toContain('search-state push-retry `PUSHED` flag')
    // Each names the lane that can land it.
    expect(runbook).toContain('(workflows lane)')

    // And the docs that used to cite the closed issues as the live carriers
    // now point at the runbook section instead.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain(
      '"Prevention (spec tracked in this runbook, not implemented)" section',
    )
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain(
      "runbook's \"Prevention (spec tracked in this runbook, not implemented)\" section",
    )
  })
})
