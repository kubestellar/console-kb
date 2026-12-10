/**
 * Documentation-drift invariants for the push-triggered
 * `Fuzzing`/`Scripts Tests` alert blind spot documented in
 * runbooks/incident-response-scheduled-workflow-failure/ (split #4145)'s
 * "push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert"
 * incident class.
 *
 * The incident class makes five verifiable claims about files in this
 * repository:
 *
 *   1. The alert (scheduled-workflow-failure-issue.yml) gates its
 *      failure arm on `event == 'schedule'`, the name-based
 *      `Build Mission Index` case, AND the event-scoped push arm for
 *      `Fuzzing`/`Scripts Tests` (spec 2, landed): a push-triggered
 *      failure of either test workflow files a `workflow-failure`
 *      issue. Both test workflows run `on: push` to master with no
 *      `paths:` filter (fuzz.yml, scripts-tests.yml), which is what
 *      made the gap reachable before the arm landed.
 *   2. The false-red half of cause A (the merge race) is fixed in code:
 *      the orphan-index invariant in runbook-catalog-invariants.test.mjs
 *      classifies "every orphan is a file a fresh rebuild of the same
 *      tree indexes" as the known merge-race (logged, passed) instead of
 *      failing. The runbook must keep describing this discriminator
 *      while the code keeps providing it - if either half changes, this
 *      test forces the pairing.
 *   3. Cause B (a coverage-threshold dip, first seen 2026-12-05) is a
 *      distinct failure path through the same blind spot: the same
 *      `npm test` step fails at scripts/vitest.config.mjs's global
 *      branch threshold when a merge lowers the suite's aggregate ratio
 *      below the floor. The runbook must keep it documented as a second
 *      cause (not the race), with the threshold value paired to the
 *      config, and docs/slo.md must carry the same instance.
 *   4. The alert-coverage half landed as the `.github/workflows/**`
 *      change the runbook's spec 2 specified; the runbook keeps the
 *      spec as the record of the applied shape, and docs/slo.md
 *      records the closure.
 *   5. docs/slo.md's follow-up section records the third blind spot with
 *      the same shape as the first two (finding, evidence, fixed half,
 *      spec-carrier pointer).
 *   6. Cause C (exec-site ledger line drift racing a gate's own landing,
 *      first seen 2026-12-05T00:42Z) is a third distinct failure path
 *      through the same blind spot: a merge moved ledgered exec sites
 *      the merging branch's green checks predated, and the ledger
 *      ratchet (scripts/check-exec-sites-ledger.mjs --strict plus its
 *      real-tree tests) reddened both workflows post-merge. The runbook
 *      must keep it documented as its own cause, the ledger gate it
 *      exercises must keep existing, and docs/slo.md and the README
 *      index row must carry the same instance.
 *
 * The seventeen verified silent push failures (2026-11-08 through
 * 2026-12-05: eleven cause-A race runs, four cause-B coverage-threshold
 * runs, two cause-C ledger-drift runs) were diagnosed from GitHub's
 * Actions API; the facts about this repository's own files are the part
 * that can silently rot, so they are pinned here. Pure filesystem
 * reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK_DIR = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const ALERT_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'scheduled-workflow-failure-issue.yml')
const FUZZ_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'fuzz.yml')
const SCRIPTS_TESTS_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'scripts-tests.yml')
const INVARIANTS_TEST = join(
  REPO_ROOT, 'scripts', '__tests__', 'runbook-catalog-invariants.test.mjs',
)
const BUILD_INDEX = join(REPO_ROOT, 'scripts', 'build-index.mjs')

describe('push-triggered test-failure alert-gap runbook drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')

  it('documents the incident class with its evidence table', () => {
    expect(runbook).toContain(
      '## Incident class: push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert (three causes: the merge-race red flash, the coverage-threshold dip, and the exec-site ledger line drift)',
    )
    // Worked examples from the verified instances: the 2026-12-04 19:38Z
    // instance (run + merge SHA) and the November recurrence that bounds
    // the class's history.
    expect(runbook).toContain('47410367160')
    expect(runbook).toContain('9005acb')
    expect(runbook).toContain('2026-11-08 01:50')
    // The 2026-12-05 coverage-threshold instance (cause B): both merge
    // SHAs and the exact failing metric, so the second cause cannot
    // silently vanish from the evidence table.
    expect(runbook).toContain('0d5e70fc')
    expect(runbook).toContain('3b1b9543')
    expect(runbook).toContain('83.97%')
    expect(runbook).toContain('### Cause B: a coverage-threshold dip (first seen 2026-12-05, NOT a race)')
  })

  it('documents cause B with the PR-side mechanism that let it reach master', () => {
    // The 2026-12-05 instance reached master because the merging PR's own
    // checks never ran: first-time-fork workflow approval held the five
    // pull_request runs with zero jobs until the merge finalized them.
    // The runbook's triage guidance depends on this being recorded.
    expect(runbook).toContain('first from a fork')
    expect(runbook).toContain('zero jobs')
    // Cause B is distinguished from cause A precisely because the race
    // discriminator is irrelevant to it: the docs must keep saying so.
    expect(runbook).toContain('Cause B has no code half to fix')
    expect(runbook).toContain('coverage restoration or threshold re-baselining')
  })

  it('documents cause C: the exec-site ledger line drift that raced the gate landing', () => {
    // The 2026-12-05T00:42Z instance is a third, distinct cause of the
    // same blind spot: PR #4016 moved both ledgered exec sites in
    // mission-content-validation.mjs (162/206 -> 200/244) two minutes
    // after the ledger gate itself (PR #4011) merged, and #4016's green
    // PR checks predated the gate, so the drift surfaced only on the
    // post-merge push run. The runbook must keep it as its own cause
    // with the discriminating log shape, or a recurrence gets triaged
    // as the race (which it is not).
    expect(runbook).toContain(
      '### Cause C: exec-site ledger line drift racing a gate\'s own landing (first seen 2026-12-05, NOT a race, NOT a coverage issue)',
    )
    // The evidence-table row's load-bearing facts: both run IDs, the
    // merge SHA, the line movement, and the 44-minute red window.
    expect(runbook).toContain('47456284840')
    expect(runbook).toContain('47456284809')
    expect(runbook).toContain('f57bec50')
    expect(runbook).toContain('162/206 -> 200/244')
    expect(runbook).toContain('44 minutes red')
    // The mechanism that let it bypass PR CI must stay recorded: the
    // branch's checks ran against a base that lacked the gate.
    expect(runbook).toContain('ran against a base that lacked the gate')
    // The triage and mitigation steps must keep naming the ledger
    // command that detects a recurrence in seconds.
    expect(runbook).toContain('node check-exec-sites-ledger.mjs --strict')
    // The three-cause framing must not regress to two.
    expect(runbook).toContain(
      'three causes: the merge-race red flash, the coverage-threshold dip, and the exec-site ledger line drift',
    )
  })

  it('keeps the exec-site ledger gate cause C exercises in place and its file line-pinned', () => {
    // Cause C's triage depends on two halves existing in code: the
    // ledger gate itself (scripts/check-exec-sites-ledger.mjs, run
    // --strict by the scripts/ exec-site ledger job) and the ledger
    // file it checks (.github/exec-sites.txt). If either is renamed or
    // removed, the runbook's cause-C guidance is dead text - this pairs
    // them the way the race pairs its discriminator.
    const ledgerScript = readFileSync(
      join(REPO_ROOT, 'scripts', 'check-exec-sites-ledger.mjs'), 'utf-8',
    )
    expect(ledgerScript).toContain('--strict')
    expect(ledgerScript).toContain('exec-sites.txt')
    const ledger = readFileSync(
      join(REPO_ROOT, '.github', 'exec-sites.txt'), 'utf-8',
    )
    // The entries are file:line-pinned; the first instance moved
    // mission-content-validation.mjs's sites, so that file must keep
    // ledgered entries (line numbers move, the file reference stays).
    expect(ledger).toContain('scripts/mission-content-validation.mjs:')
    // The ledger's own header names the moved-site rule the runbook's
    // cause-C section cites as "working as designed".
    expect(ledger).toContain('A MOVED site (line')
    expect(ledger).toContain('change) also fails')
  })

  it('records the cause-C instance in docs/slo.md and the runbooks/README.md index row', () => {
    // The blind-spot record must be complete in every surface that
    // carries the class: slo.md's follow-up paragraph, the README's
    // index row for the runbook, and the count sentences in both.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A third cause')
    expect(slo).toContain('47456284809')
    expect(slo).toContain('f57bec50')
    expect(slo).toContain('2,466 of')
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    expect(readme).toContain('three causes')
    expect(readme).toContain('exec-site-ledger line-drift failures')
    expect(readme).toContain('#4018')
    // The count sentences must include the cause-C runs, not stop at
    // the cause-B four.
    expect(readme).toContain('seventeen silent red push runs')
  })

  it('keeps the vitest coverage threshold the runbook blames for cause B at the value the docs quote', () => {
    // The runbook's cause-B section quotes a 84% branch floor and the
    // measured 83.97% / 84.07% numbers around it. If the threshold moves,
    // the numbers (and the margin guidance) go stale: this pairs the
    // config to the prose the way the race pairs the discriminator.
    const vitestConfig = readFileSync(
      join(REPO_ROOT, 'scripts', 'vitest.config.mjs'), 'utf-8',
    )
    const branchFloor = /branches:\s*(\d+)/.exec(vitestConfig)
    expect(branchFloor, 'scripts/vitest.config.mjs no longer sets a numeric branches threshold').not.toBeNull()
    // The runbook quotes the floor inline in the error-message text and
    // in the evidence table row; both must track the real threshold.
    expect(runbook).toContain(`global threshold (${branchFloor[1]}%)`)
    expect(runbook).toContain(`branches 83.97% vs ${branchFloor[1]}%`)
    expect(runbook).toContain('84.07%')
    // slo.md's follow-up must carry the same cause-B instance with the
    // same run IDs, so the blind-spot record stays complete there too.
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('47478282443')
    expect(slo).toContain('A second cause was confirmed on 2026-12-05')
  })

  it('keeps the landed push arm and its doc claim paired: the alert gate covers both test workflows on master push runs', () => {
    // The incident class rested on a three-part shape: (a) the alert's
    // failure arm was gated on schedule-or-Build-Mission-Index, (b) both
    // test workflows run on push to master, (c) neither carries a
    // `paths:` filter that would exclude mission merges. Spec 2 landed
    // (the event-scoped push arm below), so the coverage claim flipped:
    // this now pins the LANDED state - the alert must keep the arm and
    // docs/slo.md must keep claiming coverage, in the same change.
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    expect(alert).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(alert).toContain("github.event.workflow_run.event == 'schedule'")
    expect(alert).toContain("github.event.workflow_run.name == 'Build Mission Index'")
    // Spec 2, landed: the event-scoped push arm for the two test
    // workflows. Dropping either half (the arm or the docs claim) must
    // fail here - that pairing is the whole point of this assertion.
    expect(alert).toContain("github.event.workflow_run.event == 'push' &&")
    expect(alert).toContain("github.event.workflow_run.name == 'Fuzzing'")
    expect(alert).toContain(
      "github.event.workflow_run.name == 'Scripts Tests'",
    )
    // The watch list must name both test workflows, or the workflow_run
    // trigger never fires for them regardless of the gate.
    expect(alert).toContain('      - "Scripts Tests"')

    for (const wf of [FUZZ_WORKFLOW, SCRIPTS_TESTS_WORKFLOW]) {
      const body = readFileSync(wf, 'utf-8')
      // `on.push.branches: ["master"]` at the top level of the trigger
      // block, in either order relative to pull_request.
      const pushBlock = /^  push:\n    branches: \["master"\]|^  push:\n    branches: \[master\]/m
      expect(pushBlock.test(body), `${wf} no longer runs on push to master`).toBe(true)
      // A `paths:` filter on the push trigger would make mission merges
      // stop triggering these workflows - the race would vanish and the
      // runbook's premise with it.
      expect(
        /push:\n\s+branches:[^\n]*\n\s+paths:/.test(body),
        `${wf} gained a paths: filter on its push trigger - the incident class no longer applies as documented`,
      ).toBe(false)
    }
  })

  it('keeps the false-red fix and its description paired: the discriminator exists in code and the runbook names it', () => {
    const invariants = readFileSync(INVARIANTS_TEST, 'utf-8')
    expect(invariants).toContain('classifyOrphans')
    expect(invariants).toContain('[orphan-index race]')
    // The read-only rebuild the discriminator uses is exported from
    // build-index.mjs; if that export is renamed or removed, the
    // discriminator breaks silently.
    const buildIndexSrc = readFileSync(BUILD_INDEX, 'utf-8')
    expect(buildIndexSrc).toContain('export async function computeIndex')
    // The runbook must keep describing the discriminator (the "Fixed"
    // paragraph), not regress to presenting the red flash as unfixed.
    expect(runbook).toContain('distinguishes the race from real staleness')
    expect(runbook).toContain('`[orphan-index race]`')
  })

  it('carries the alert-coverage spec in the runbook, named by its event-scoped shape', () => {
    // Spec 2 (extended) is the workflow-file half's durable home; the
    // event-scoped gate text is what distinguishes it from the original
    // #3980 shape (bare name arm, pull_request noise flagged as open).
    expect(runbook).toContain(
      "github.event.workflow_run.event == 'push' &&",
    )
    expect(runbook).toContain(
      "github.event.workflow_run.name == 'Scripts Tests'",
    )
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    // The README index row must name the incident class and both halves.
    expect(readme).toContain('merge-race red flashes')
    expect(readme).toContain('race discriminator')
    expect(readme).toContain('spec 2')
  })

  it('records the third alert blind spot in docs/slo.md follow-up section', () => {
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A third alert blind spot was confirmed on 2026-12-04')
    // The fixed half and the spec-carrier pointer must both stay.
    expect(slo).toContain('Eleven such silent red')
    expect(slo).toContain('classifies "every orphan is a file the rebuild indexes')
    expect(slo).toContain('now names `Scripts Tests` in its watch list')
    expect(slo).toContain('the event-scoped push arm for both test workflows')
  })
})
