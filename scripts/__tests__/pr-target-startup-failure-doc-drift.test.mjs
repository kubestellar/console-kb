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
 *      a detector that queries the Actions API exists (issue #3980) —
 *      this test forces that pairing.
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

  it('records the 2026-12-04 window as open, with the measured facts of the open instance', () => {
    // The 2026-12-04 window did not close at 10:49 as the table once
    // claimed. The row must say "still open" with its verification
    // timestamp - a closed-window phrasing while the outage continues
    // is the exact staleness this assertion prevents.
    //
    // The duration figure must be the WINDOW's duration (first
    // startup_failure to verification), stated separately from the
    // time since the last pull_request_target success: the first
    // recording of this row printed ">72.8h" next to a start of
    // 2026-12-04 02:55:46 and a verification 27.9h later, because the
    // 72.8h was the since-last-success clock, not the window duration
    // - a reader computing duration from the row's own timestamps
    // found a 2.6x discrepancy. The pinned string now names both
    // clocks so the conflation cannot return.
    // The figures below are the 2026-12-06 06:53 UTC verification.
    expect(runbook).toContain(
      '2026-12-04 02:55:46 - **still open** at last verification (2026-12-06 06:53 UTC; window 52.0h, and 96.9h since the last `pull_request_target` success on any of the four',
    )
    expect(runbook).toContain('two different clocks, do not conflate them')
    expect(runbook).toContain('327 `startup_failure` runs total (PR Verifier 115, Greetings 57, AI Fix with Copilot 57, Copilot PR Automation 98; 250 at the 06:50 UTC verification this row first recorded, 282 at the 17:20 UTC one, 299 at the 01:48 UTC one, 313 at the 05:31 UTC one)')
    expect(runbook).toContain(
      'the last `pull_request_target` **success** on any of the four was 2026-12-02 06:02:28 (PR Verifier 46821558284, Greetings 46821558811)',
    )
    expect(runbook).toContain('48 PRs merged in the window with zero verify feedback')
    // The Greetings issues-event control is what isolates the cause to
    // the event; it must stay paired with the open-window row.
    expect(runbook).toContain(
      '`Greetings` also still succeeds on the `issues` event (31 successes since the window opened',
    )
  })

  it('records the mid-outage workflow-file change as the external-cause evidence for the open window', () => {
    // Master's pr-verifier.yml changed at 46c4ddfc (2026-12-04 04:02:54
    // UTC) INSIDE the open window and the failures continued identically
    // on both sides. That is direct evidence the cause is not in this
    // repository's files, superseding the Dec-1 blob-identity anchor
    // for the current window; the runbook must keep it while the window
    // is the live instance.
    expect(runbook).toContain('`46c4ddfc`, 2026-12-04 04:02:54 UTC')
    expect(runbook).toContain('A workflow-file change landing inside\n  the window and changing nothing is direct evidence')
  })

  it('no longer claims the four workflows succeed on pull_request_target outside the windows, as a present-tense fact', () => {
    // Pre-fix, the evidence bullet said the four "succeed on
    // pull_request_target runs triggered by other actors outside the
    // burst windows". In the open window that is false: zero
    // pull_request_target successes since 2026-12-02 06:02:28 UTC. The
    // corrected phrasing scopes the claim to the short bursts and names
    // the zero-successes fact for the open window; pin the correction
    // so the false present-tense form cannot return.
    expect(runbook).not.toContain(
      'The same four workflows succeed on `pull_request_target` runs\n  triggered by other actors outside the burst windows',
    )
    expect(runbook).toContain(
      'there have been zero\n  `pull_request_target` successes on any of the four since 2026-12-02\n  06:02:28 UTC',
    )
  })

  it('bounds the "confirm the burst is over" mitigation step for windows that stay open', () => {
    // The original mitigation assumed a short window and had no
    // escalation criterion for one that does not close; the 2026-12-04
    // window passed 52h (window duration, not the since-last-success
    // clock). The runbook must keep the bound (escalate rather than
    // wait) and the impact measurement for a long window.
    expect(runbook).toContain('**Bound this check**')
    expect(runbook).toContain('the open 2026-12-04 window passed 52h')
    expect(runbook).toContain(
      'the open 2026-12-04 window ran past 52\n  hours with 48 PRs merged and no verify check on any of them',
    )
    expect(runbook).toContain(
      'it will not close on its\n   own schedule, and step 4\'s escalation applies',
    )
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
    // working detector (see issue #3980) landed and the runbook's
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
    // The open 2026-12-04 window must be recorded with its measured
    // facts, not only as a burst that happened: open 52.0h at last
    // verification (window duration, with the since-last-success clock
    // named separately), 327 runs, zero pull_request_target successes
    // since 2026-12-02, 48 PRs merged with no verify check, and the
    // mid-outage pr-verifier.yml change (46c4ddfc) that changed
    // nothing.
    expect(slo).toContain('at last verification (2026-12-06 06:53 UTC) it had been open\n52.0 hours with 327 `startup_failure` runs (PR Verifier 115,\nGreetings 57, AI Fix with Copilot 57, Copilot PR Automation 98)')
    expect(slo).toContain('(96.9 hours before that verification)')
    expect(slo).toContain(
      'and 48 PRs merged\nwith no verify check - while the same\nworkflows\' files kept working on other events (`Greetings` succeeded on\n`issues` throughout)',
    )
    expect(slo).toContain('commit `46c4ddfc`, 2026-12-04 04:02:54 UTC')
  })

  it('cross-links the runbook from runbooks/README.md', () => {
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('correlated `startup_failure` bursts')
    // The index row must not regress to claiming automated coverage.
    expect(readme).toContain('still not covered by the automated alert')
    expect(readme).toContain('#3980')
    // The index row must carry the open-window measurement, not only
    // the two burst dates (window duration, not the since-last-success
    // clock).
    expect(readme).toContain(
      'the 2026-12-04 window never closed: still open at 52.0h at last verification, 327 `startup_failure` runs, zero `pull_request_target` successes since 2026-12-02, 48 PRs merged with no verify check',
    )
  })

  it('carries the patrol spec in-repo, not only in the closed origin issue', () => {
    // #3980 (closed by its docs-only companion) was the only home of the
    // hourly Actions-API patrol spec - the sole viable startup_failure
    // detector. The runbook's "Prevention (specs tracked, not
    // implemented)" section is now the durable carrier; pin its existence
    // and its defining lines so the spec cannot silently disappear from
    // the repository again (the docs must keep citing it as the live
    // carrier while no patrol workflow exists in .github/workflows/).
    expect(runbook).toContain(
      '## Prevention (specs tracked, not implemented by this runbook)',
    )
    expect(runbook).toContain('### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)')
    expect(runbook).toContain('startup-failure-patrol.yml')
    expect(runbook).toContain("cron: '23 * * * *'")
    // The README index row must point at the in-repo spec home, not only
    // at the closed issue number.
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain(
      '"Prevention (specs tracked, not implemented)" section, spec 1',
    )
  })

  it('spec 1 is the shape of the landed tested half, not the pre-implementation draft', () => {
    // PR #4048 landed the tested script half of spec 1
    // (scripts/startup-failure-patrol.mjs list-runs / patrol-body, pure
    // helpers in scripts/lib/startup-failure-patrol.mjs, pinned by
    // scripts/__tests__/startup-failure-patrol.test.mjs), but the spec's
    // YAML body still carried the pre-implementation draft that inlined
    // the very things the tested half now owns: a raw `gh run list`
    // client-side window filter, a `startup-failures.txt` scratch file
    // and a hand-rolled heredoc issue body. An applier following the
    // stale draft would have re-implemented - untested - what
    // #4048 already shipped, including the maxBuffer class #4049
    // fixed in the landed query. This pins the spec to the landed
    // shape: the YAML must delegate to the tested CLI modes, and the
    // draft's defining inline-implementation markers must be gone.
    // The tested script half landed via PR #4048; the spec must say so.
    expect(runbook).toContain('(PR #4048)')
    // The YAML must call the landed CLI, not re-implement the query.
    expect(runbook).toContain('node scripts/startup-failure-patrol.mjs list-runs')
    expect(runbook).toContain('node scripts/startup-failure-patrol.mjs patrol-body')
    // The draft's inline implementation markers must be gone: a raw
    // client-side window computation, the scratch file, and the
    // heredoc-built body all duplicate the tested half.
    expect(runbook).not.toContain("SINCE=$(date -u -d '2 hours ago'")
    expect(runbook).not.toContain('startup-failures.txt')
    expect(runbook).not.toContain('"startup_failure burst detected"')
  })

  it('names the closed origin issues in the docs as history, with the in-repo spec as the carrier', () => {
    // docs/slo.md's three citations of the orphaned specs must say where
    // the spec lives now; a bare "#3980 carries the working alternative"
    // (the pre-fix text) reads as an open carrier and is what this
    // change corrects. Pin the corrected shapes so neither regresses to
    // pointing at the closed issue alone.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain(
      "the spec's durable home is the\nscheduled-workflow-failure runbook's",
    )
    expect(slo).not.toContain('carries\nthe working alternative')
  })
})
