/**
 * Documentation-drift invariants for the `pull_request_target`
 * `startup_failure` burst incident class documented in
 * runbooks/incident-response-scheduled-workflow-failure/ (split #4145).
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
const RUNBOOK_DIR = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure')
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
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')

  it('documents the burst incident class with its evidence table', () => {
    expect(runbook).toContain(
      'Incident class: correlated `startup_failure` bursts across all four `pull_request_target` workflows',
    )
    expect(runbook).toContain('2026-11-09 16:46:54-16:47:25')
    expect(runbook).toContain('2026-12-04 02:55:46-02:56:24')
  })

  it('records the 2026-12-04 window as closed 2026-12-09 by owner policy, with the final measured facts', () => {
    // The 2026-12-04 window did not close at 10:49 as the table once
    // claimed; it stayed open five-plus days and ended 2026-12-09
    // when the org owner applied repository Actions policies
    // re-allowing `pull_request_target` (policy 28094 here, 15:41Z).
    // The row must say "closed 2026-12-09" with both boundary facts
    // (last in-class failure, first healthy start) - a still-open
    // phrasing after the policy landed is the exact staleness this
    // assertion now prevents, the mirror of the closed-window
    // phrasing it prevented while the outage continued.
    //
    // The duration figure must be the WINDOW's duration (first
    // startup_failure to the last in-class failure), stated separately
    // from the time since the last pull_request_target success: the
    // first recording of this row printed ">72.8h" next to a start of
    // 2026-12-04 02:55:46 and a verification 27.9h later, because the
    // 72.8h was the since-last-success clock, not the window duration
    // - a reader computing duration from the row's own timestamps
    // found a 2.6x discrepancy. The pinned string names both clocks
    // so the conflation cannot return.
    // The figures below are the final 2026-12-09 18:45 UTC measurement.
    expect(runbook).toContain(
      '2026-12-04 02:55:46 - **closed 2026-12-09** (the window ended when the org owner applied repository Actions policies re-allowing `pull_request_target` at 15:41Z',
    )
    expect(runbook).toContain(
      'last in-class failure PR Verifier 48314746508 at 13:39:36Z, first healthy start PR Verifier 48352779016 at 16:44:06Z; window 130.7h at the last failure, 133.8h at the first healthy start, and 175.6h since the last `pull_request_target` success on any of the four at that moment',
    )
    expect(runbook).toContain('two different clocks, do not conflate them')
    expect(runbook).toContain('**607 `startup_failure` runs total** (PR Verifier 205, Copilot PR Automation 176, AI Fix with Copilot 114, Greetings 112; 250 at the 06:50 UTC verification this row first recorded, 282 at the 17:20 UTC one, 299 at the 01:48 UTC one, 313 at the 05:31 UTC one, 327 at the 06:53 UTC one, 446 at the 2026-12-07 18:40 UTC one, 450 at the 2026-12-07 19:55 UTC one, 512 at the 2026-12-08 19:25 UTC one, 607 final: 203 Dec 4, 94 Dec 5, 93 Dec 6, 59 Dec 7, 100 Dec 8, 58 Dec 9 through 13:39:36Z)')
    expect(runbook).toContain(
      'the last `pull_request_target` **success** before the policy was 2026-12-02 06:02:28 (PR Verifier 46821558284, Greetings 46821558811) and the first after it was 2026-12-09 16:44:06 (PR Verifier 48352779016)',
    )
    expect(runbook).toContain('**104 PRs merged** in the window with zero verify feedback')
    // The Greetings issues-event control is what isolates the cause to
    // the event; it must stay paired with the closed-window row.
    expect(runbook).toContain(
      '`Greetings` also still succeeded on the `issues` event (54 successes in the window',
    )
    // The post-policy control is what proves the policy ended the
    // window: healthy starts with zero startup_failure after it.
    expect(runbook).toContain(
      'after the policy, every `pull_request_target` start in the repository ran normally (11 healthy starts 16:44:06Z-18:30:22Z, zero `startup_failure`)',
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
    // window passed 112h (window duration, not the since-last-success
    // clock). The runbook must keep the bound (escalate rather than
    // wait) and the impact measurement for a long window.
    expect(runbook).toContain('**Bound this check**')
    expect(runbook).toContain('the open 2026-12-04 window passed 112h')
    expect(runbook).toContain(
      'the open 2026-12-04 window ran past 112\n  hours with 86 PRs merged and no verify check on any of them',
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

  it('records the first-run state: landed halves whose first cron slots ran, the patrol opening the tracker, and the tracker contract', () => {
    // Both workflow halves landed 2026-12-07 12:12 UTC (PR #4068) and
    // both first cron slots ran and completed success on 2026-12-08
    // (canary 06:39:45Z, green with the watched alert alive at count
    // 100; patrol 08:22:17Z, which found the burst in its 26-hour
    // lookback and opened tracker #4095 at 08:22:27Z with an
    // 87-run/19-branch table). The first patrol run predates the
    // spec 8 steps' merge (14:07:17Z, PR #4096), so the Dec 9 slot is
    // the first to exercise the clean-window path and the outcome
    // record; burst-record PRs must cite the tracker with Refs, never
    // a closing keyword. Pin all of that so the docs cannot claim
    // detection-in-force before the first run exists, and cannot keep
    // claiming "not yet run" after it does.
    expect(runbook).toContain('**First-run state, verified\n2026-12-08 19:25 UTC**')
    expect(runbook).toContain('**both first cron slots have now run and completed\n`success`**')
    expect(runbook).toContain('the alert canary at 06:39:45Z (run 48004060366; its\ncount line read "Alert workflow runs in the last 24h: 100"')
    expect(runbook).toContain('the patrol at 08:22:17Z (run 48018929376)')
    expect(runbook).toContain('created the fresh tracker\n#4095 at 08:22:27Z with an 87-run/19-branch table - detection-in-force,\nnot files-on-disk')
    expect(runbook).toContain('the\nDec 9 08:13 UTC slot is the first to exercise either')
    expect(runbook).toContain('Burst-record PRs must cite that\ntracker with `Refs`, never a closing keyword')
    // The not-yet-run phrasings must be GONE from the operative
    // (non-historical) record: the pre-slot paragraphs keep them only
    // as explicitly-marked history.
    expect(runbook).not.toContain('the manual check below remains the ONLY live detector')
    expect(runbook).not.toContain('must\nnot mistake files-on-disk for detection-in-force')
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

  it('records the pre-first-slot re-verification as history: no run yet, scheduler alive, burst live in the lookback, and the fresh tracker opening on the first run', () => {
    // 2026-12-08 03:48 UTC, ~9h before the patrol's first cron slot:
    // total_count still 0 on both new workflows, so the "not yet run"
    // record was still true pre-slot; stale.yml's scheduled run
    // at 00:26:20Z that day (success) proved the absence is a
    // first-slot delay, not a dead scheduler; and the burst is live in
    // the patrol's 26-hour lookback (67 in-window runs, newest
    // 47956530290 at 00:44:58Z with the zero-jobs signature), so the
    // first patrol run WILL open the fresh tracker rather than report
    // a clean window. Both predictions held (see the first-run and
    // post-first-run tests); the paragraph is kept as the pre-slot
    // record, and this test pins its wraps so the record cannot be
    // quietly trimmed while it is cited as history.
    expect(runbook).toContain('**Re-verification 2026-12-08 03:48 UTC, pre-first-slot** (about nine\nhours before the patrol\'s 08:13 UTC first cron slot; kept below as the')
    expect(runbook).toContain('`total_count` is still 0 on both workflows\' run lists - the patrol and\nthe canary have never run')
    expect(runbook).toContain('`Stale Issues` (`.github/workflows/stale.yml`) ran on\nits schedule at 2026-12-08T00:26:20Z and completed `success`')
    expect(runbook).toContain('67 `pull_request_target` `startup_failure` runs between\n2026-12-07T03:25:06Z and 2026-12-08T00:45:00Z')
    expect(runbook).toContain('PR Verifier 47956530290\nat 00:44:58Z the newest verified')
    expect(runbook).toContain('the first patrol run\nWILL find the burst, WILL open the fresh dedup-titled tracker')
    expect(runbook).toContain('`issues` event (47970141486 at 02:21:28Z)')
  })

  it('records the post-first-run verification: window still open, and the tracker collateral-closed by the spec 8 wiring merge then reopened', () => {
    // 2026-12-08 19:25 UTC: both slots ran (canary green at count 100,
    // patrol opened #4095), and the window is still open - 112.5h,
    // 512 runs, 86 PRs merged with no verify check, siblings still
    // firing the same evening. The tracker the patrol opened was then
    // collateral-closed one second after PR #4096 (the spec 8 wiring)
    // merged via a `Fixes #4095` keyword whose own line says the
    // wiring does not close it, over the commit's `Refs` - the relay's
    // link-rewrite signature (kubestellar/docs#7830), and the fifth
    // instance of the #4065/#4079 collateral-close class - and was
    // reopened the same evening. The runbook must record all of that
    // so neither the wiring merge nor the tracker's brief closed state
    // can be misread as the window closing.
    expect(runbook).toContain('**Post-first-run verification 2026-12-08 19:25 UTC**')
    expect(runbook).toContain('window open **112.5h** (2026-12-04\n02:55:46Z to 19:25Z), **157.4h** since the last `pull_request_target`\nsuccess (2026-12-02 06:02:28)')
    expect(runbook).toContain('**512** in-window `startup_failure`\nruns (PR Verifier 175, Greetings 92, AI Fix with Copilot 94, Copilot\nPR Automation 151')
    expect(runbook).toContain('**86**\nPRs merged with no verify check')
    expect(runbook).toContain('the\nlull is absence of trigger events, not a cleared window')
    expect(runbook).toContain('**#4095 (the patrol\'s own first tracker) was closed at\n14:07:18Z, one second after PR #4096 (the spec 8 wiring) merged, via\nthe `Fixes #4095` keyword in the PR body')
    expect(runbook).toContain('whose commit message carries `Refs #4095`.**')
    expect(runbook).toContain('the relay\'s link-rewrite signature (caught pre-merge on\nkubestellar/docs#7830 the same day)')
    expect(runbook).toContain('do not treat any brief closed state of\n#4095 as the window closing either; it closes on a patrol clean pass,\nnot a wiring merge')
  })

  it('records the sixth collateral close: the count-refresh PR\'s merge closed the tracker with no closing keyword, over the sweep\'s Refs association', () => {
    // 2026-12-08 20:21:38Z, one second after PR #4104 (the count-refresh
    // record) merged: the tracker was closed with NO closing keyword
    // anywhere - the PR body and commit message cite it with `Refs`
    // only, and the head had been amended that day to strip a literal
    // closing-keyword sequence out of prose. The close rode the
    // association the hive sweep created at 19:55:39Z over that `Refs`
    // citation, which is a SECOND mechanism beyond the relay-rewritten
    // keyword (#4096's close): the repo-side Refs guard makes the
    // record honest but cannot stop a close that requires no keyword.
    // The runbook must record this so the tracker's closed state is
    // never read as the window closing, and must state the operational
    // rule the instance proves: check the window row, not the issue
    // state. Verified live at the 21:28 UTC reopen: zero
    // pull_request_target successes here since 2026-12-02, newest
    // in-class failure 48149205743 at 20:02:59Z, all five siblings
    // firing within the previous 80 minutes.
    expect(runbook).toContain('**Post-merge verification 2026-12-08 21:30 UTC, the sixth collateral\nclose**')
    expect(runbook).toContain('the count-refresh record itself (PR #4104, merged 20:21:37Z)\nclosed the tracker one second later at 20:21:38Z with **no closing\nkeyword anywhere**')
    expect(runbook).toContain('cite the\ntracker with `Refs` only, and the head had been amended earlier that\nday specifically to strip a literal closing-keyword sequence out of\nits description of the #4096 close')
    expect(runbook).toContain('The close rode the association\nthe hive\'s sweep created at 19:55:39Z when it linked #4104 to the\ntracker over that `Refs` citation')
    expect(runbook).toContain('the sixth instance of the class and its second\ndistinct mechanism')
    expect(runbook).toContain('a relay-rewritten closing\nkeyword in a merged PR body')
    expect(runbook).toContain('a sweep\nconnection over a non-closing citation')
    expect(runbook).toContain('the guard makes the record honest, it cannot stop a close that\nrequires no keyword')
    expect(runbook).toContain('Any close of a burst tracker while the\nwindow row above still said "still open" was a collateral close;\ncheck the window, not the issue state (the row is closed as of\n2026-12-09, but the rule generalizes: check the row\'s current\nverification, not the issue state')
    // The reopen evidence must name the live-burst facts that made the
    // close condition unmet at 21:30 UTC.
    expect(runbook).toContain('zero `pull_request_target` successes here since\n2026-12-02 06:02:28Z, the newest in-class failure PR Verifier\n48149205743 at 20:02:59Z')
    expect(runbook).toContain('all five siblings firing within the previous 80 minutes (console\n21:28:37Z, console-marketplace 21:16:16Z, docs 21:11:10Z, homebrew-tap\n20:39:32Z, kubestellar-mcp 20:22:00Z)')
    // docs/slo.md and the README index must carry the sixth instance
    // too, so an index-only or SLO-only reader cannot take the tracker's
    // closed state for the window closing.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A sixth followed the same\nevening (2026-12-08 20:21:38Z, one second after the count-refresh PR\n#4104 merged, with no closing keyword anywhere')
    expect(slo).toContain('the close rode the\nhive sweep\'s association over the PR\'s `Refs` citation, a second\nmechanism beyond the rewritten keyword')
    expect(slo).toContain('a burst tracker\'s closed state is not evidence the\nwindow closed; check the runbook\'s window row, not the issue state')
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('a sixth collateral close followed at 20:21:38Z, one second after the count-refresh PR #4104 merged, with no closing keyword anywhere')
    expect(readme).toContain('the close rode the hive sweep\'s association over the PR\'s `Refs` citation, a second mechanism beyond the rewritten keyword')
    expect(readme).toContain('check the runbook\'s window row')
  })

  it('records the seventh collateral close: the audit-landing PR\'s merge closed the tracker the sweep had connected, and the landed audit observed it', () => {
    // 2026-12-08 22:38:39Z, one second after PR #4107 (the
    // burst-tracker close audit, issue #4106's script half) merged:
    // prow closed the tracker AGAIN through the association-sweep
    // connection - the PR's own body closes #4106 with `Fixes` and
    // says its workflow half remains, but closingIssuesReferences
    // also carried 4095 from the sweep's cross-reference, so the
    // merge closed the burst tracker too. Same mechanism 3 shape as
    // the 20:21:38Z close via #4104. What makes this instance the
    // decisive record: the close observer (#4107's own subject, the
    // `--audit` mode) was on main seconds after the merge, and the
    // by-hand run after the reopen returned VIOLATION for the close
    // it had just been too late to stop - the first collateral close
    // a landed tool observed rather than a lane reading by hand.
    // The runbook must record it so the count stays honest (seven,
    // not six) and so the observer's own timing limit is stated:
    // the audit classifies closes after they happen; only the spec 9
    // workflow half can observe one close enough to matter.
    expect(runbook).toContain('**Post-merge verification 2026-12-08 23:30 UTC, the seventh collateral\nclose**')
    expect(runbook).toContain('PR #4107 (the close audit itself, #4106\'s script half)\nmerged at 22:38:37Z and prow closed the tracker one second later')
    expect(runbook).toContain('its body closes #4106 with `Fixes` and says the workflow\nhalf remains, but `closingIssuesReferences` also carried 4095')
    expect(runbook).toContain('the seventh collateral close of this tracker in 36 hours')
    expect(runbook).toContain('the first\ncollateral close a landed tool observed rather\nthan a lane reading the tracker by hand')
    // The observer verdict line, quoted as the record's evidence:
    // the by-hand audit run after the reopen.
    expect(runbook).toContain('2026-12-08T22:38:39Z: VIOLATION - closed at\n2026-12-08T22:38:39Z with no\nclean-window all-clear comment on its timeline')
    // The audited-close paragraph's count must move from six to
    // seven, and name the new close kind: the sweep connection
    // attached to the audit-landing PR itself.
    expect(runbook).toContain('the seventh collateral close of this tracker in 36 hours')
    // The reopen evidence must name the live-burst facts at 23:30
    // UTC: zero successes since Dec 2 and the newest in-class
    // failure per sibling.
    expect(runbook).toContain('newest in-class failure Bug Fix Forensics at 22:48:08Z')
    // docs/slo.md and the README index must carry the seventh
    // instance too, so an index-only or SLO-only reader cannot take
    // the tracker's closed state for the window closing.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A seventh followed within the hour\n(2026-12-08 22:38:39Z, one second after the audit-landing PR #4107\nmerged')
    expect(slo).toContain('reopened 23:30 UTC over live burst evidence')
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('a seventh collateral close followed at 22:38:39Z, one second after the audit-landing PR #4107 merged')
    expect(readme).toContain('the landed audit observed it as a VIOLATION on its first by-hand run')
  })

  it('records the eighth collateral close: the sweep closed the tracker directly over stale PR claim metadata, with no merge and no keyword', () => {
    // 2026-12-08 23:48:13Z, 87 minutes after the seventh: the hive's
    // own sweep closed the tracker directly (actor
    // hivecommons-hive[bot], NOT prow), with the comment "Fixed by
    // #4096 ... Closing because Hive's PR claim metadata says this PR
    // was the full fix" and a hive:closed-by-merged-pr pr=4096
    // marker. PR #4096 is the spec 8 wiring PR that merged
    // 2026-12-08T14:07:17Z - ten hours earlier - and whose merge had
    // already produced the fifth collateral close. This is a THIRD
    // distinct mechanism in the class: (1) a relay-rewritten closing
    // keyword, (2) a sweep association over a non-closing citation,
    // and now (3) a direct sweep close over PR claim metadata, with
    // no GitHub closing semantics involved at all. The runbook must
    // record it so the mechanism list is complete and the rule stays
    // stated for every shape: check the window row, not the issue
    // state. Reopened 23:57:37Z over live burst evidence.
    expect(runbook).toContain('**Post-merge verification 2026-12-08 23:57 UTC, the eighth collateral\nclose**')
    expect(runbook).toContain('the hive\'s own sweep shut the tracker directly at 23:48:13Z\n(actor `hivecommons-hive[bot]`, not prow)')
    expect(runbook).toContain('PR #4096 is the spec 8 wiring PR that merged ten hours\nearlier')
    expect(runbook).toContain('a third distinct mechanism: a direct sweep close over PR\nclaim metadata, with no merge and no keyword')
    expect(runbook).toContain('eight collateral closes')
    // The reopen evidence and the timing.
    expect(runbook).toContain('Reopened 23:57 UTC; the window row was unchanged')
    // docs/slo.md and the README index must carry the eighth
    // instance too.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('An eighth followed at 23:48:13Z - no merge, no keyword:\nthe hive\'s own sweep closed the tracker directly over stale PR claim\nmetadata')
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('an eighth followed at 23:48:13Z when the hive\'s own sweep closed the tracker directly over stale PR claim metadata (no merge, no keyword; reopened 23:57 UTC)')
  })

  it('records the ninth collateral close: a silent direct sweep close with no comment, no marker and no merge, and an equally silent reopen', () => {
    // 2026-12-09T00:06:43Z: the hive's sweep closed the tracker
    // directly for the second time (mechanism 3 again), but silently:
    // no close comment, no hive:closed-by-merged-pr marker, and no
    // merge anywhere near it - PR #4108 (the seventh-and-eighth-close
    // record) was still OPEN at that second and merged nine minutes
    // later (00:15:38Z), so no PR, keyword or association event
    // produced the close; the sweep acted on its own stale claim
    // metadata (the hive/likely-done label from 22:08:07Z the
    // previous evening). The reopen at 01:51:12Z was equally silent,
    // so for one hour and forty-four minutes the tracker read closed
    // with nothing on its own timeline saying why - the first close
    // of the class whose only observer is the Actions API window row
    // (the burst verifiably live: all five siblings still firing,
    // newest in-class failure AI Fix with Copilot 01:37:33Z here).
    // The runbook must record it so the silent shape is in the
    // mechanism list and the rule covers it explicitly: a close with
    // no clean-window all-clear on the timeline is collateral
    // whatever the mechanism, including one that leaves no trace.
    expect(runbook).toContain('**Post-merge verification 2026-12-09 02:00 UTC, the ninth collateral\nclose**')
    expect(runbook).toContain('a second direct sweep close (mechanism 3 again), and the\nfirst two events of the class to leave no trace on the tracker\'s own\ntimeline')
    expect(runbook).toContain('The sweep closed the tracker at 2026-12-09T00:06:43Z with\nno comment, no marker, and no merge anywhere near it: PR #4108 (the\nseventh-and-eighth-close record) was still open at that second - it\nmerged nine minutes later at 00:15:38Z')
    expect(runbook).toContain('Nothing on the timeline named\nthe close at all, and the reopen at 01:51:12Z was equally silent')
    expect(runbook).toContain('only the Actions API\nwindow row said otherwise')
    expect(runbook).toContain('the ninth caught only\nbecause the record PR\'s watch re-read the timeline after the merge,')
    // The audited-close paragraph's count must move from eight to
    // nine and on to ten (each recorded close bumps it), and the
    // spec 9 why-the-audit-exists paragraph must name the silent
    // shapes as the audit-blind close kinds.
    expect(runbook).toContain('ten collateral closes while the\nburst was verifiably live, the first six caught')
    expect(runbook).toContain('a second silent direct sweep close\nat 2026-12-09T00:06:43Z with no comment, no marker and no merge')
    expect(runbook).toContain('was violated ten times in this repository in under 58 hours')
    // docs/slo.md and the README index must carry the ninth
    // instance too, so an index-only or SLO-only reader cannot take
    // the tracker's closed state for the window closing.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A ninth followed at 2026-12-09T00:06:43Z,\nsilent in both directions')
    expect(slo).toContain('the shape only the window row can\ncontradict')
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('a ninth followed at 2026-12-09T00:06:43Z, silent in both directions - no comment, no marker, no merge (PR #4108 still open then), reopened 01:51 UTC just as silently, so only the window row contradicted the closed state')
  })

  it('records the tenth close and the window\'s end: a silent sweep close over the owner\'s hold label, after the owner\'s stated condition was met but before the clean-window all-clear', () => {
    // 2026-12-09T17:03:22Z: the hive's sweep closed the tracker a
    // third time silently - no close comment, no marker, no merge
    // near it (PR #4132 had merged at 16:56:40Z with
    // closingIssuesReferences carrying only #4131) - and for the
    // first time the close did not get a reopen. Two facts make this
    // close unlike the nine before it: the window itself ended that
    // day (the org owner applied repository Actions policies
    // re-allowing pull_request_target, policy 28094 here at 15:41Z;
    // last in-class failure PR Verifier 48314746508 at 13:39:36Z,
    // first healthy start PR Verifier 48352779016 at 16:44:06Z), and
    // the owner had stated the tracker's close condition in the fix
    // comment at 15:41:09Z - "The issue will be closed once the next
    // pull request produces a normal pull_request_target run" - which
    // was met at 16:44:06Z, 19 minutes before the close. But the
    // runbook's own contract (the patrol's clean-window all-clear on
    // the timeline) was still unmet and cannot be met until the
    // 2026-12-11 08:13 UTC patrol slot - the first whose 26-hour
    // lookback reaches fully past the last in-class failure (the
    // 2026-12-10 slot still sees it). The audit reports the close as
    // the tracker's sixth VIOLATION; the operations lane records it
    // without reopening because the hold label is the owner's and
    // the owner's stated condition was met. The runbook must carry
    // both readings without picking one, so a future responder knows
    // the durable signal is the patrol's clean-window all-clear, not
    // the tracker's closed state or any single close event.
    expect(runbook).toContain('**Post-close verification 2026-12-09 18:45 UTC, the tenth close, the\nwindow\'s end, and the first close that did not follow the contract:**')
    expect(runbook).toContain('The last in-class failure here is PR Verifier 48314746508\nat 2026-12-09T13:39:36Z on `scanner/fix-4095-org-scope-escalation`;\nthe first healthy `pull_request_target` start after the policy is PR\nVerifier 48352779016 at 16:44:06Z')
    expect(runbook).toContain('The owner then stated the tracker\'s close condition\nin the fix comment itself at 15:41:09Z: "The issue will be closed\nonce the next pull request produces a normal `pull_request_target`\nrun"')
    expect(runbook).toContain('The close itself arrived at 17:03:22Z: a third silent\ndirect sweep close by the hive bot, no comment, no marker, no merge\nnear it')
    expect(runbook).toContain("The audit reports it as a VIOLATION by the contract this\nrunbook carries (`trackers:1, closes:6, violations:6` on the by-hand\nrun at 18:45 UTC)")
    expect(runbook).toContain('the 2026-12-11 08:13 UTC patrol slot - the\nfirst whose 26-hour lookback reaches fully past the 13:39:36Z last\nin-class failure (the 2026-12-10 08:13 slot still sees it)')
    expect(runbook).toContain('This lane does not reopen it: the hold label is the owner\'s,\nthe owner\'s stated close condition is met')
    expect(runbook).toContain('the first to land while the issue carried a `hold`\nlabel')
    // docs/slo.md must carry the tenth instance with the same
    // both-readings framing, so an SLO-only reader treats the
    // clean-window all-clear as the durable signal.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A tenth followed at\n2026-12-09T17:03:22Z')
    expect(slo).toContain('the first in the class whose legitimacy the\nrunbook\'s contract and the owner\'s stated condition disagree on')
    // The README index must carry the tenth clause and the window's
    // end, so an index-only reader cannot take a closed tracker for a
    // clean window either.
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('the window itself ended 2026-12-09 when the org owner applied repository Actions policies re-allowing `pull_request_target`')
    expect(readme).toContain('a tenth silent sweep close followed at 17:03:22Z, over the owner\'s `hold` label, 19 minutes after the owner\'s stated close condition was met but before the patrol\'s clean-window all-clear can first arrive (the 2026-12-11 08:13 UTC slot)')
  })

  it('records the successor tracker the 2026-12-10 patrol slot files: the pre-slot prediction of the file, its mechanism, and why it is correct behavior', () => {
    // The 2026-12-10 08:13 UTC slot was verified 70 minutes before it
    // ran: its 26h lookback starts at 2026-12-09T06:13:00Z and still
    // contains the window's last in-class failure (PR Verifier
    // 48314746508 at 13:39:36Z; 10 in-window runs across 3 branches
    // at the 06:50 UTC verification), and the dedup step that decides
    // comment-versus-file reads `--state open` only while #4095 is
    // finally closed (17:03:22Z, the tenth close) - so the patrol
    // cannot comment on the closed tracker and files a successor
    // instead. The file is the reporting half of the close condition,
    // not a defect: the successor's own all-clear can first arrive at
    // the 2026-12-11 slot, the close audit reads it as an open
    // tracker with zero closes, and #4095's tenth close stays the
    // recorded contract violation with both readings kept. The
    // runbook must predict the file BEFORE the slot lands it, so a
    // responder reading the tenth-close paragraph's "2026-12-11 is
    // when the all-clear can first arrive" framing is not surprised
    // by a fresh frozen tracker at 08:13 UTC on Dec 10.
    expect(runbook).toContain('**Pre-slot verification 2026-12-10 07:00 UTC, the successor tracker\nthe next patrol run files:**')
    expect(runbook).toContain('the 2026-12-10 08:13 UTC slot does not\nrun its clean-window path, and it does not comment on #4095 - it\nFILES a successor burst tracker')
    expect(runbook).toContain("slot's 26-hour lookback starts at 2026-12-09T06:13:00Z and the\nwindow's last in-class failure is still inside it")
    expect(runbook).toContain('the dedup step\nthat decides comment-versus-file reads `--state open` only, and\n#4095 is finally closed')
    expect(runbook).toContain('labeled `workflow-failure,kind/bug,\nlifecycle/frozen`')
    expect(runbook).toContain('Third, the file is correct behavior, not a defect')
    expect(runbook).toContain('no clean-window all-clear can be on\nits timeline until the 2026-12-11 08:13 UTC slot, the first whose\nlookback starts at 2026-12-10T06:13:00Z')
    expect(runbook).toContain('the close audit reads it as an open tracker\nwith zero closes (compliant, nothing to judge), and #4095\'s tenth\nclose stays the recorded contract violation with both readings\nkept')
    expect(runbook).toContain('its arrival is not a\nregression, a second burst, or a reason to touch any workflow\nfile')
    expect(runbook).toContain('the\nreopen rule above applies to it exactly as it did to #4095')
    // docs/slo.md must carry the same expectation, so an SLO-only
    // reader is not surprised by the successor's arrival either.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('**The successor tracker the next patrol run files (verified\n2026-12-10 07:00 UTC, pre-slot)**')
    expect(slo).toContain('its dedup read is\nopen-only - so it files a successor burst tracker')
    expect(slo).toContain('The file is the\nreporting half of the close condition, not a defect')
    // The README index must carry the clause, so an index-only
    // reader sees the file expectation beside the tenth-close clause.
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('the next patrol run (the 2026-12-10 08:13 UTC slot) then files a successor burst tracker - its 26h lookback still sees the pre-recovery runs and its dedup read is open-only over the finally-closed tracker - which is the reporting half of the close condition, not a defect, and whose own all-clear can first arrive at the 2026-12-11 slot')
  })

  it('records the post-slot outcome: the slot filed the successor with run_count 4, and the 10-vs-4 gap is the window edge, not a miscount', () => {
    // The pre-slot paragraph above records run_count=10 (verified
    // 06:50 UTC); the slot itself ran 08:26:59Z and found 4, because
    // the cron delay moved the window edge from the predicted
    // 06:13:00Z to 06:26:59Z, dropping the six pre-edge in-class
    // runs (four on scanner/fix-4125-audit-clean at 06:14:13-15Z,
    // two on scanner/fix-4124-canary-main-tests at 06:16:39Z) and
    // leaving the four 13:39:33-36Z runs the #4143 run table
    // carries. Without the post-slot addendum, a reader reconciling
    // the runbook's 10 against the successor's 4 finds a gap the
    // committed text does not explain; the addendum closes it and
    // keeps both counts as verifiable snapshots with their own
    // timestamps.
    expect(runbook).toContain('**Post-slot verification (2026-12-10 08:27 UTC):**')
    expect(runbook).toContain('[48504701723](https://github.com/kubestellar/console-kb/actions/runs/48504701723)')
    expect(runbook).toContain('{"status":"burst","run_count":"4","lookback_hours":26,"action":"issue"}')
    expect(runbook).toContain('[#4143](https://github.com/kubestellar/console-kb/issues/4143) is\nthe filed successor (08:27:07 UTC)')
    expect(runbook).toContain('the cron delay moved\nthe window edge from the predicted 06:13:00Z to 06:26:59Z')
    expect(runbook).toContain('four on\n`scanner/fix-4125-audit-clean` at 06:14:13-15Z, two on\n`scanner/fix-4124-canary-main-tests` at 06:16:39Z')
    expect(runbook).toContain('The prediction\'s falsifiable half -\nthat the slot files, not reports clean - is what landed; the count\nitself was always window-edge arithmetic, not a forecast')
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
    // The wraps changed when the paragraph was reflowed to add its
    // kept-verbatim banner; the pins below carry the current wraps.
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
    // First-run state: the patrol's first cron slot ran 2026-12-08
    // 08:22:17Z and opened the tracker (#4095); the docs must say the
    // landed files are now detection-in-force, name the tracker, and
    // record the two timing limits (the first run predates the spec 8
    // steps' merge; its 26-hour lookback cannot see the full window).
    // The pre-slot record is kept below it as history.
    expect(slo).toContain('First-run state (verified 2026-12-08 19:25 UTC; the pre-slot record')
    expect(slo).toContain('both first cron slots ran and completed `success` on\n2026-12-08')
    expect(slo).toContain('opened tracker #4095 at\n08:22:27Z, which now carries the running count record')
    expect(slo).toContain('The landed\nfiles are therefore detection-in-force as of the first slot')
    expect(slo).toContain('the Dec 9 slot is the first to exercise the\nclean-window comment path and the outcome record')
    // The pre-slot record stays as history, with its not-yet-run facts
    // intact and marked as superseded.
    expect(slo).toContain('Pre-slot record (verified 2026-12-07 19:55 UTC, re-verified 2026-12-08\n03:48 UTC pre-first-slot)')
    expect(slo).toContain('neither had run yet at either verification')
    expect(slo).toContain('67 in-window `startup_failure` runs through 00:45:00Z that\nmorning')
    expect(slo).toContain('Both predictions held')
    // The open 2026-12-04 window must be recorded with its measured
    // facts, not only as a burst that happened: the final measured
    // state after the window ended 2026-12-09 by owner policy (window
    // duration to the last in-class failure, with the
    // since-last-success clock named separately), 607 runs, zero
    // pull_request_target successes from 2026-12-02 until the policy,
    // 104 PRs merged with no verify check, and the mid-outage
    // pr-verifier.yml change (46c4ddfc) that changed nothing.
    expect(slo).toContain('The 2026-12-04 window stayed open for\nover five days and ended 2026-12-09 by owner action, not by any\nrepository change: final measured state 130.7 hours from first\nfailure to the last in-class failure (2026-12-09T13:39:36Z), 607\n`startup_failure` runs (PR Verifier 205, Copilot PR Automation 176,\nAI Fix with Copilot 114, Greetings 112)')
    expect(slo).toContain('(175.6 hours at the last failure)')
    expect(slo).toContain(
      'and\n104 PRs merged\nwith no verify check - while the same\nworkflows\' files kept working on other events (`Greetings` succeeded on\n`issues` throughout)',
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
    // The index row must carry the final-window measurement, not only
    // the two burst dates (window duration, not the since-last-success
    // clock) and the owner-policy end with both boundary facts.
    expect(readme).toContain(
      'the 2026-12-04 window stayed open five-plus days and ended 2026-12-09 by owner Actions policy, not by any repository change: 607 `startup_failure` runs over 130.7h (last in-class failure 2026-12-09T13:39:36Z, first healthy start 16:44:06Z), zero `pull_request_target` successes from 2026-12-02 until the policy, 104 PRs merged with no verify check',
    )
    // The index row must also carry the first-run record, so a reader
    // of the index alone cannot mistake the landed patrol for one that
    // has never run: both slots completed success, the patrol opened
    // tracker #4095, and the Dec 9 slot is the first to exercise the
    // spec 8 steps.
    expect(readme).toContain(
      'landed 2026-12-07 as `startup-failure-patrol.yml` and run: both first cron slots completed success 2026-12-08',
    )
    expect(readme).toContain(
      'opened tracker #4095, which carries the running count record',
    )
    expect(readme).toContain(
      'the Dec 9 slot is the first to exercise the clean-window all-clear path and the outcome record',
    )
    // The index row must also record the tracker's collateral close by
    // the spec 8 wiring merge and its reopen, so an index-only reader
    // cannot take either event for the window closing (the fifth
    // instance of the #4065 class, the docs#7830 relay-rewrite shape).
    expect(readme).toContain(
      'the tracker was collateral-closed one second after the spec 8 wiring PR #4096 merged, via a `Fixes #4095` keyword the relay rewrote into the PR body over the commit\'s `Refs`',
    )
    expect(readme).toContain(
      'reopened the same evening by the operations lane over its unmet close condition',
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

  it('records the successor owner close that superseded the recorded endgame: the replay ruling, the scoped reopen rule, and the green-silent expected shape of the 2026-12-11 slot', () => {
    // At 2026-12-10T14:34:56Z the org owner closed the successor
    // tracker with a detector-replay ruling before any clean-window
    // all-clear could arrive - the endgame the pre-slot paragraph
    // predicted (all-clear at the 2026-12-11 slot, reopen rule for a
    // collateral close) was superseded within six hours of being
    // recorded. Without this record, a responder reading the pre-slot
    // paragraph expects the successor open until Dec 11 and a reader
    // of the tenth-close paragraph expects the all-clear to be the
    // durable signal - both wrong for a finally-owner-closed tracker
    // whose all-clear can no longer land anywhere. The paragraph must
    // also scope the reopen rule to Bot closes: it was written for
    // sweep closes and applied ten times; a User close with its
    // ruling on the timeline is its own evidence.
    expect(runbook).toContain(
      '**Post-close verification 2026-12-10 18:55 UTC, the successor\'s own\nowner close, and the supersession of the recorded endgame:**',
    )
    expect(runbook).toContain('closed it two seconds later\nat 14:34:56Z (`not_planned`, actor `clubanderson`, a `User` close -')
    expect(runbook).toContain('the first close of a burst tracker in this repository\'s history\nmade by a human through the issue UI')
    expect(runbook).toContain('the filing is detector replay')
    expect(runbook).toContain('The same ruling closed every\nsame-day fresh tracker but one across the six-repo fleet within\nseven seconds (14:34:50Z through 14:35:00Z: console, console-kb\nthis tracker, console-marketplace, docs, homebrew-tap; the\nkubestellar-mcp tracker alone stayed open under its `hold` label;\norg-wide policies 28092-28097)')
    expect(runbook).toContain('tracked separately by the\nowner, not by this runbook: this lane does not file a competing\nissue for it')
    expect(runbook).toContain('The all-clear half is void as a tracker event and alive as a\n  window fact')
    expect(runbook).toContain('the\n  successor\'s closed state is NOT the window closing')
    expect(runbook).toContain('equally the\n  missing all-clear is NOT a live burst')
    expect(runbook).toContain('The reopen rule does not apply')
    expect(runbook).toContain('the reopen rule is hereby\n  scoped to `Bot` closes: a human close with its ruling on the\n  timeline is its own evidence')
    expect(runbook).toContain('a green\nsilent run - the patrol\'s first clean window ever in this\nrepository, by design, not a defect')
    expect(runbook).toContain('A fresh filing\non that or any later slot would mean a NEW in-class\n`startup_failure` run - a genuine recurrence, not replay - and is\nthe one outcome a responder should escalate')
    // The pre-slot paragraph's reopen-rule sentence must carry the
    // resolution pointer, so the prediction and its outcome read as
    // one record rather than two contradicting ones.
    expect(runbook).toContain('(Resolution, recorded below: it was not collateral-closed but\nowner-closed at 2026-12-10T14:34:56Z with a replay ruling, before\nany all-clear could arrive; the reopen rule does not apply to a\nhuman close, and the 2026-12-11 slot\'s expected shape is now a\ngreen silent clean window - see the post-close verification\nparagraph.)')
    // docs/slo.md must carry the supersession beside its successor
    // prediction, so an SLO-only reader is not left waiting for an
    // all-clear that can no longer arrive.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('**Superseded 2026-12-10 14:34:56Z**')
    expect(slo).toContain('the 2026-12-11 slot\'s expected shape is instead a green silent\nclean window with no open tracker to comment on')
    expect(slo).toContain('the close audit as first landed\nhad no human-close arm, so it reported that close as a standing\nfalse VIOLATION on every patrol run until the classifier learned\nthe closer-actor read (the human-close arm, landed 2026-12-11 in\n#4158: the audit now reads the close event\'s own actor, and a\n`User` close is its own evidence)')
    // The README index must carry the owner close beside the
    // successor-filing clause, so an index-only reader cannot expect
    // an open tracker waiting for its all-clear either.
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('the successor was then owner-closed 2026-12-10T14:34:56Z with a detector-replay ruling')
    expect(readme).toContain('a `User` close, its own evidence, not a collateral close')
    expect(readme).toContain('a standing false VIOLATION in the close audit as first landed until its spec 9 follow-up taught the classifier the closer-actor read (the human-close arm, #4158, landed 2026-12-11)')
    expect(readme).toContain('the 2026-12-11 slot\'s expected shape became a green silent clean window over no open tracker')
  })

  it('records the audit gap the successor owner close exposed and its 2026-12-11 fix: the human-close arm judges a User close by its closer', () => {
    // The close audit exists to catch collateral closes, and every
    // collateral close in this repository's class was a bot close.
    // The successor's owner close is the first User close of a burst
    // tracker; the classifier as first landed accepted only the
    // patrol's clean-window comment as compliant evidence, so it
    // reported the one close this repository most trusts as its
    // seventh standing VIOLATION on every wired patrol run. The fix
    // (#4158, landed 2026-12-11) taught the classifier the
    // closer-actor read the events walk already fetches; the record
    // must keep the gap's history (what the by-hand run returned
    // before the fix), the actor read the fix taught it, and the
    // landed note that closes the gap - so a reader of the violation
    // count knows which closes predate the arm.
    expect(runbook).toContain('It had no human-close arm, so the by-hand run\n  before the fix reported the successor\'s owner close as its\n  seventh VIOLATION (`trackers:2, closes:7, violations:7`, verified\n  live 2026-12-10 ~18:50 UTC)')
    expect(runbook).toContain('was a standing false violation\n  over the one close this repository most trusts')
    expect(runbook).toContain('a human close is its own evidence,\nexactly the trust the all-clear grants the patrol\'s comment')
    expect(runbook).toContain('**The human-close arm landed 2026-12-11 (#4158)**')
    expect(runbook).toContain('the classifier reads the close event\'s\n  own actor')
    expect(runbook).toContain('the wired step\'s violation count no longer\n  carries the owner close')
    // The spec 9 section itself must carry the landed follow-up, so
    // the change is recorded where the landed step's contract lives.
    const specs = readFileSync(join(RUNBOOK_DIR, 'prevention-specs.md'), 'utf-8')
    expect(specs).toContain("**Follow-up (the human-close arm, from the 2026-12-10 successor\nowner-close record) - landed 2026-12-11 in #4158:**")
    expect(specs).toContain('the projection now carries\n`actor.type` beside `event`/`created_at`, and `classifyClose`\ncarries the `User`-close arm')
    expect(specs).toContain('Bot closes keep the all-clear requirement\nunchanged: every collateral close in this repository\'s class was a\nbot close, and that is the class the audit exists to catch')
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
