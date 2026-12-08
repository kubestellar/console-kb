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
    // The figures below are the 2026-12-07 19:55 UTC verification.
    expect(runbook).toContain(
      '2026-12-04 02:55:46 - **still open** at last verification (2026-12-07 19:55 UTC; window 89.0h, and 133.9h since the last `pull_request_target` success on any of the four',
    )
    expect(runbook).toContain('two different clocks, do not conflate them')
    expect(runbook).toContain('450 `startup_failure` runs total (PR Verifier 156, Greetings 79, AI Fix with Copilot 79, Copilot PR Automation 136; 250 at the 06:50 UTC verification this row first recorded, 282 at the 17:20 UTC one, 299 at the 01:48 UTC one, 313 at the 05:31 UTC one, 327 at the 06:53 UTC one, 446 at the 2026-12-07 18:40 UTC one)')
    expect(runbook).toContain(
      'the last `pull_request_target` **success** on any of the four was 2026-12-02 06:02:28 (PR Verifier 46821558284, Greetings 46821558811)',
    )
    expect(runbook).toContain('72 PRs merged in the window with zero verify feedback')
    // The Greetings issues-event control is what isolates the cause to
    // the event; it must stay paired with the open-window row.
    expect(runbook).toContain(
      '`Greetings` also still succeeds on the `issues` event (47 successes since the window opened',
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
    // window passed 89h (window duration, not the since-last-success
    // clock). The runbook must keep the bound (escalate rather than
    // wait) and the impact measurement for a long window.
    expect(runbook).toContain('**Bound this check**')
    expect(runbook).toContain('the open 2026-12-04 window passed 89h')
    expect(runbook).toContain(
      'the open 2026-12-04 window ran past 89\n  hours with 72 PRs merged and no verify check on any of them',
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

  it('keeps the "alert cannot see these bursts" claim true: docs record the arm as ineffective, and the landed patrol as the detector', () => {
    // Verified 2026-12-04: GitHub never starts a workflow_run-triggered
    // run for a source run that failed at startup, so the startup_failure
    // arm added to the alert by #3972 is unreachable. The patrol
    // (.github/workflows/startup-failure-patrol.yml, runbook spec 1,
    // landed 2026-12-07) is the working detector; this now pins the
    // LANDED state - the arm stays documented as dead, the docs keep
    // saying the alert cannot see the class, and the runbook keeps
    // naming the patrol as what covers it, in the same change.
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    // The arm's text being present is what the docs' "cannot fire" claim
    // describes; pin both halves so they move together.
    expect(alert).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(alert).toContain("github.event.workflow_run.conclusion == 'startup_failure'")
    expect(runbook).toContain('cannot see these runs')
    expect(runbook).toContain(
      'GitHub never starts a\n  `workflow_run`-triggered run for a source run that failed at startup',
    )
    // The landed patrol: the runbook names it as the working detector,
    // the workflow file exists and invokes the tested mode, and the
    // pre-landing "remains uncovered" phrasing is gone.
    expect(runbook).toContain('until the patrol landed\n  2026-12-07')
    const patrol = readFileSync(
      join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
      'utf-8',
    )
    expect(patrol).toContain('startup-failure-patrol.mjs list-runs')
    expect(patrol).toContain('startup-failure-patrol.mjs patrol-body')
  })

  it('records the first-slot state: landed halves that have not yet run, first cron slots, and the tracker contract', () => {
    // Both workflow halves landed 2026-12-07 12:12 UTC (PR #4068) and
    // neither had run at the 2026-12-07 19:55 UTC verification
    // (total_count: 0 on both; first cron slots Dec 8, 06:30 canary /
    // 08:13 patrol). Until the first patrol run the manual check is
    // the only live detector, and a triager must not read "landed" as
    // "detecting". The first patrol run will OPEN a fresh tracker (no
    // open issue carries its exact dedup title) which then carries the
    // running count record; burst-record PRs must cite it with Refs,
    // never a closing keyword. Pin all of that so the docs cannot
    // claim detection-in-force before the first run exists.
    expect(runbook).toContain('**First-slot state, verified\n2026-12-07 19:55 UTC and re-verified 2026-12-08 03:48 UTC**')
    expect(runbook).toContain('neither\nhas run yet (`total_count: 0` on both workflows\' run lists at both\nverifications)')
    expect(runbook).toContain('first cron slots for 2026-12-08\n- 06:30 UTC for the alert canary, 08:13 UTC for the patrol')
    expect(runbook).toContain('the manual check below remains the ONLY live detector')
    expect(runbook).toContain('must\nnot mistake files-on-disk for detection-in-force')
    expect(runbook).toContain('will OPEN a fresh tracker')
    expect(runbook).toContain('burst-record PRs must cite that tracker with `Refs`, never a\nclosing keyword')
    // The cron slots named must match the landed workflow files, so a
    // schedule change forces this record to move with it.
    const patrol = readFileSync(
      join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
      'utf-8',
    )
    const canary = readFileSync(
      join(WORKFLOWS_DIR, 'alert-canary.yml'),
      'utf-8',
    )
    expect(patrol).toContain("cron: '13 8 * * *'")
    expect(canary).toContain("cron: '30 6 * * *'")
  })

  it('records the pre-first-slot re-verification: still no run, scheduler alive, burst live in the lookback, and the fresh tracker will open on the first run', () => {
    // 2026-12-08 03:48 UTC, ~9h before the patrol's first cron slot:
    // total_count still 0 on both new workflows, so the "not yet run"
    // record above was still true pre-slot; stale.yml's scheduled run
    // at 00:26:20Z that day (success) proved the absence is a
    // first-slot delay, not a dead scheduler; and the burst is live in
    // the patrol's 26-hour lookback (67 in-window runs, newest
    // 47956530290 at 00:44:58Z with the zero-jobs signature), so the
    // first patrol run WILL open the fresh tracker rather than report
    // a clean window. Pin all of that so the first-slot record cannot
    // be read as "the detector is dead" or "the window already
    // cleared" while it was neither.
    expect(runbook).toContain('**Re-verification 2026-12-08 03:48 UTC, pre-first-slot**')
    expect(runbook).toContain('`total_count` is\nstill 0 on both workflows\' run lists')
    expect(runbook).toContain('`Stale Issues` (`.github/workflows/stale.yml`) ran on its\nschedule at 2026-12-08T00:26:20Z and completed `success`')
    expect(runbook).toContain('67 `pull_request_target` `startup_failure` runs between\n2026-12-07T03:25:06Z and 2026-12-08T00:45:00Z')
    expect(runbook).toContain('PR Verifier 47956530290\nat 00:44:58Z the newest verified')
    expect(runbook).toContain('the first patrol run\nWILL find the burst, WILL open the fresh dedup-titled tracker')
    expect(runbook).toContain('`Greetings` still succeeds on the\n`issues` event (47970141486 at 02:21:28Z)')
  })

  it('records the collateral close of the first-slot record\'s own tracker, so its closed state is not misread as the window closing', () => {
    // #4079 (the tracking issue for this first-slot record) was closed
    // by the hive's closed-by-merged-pr sweep at 2026-12-07T22:34:31Z
    // over its explicit close condition (a patrol window reporting a
    // clean pass). The runbook must say the closed state was NOT the
    // window closing, so a responder who finds the issue closed does
    // not conclude the burst ended. This is the fourth collateral-
    // close shape in the org (three documented in kubestellar/
    // kubestellar-mcp #1472/#1483); the runbook names it locally.
    expect(runbook).toContain('#4079 (the first-slot record\'s own\ntracking issue) was closed by the hive\'s `closed-by-merged-pr` sweep\nat 2026-12-07T22:34:31Z after PR #4080\'s merge, over its explicit\nclose condition (a patrol window reporting a clean pass, unmet while\nthe burst is live)')
    expect(runbook).toContain('Do not\ntreat #4079\'s closed state as the window closing; it was not')
  })

  it('records the no-feedback-loop fact for the two new workflows into the alert', () => {
    // The alert's watch list names "Startup Failure Patrol" and
    // "Alert Workflow Canary" (added by #4068), but its gate reaches
    // them only through `failure AND schedule` (or a startup_failure
    // conclusion, which schedule-event runs cannot produce). A healthy
    // patrol never trips the gate; silence is not evidence of
    // non-coverage, and nothing automated watches the patrol's own
    // liveness. Pin the recorded reasoning so a future reader does not
    // mistake the wiring for a feedback loop it does not have.
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    expect(alert).toContain('Startup Failure Patrol')
    expect(alert).toContain('Alert Workflow Canary')
    expect(runbook).toContain('**Feedback loop into the alert, verified 2026-12-07**')
    expect(runbook).toContain('a healthy patrol never trips the gate')
    expect(runbook).toContain('is not evidence of\nnon-coverage')
    expect(runbook).toContain('caught by nothing automated today')
  })

  it('records the burst class in docs/slo.md follow-up section', () => {
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A second alert blind spot was confirmed on 2026-12-04')
    expect(slo).toContain('`startup_failure` bursts')
    // The attempted coverage must be recorded as not working, with the
    // verified evidence window and the follow-up issue.
    expect(slo).toContain('Attempted coverage does not\nwork')
    // The patrol landed 2026-12-07: slo.md records the closure and
    // names the landed workflow file plus its tested modes.
    expect(slo).toContain('The gap this paragraph tracked is now closed')
    expect(slo).toContain('.github/workflows/startup-failure-patrol.yml')
    expect(slo).toContain('is closed for the burst class by\nthe patrol, and open for every other workflow')
    // First-slot state: the patrol's landing is not yet a detection
    // record; the docs must say so until the first run exists. The
    // 2026-12-08 03:48 UTC re-verification (pre-first-slot) extends the
    // same record: still no run at either verification, and the burst
    // live in the lookback so the first run opens the tracker.
    expect(slo).toContain('First-slot state (verified 2026-12-07 19:55 UTC, re-verified 2026-12-08\n03:48 UTC pre-first-slot)')
    expect(slo).toContain('neither has run yet at either verification')
    expect(slo).toContain('remains the only live\ndetector')
    expect(slo).toContain('67\nin-window `startup_failure` runs through 00:45:00Z that morning')
    expect(slo).toContain('the first run will open that tracker rather than report a clean\nwindow')
    // The open 2026-12-04 window must be recorded with its measured
    // facts, not only as a burst that happened: open 89.0h at last
    // verification (window duration, with the since-last-success clock
    // named separately), 450 runs, zero pull_request_target successes
    // since 2026-12-02, 72 PRs merged with no verify check, and the
    // mid-outage pr-verifier.yml change (46c4ddfc) that changed
    // nothing.
    expect(slo).toContain('at last verification (2026-12-07 19:55 UTC) it had been open\n89.0 hours with 450 `startup_failure` runs (PR Verifier 156,\nGreetings 79, AI Fix with Copilot 79, Copilot PR Automation 136)')
    expect(slo).toContain('(133.9 hours before that verification)')
    expect(slo).toContain(
      'and 72 PRs merged\nwith no verify check - while the same\nworkflows\' files kept working on other events (`Greetings` succeeded on\n`issues` throughout)',
    )
    expect(slo).toContain('commit `46c4ddfc`, 2026-12-04 04:02:54 UTC')
  })

  it('cross-links the runbook from runbooks/README.md', () => {
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('correlated `startup_failure` bursts')
    // The index row must keep saying the alert itself cannot see the
    // class (the arm is dead) while naming the landed patrol as the
    // detector, so neither an automated-coverage overclaim nor a
    // patrol-less underclaim can return.
    expect(readme).toContain('never visible to the automated alert')
    expect(readme).toContain('landed 2026-12-07 as `startup-failure-patrol.yml`')
    expect(readme).toContain('#3980')
    // The index row must carry the open-window measurement, not only
    // the two burst dates (window duration, not the since-last-success
    // clock).
    expect(readme).toContain(
      'the 2026-12-04 window never closed: still open at 89.0h at last verification, 450 `startup_failure` runs, zero `pull_request_target` successes since 2026-12-02, 72 PRs merged with no verify check',
    )
    // The index row must also carry the first-slot-pending record, so
    // a reader of the index alone cannot mistake the landed patrol for
    // a detector that has already run.
    expect(readme).toContain(
      'landed 2026-12-07 as `startup-failure-patrol.yml` but not yet run: first cron slot 2026-12-08 08:13 UTC',
    )
    // The index row must also carry the pre-first-slot re-verification
    // (2026-12-08 03:48 UTC: still no run, burst live in the lookback),
    // so an index-only reader cannot take the landed patrol for dead
    // or the window for already cleared while it was neither.
    expect(readme).toContain(
      're-verified 2026-12-08 03:48 UTC pre-first-slot, with the burst live in the patrol\'s 26-hour lookback so the first run will open the tracker rather than report a clean window',
    )
  })

  it('keeps the patrol spec in-repo and the landed workflow paired with it', () => {
    // #3980 (closed by its docs-only companion) was the only home of the
    // hourly Actions-API patrol spec - the sole viable startup_failure
    // detector. The runbook's "Prevention (specs tracked, not
    // implemented)" section stayed the durable carrier while the script
    // half (#4048) and the workflow half (2026-12-07) landed separately;
    // pin the spec's existence and its defining lines so it cannot
    // silently disappear from the repository, and pin the LANDED state:
    // the workflow file exists, is marked landed in the spec section,
    // and invokes the tested modes.
    expect(runbook).toContain(
      '## Prevention (specs tracked, not implemented by this runbook)',
    )
    expect(runbook).toContain('### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)')
    expect(runbook).toContain('startup-failure-patrol.yml')
    expect(runbook).toContain("cron: '23 * * * *'")
    expect(runbook).toContain('**Landed 2026-12-07**')
    const patrol = readFileSync(
      join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
      'utf-8',
    )
    expect(patrol).toContain('startup-failure-patrol.mjs list-runs')
    expect(patrol).toContain('startup-failure-patrol.mjs patrol-body')
    // The README index row must point at the in-repo spec home, not only
    // at the closed issue number.
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain(
      '"Prevention (specs tracked, not implemented)" section, spec 1',
    )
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
