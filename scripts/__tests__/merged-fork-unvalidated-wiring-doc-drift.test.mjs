/**
 * merged-fork-unvalidated-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the merged-fork-unvalidated-count mode's
 * coverage claim to the actual workflow wiring state, in both
 * directions (the docs #7929 port; this repository's live instances
 * are PR #4161/#4167, 12 zero-job red runs merged 2026-12-11 while
 * carrying needs-ok-to-test).
 *
 * The `merged-fork-unvalidated-count` mode of
 * `scripts/startup-failure-patrol.mjs` counts the window's
 * `pull_request` runs concluded `failure` whose jobs endpoint reports
 * zero jobs - the record a fork PR leaves when prow's tide merges it
 * while its GitHub Actions workflows were never approved - so the
 * class has a detector the conclusion-reading arms can never provide.
 * The mode's contract is behavior-tested in
 * `scripts/__tests__/startup-failure-patrol.test.mjs` (spawn) and
 * `scripts/__tests__/startup-failure-patrol-main.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke it lives under
 * `.github/workflows/startup-failure-patrol.yml` (Prevention spec 14
 * of the incident-response runbook, the docs PR #7930 precedent) and
 * needs a workflows-capable lane, so the step is pending and this
 * suite pins that the docs say so.
 *
 * This is the console-kb instance of the same wiring-pins family as
 * `stuck-queued-wiring-doc-drift.test.mjs` (docs' #7929 block): without
 * pins the not-yet-wired wording could silently rot in either
 * direction (a landed step still described as unwired, or
 * present-tense coverage while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of any workflow invokes the mode, the
 *   runbook's detection-section record and the docs/slo.md entry
 *   must carry the not-yet wording anchored to this mode's own
 *   subject, and the by-hand backstop command must stay runnable
 *   verbatim from any checkout;
 * - once a step invokes `merged-fork-unvalidated-count`, the
 *   not-yet wording must be dropped in the same PR that lands it,
 *   and the invoking workflow must carry the alarm branch (an
 *   `exit 1`), the same both-direction pin the stuck wiring pins use.
 *   The step landed 2026-12-13 (Prevention spec 14's workflow half,
 *   issue #4216), so the wired arm owns the current state.
 *
 * The pending pins are anchored to this half's own slice of
 * docs/slo.md (between its entry's opening anchor and the "Separately"
 * paragraph that follows it) on BOTH sides of the flip, the #4096
 * collision class: docs/slo.md carries several near-identical
 * "not yet invoked/wired" clauses whose own steps stay genuinely
 * unwired, and an un-anchored assertNotRegex scanning the whole
 * document fails the suite on a doc that is right when a sibling
 * entry's clause trips it.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SCRIPT = join(REPO_ROOT, 'scripts', 'startup-failure-patrol.mjs')
const LIB = join(REPO_ROOT, 'scripts', 'lib', 'startup-failure-patrol.mjs')

/**
 * This half's own slice of docs/slo.md: from the entry's opening
 * anchor to the "Separately" paragraph that follows it. The flip
 * assertions read only this slice so that another entry's paragraph
 * (which carries its own copy of the same hand-off wording) cannot
 * trip them - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling suites' slices use: a moved heading must
 * fail the suite, not silently widen the slice.
 */
function unvalidatedEntrySlice(slo) {
  const start = slo.indexOf('A seventh blind spot is the inverse of the sixth')
  const end = slo.indexOf('Separately, the section 2 "known exception" above')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'unvalidated entry anchors missing or out of order in docs/slo.md; ' +
        'update unvalidatedEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** Every workflow that invokes the unvalidated mode (normally zero). */
function listUnvalidatedInvokees() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .filter((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes('merged-fork-unvalidated-count'),
    )
    .sort()
}

describe('merged-fork-unvalidated-count wiring doc drift', () => {
  // The detection-section record is pinned from ITS OWN part file, not
  // the joined runbook: prevention-specs.md's spec 14 carries its own
  // copy of the same not-yet wording and the same by-hand command (it
  // is the workflow half's apply sheet), so a whole-runbook pin let
  // the spec's copy satisfy a stripped detection record - the same
  // cross-half satisfaction the stuck suite's slo.md slice prevents.
  const detection = readFileSync(
    join(RUNBOOK_DIR, 'detection-and-response.md'),
    'utf8',
  )
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf8')
  const entry = unvalidatedEntrySlice(slo)
  const invokees = listUnvalidatedInvokees()
  const script = readFileSync(SCRIPT, 'utf8')
  const lib = readFileSync(LIB, 'utf8')

  it('the mode the docs cite stays defined in the script (the citation cannot rot)', () => {
    expect(script).toContain("case 'merged-fork-unvalidated-count':")
    expect(script).toContain('merged-fork-unvalidated-count')
  })

  it('the lib helpers the docs cite stay exported (the citation cannot rot)', () => {
    expect(lib).toContain('export function buildUnvalidatedCandidatesUrl')
    expect(lib).toContain('export function buildRunJobsCountUrl')
    expect(lib).toContain('export function unvalidatedStatus')
    expect(lib).toContain('export const DEFAULT_UNVALIDATED_WINDOW_HOURS')
  })

  it('the runbook detection section names the class, the mode, and the by-hand backstop', () => {
    expect(runbook).toContain('A merge no check ever ran for')
    expect(runbook).toContain('merged-fork-unvalidated-count')
  })

  it('the runbook carries Prevention spec 14 with the step YAML while unwired', () => {
    if (invokees.length > 0) return // flips when the step lands
    // The spec is the workflows lane's mechanical apply sheet: the
    // heading, the step name, the stable dedup title, and the alarm
    // branch must stay in the runbook until the workflow half lands.
    expect(runbook).toContain(
      '### Spec 14: `startup-failure-patrol.yml` merged-without-validation step (the zero-validation merge class)',
    )
    expect(runbook).toContain('- name: Check for merged-without-validation runs')
    expect(runbook).toContain(
      'Workflow failure: merge no check ever ran for',
    )
    expect(runbook).toContain('node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count')
    expect(runbook).toContain('```yaml')
  })

  it('while the patrol step is unlanded, both docs carry the not-yet wording anchored to the mode', () => {
    if (invokees.length > 0) return // flips when the step lands
    // The not-yet wording, anchored to THIS entry's own subject (the
    // mode name), not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toContain('merged-fork-unvalidated-count')
    expect(entry).toMatch(/No workflow step invokes\s+`merged-fork-unvalidated-count`/)
    expect(detection).toMatch(
      /`merged-fork-unvalidated-count` mode is not yet invoked by any\s+workflow/,
    )
    // the manual command must be runnable verbatim from any checkout,
    // from the detection section itself
    expect(detection).toMatch(
      /REPOSITORY=kubestellar\/console-kb node scripts\/startup-failure-patrol\.mjs merged-fork-unvalidated-count/,
    )
  })

  it('when a patrol step lands, it invokes the tested mode with the alarm branch', () => {
    if (invokees.length === 0) return // pins only once the step exists
    for (const wf of invokees) {
      const text = readFileSync(join(WORKFLOWS_DIR, wf), 'utf8')
      expect(text, `${wf} invokes the unvalidated mode`).toMatch(
        /merged-fork-unvalidated-count/,
      )
      // the alarm branch: a detected count must file (issue or
      // comment) and record its action, not just log. Since #4360
      // (the #4355 workflow half) the branch no longer ends in
      // `exit 1` - a detected window concludes success and the
      // record step carries the verdict.
      expect(text).toMatch(/unvalidated_action=(comment|issue)/)
    }
  })

  it('once a workflow step lands, the not-yet wording must be gone', () => {
    if (invokees.length === 0) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes\s+`merged-fork-unvalidated-count`/)
    expect(detection).not.toMatch(
      /`merged-fork-unvalidated-count` mode is not yet invoked by any\s+workflow/,
    )
    // And the landed state is claimed present-tense, anchored to the
    // mode name.
    expect(entry).toContain('merged-fork-unvalidated-count')
  })

  it('the record carries the unvalidated legs beside the stuck legs (the docs #7930 shape)', () => {
    // The record contract the patrol-summary mode already implements:
    // the unvalidated legs exist in the lib record builder and the
    // rows table, so a wired step has somewhere to bind them - and a
    // regression that drops either half fails here.
    expect(lib).toContain('unvalidated_status: String(unvalidatedStatus)')
    expect(lib).toContain("['unvalidated_status', 'Unvalidated-merge status']")
    expect(lib).toContain("['unvalidated_run_count', 'Runs merged unvalidated']")
  })

  // The unvalidated arm's ACTION leg (issue #4234, the #4197
  // stuck-action convention one window later): the workflow step
  // writes `unvalidated_action` to $GITHUB_OUTPUT on each of its
  // three non-error exit paths (none/comment/issue, landed with
  // #4217), and the summary step binds UNVALIDATED_ACTION to it (the
  // #4234 workflow half, landed from Prevention spec 14's update),
  // so a filing reads as the filing it is in the one grep-able line.
  // The script half landed first (the record leg, the vocabulary,
  // the validation). These two pins hold both halves to the same
  // change (the #25697 recorded-broken-state convention the stuck
  // suite's action pins follow): the constant stays true in the same
  // change that lands the binding, and fails in both directions - a
  // landing without the flip, or a flip without the binding.
  it('records whether the summary step binds UNVALIDATED_ACTION, matching the workflow state', () => {
    const SUMMARY_STEP_BINDS_UNVALIDATED_ACTION = true
    const wf = readFileSync(join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'), 'utf8')
    // walk the workflow's steps the way the engine does: split on the
    // step bullet at 6-space indent
    const steps = wf.split(/^ {6}- /m).slice(1)
    const summaryStep = steps.find((s) => /Write patrol outcome record/.test(s.split('\n')[0]))
    expect(summaryStep, 'the patrol workflow has a summary step').toBeDefined()
    const envHeader = /\n {8}env:\n/.exec(summaryStep)
    let binds = false
    if (envHeader !== null) {
      const envLines = summaryStep.slice(envHeader.index + envHeader[0].length).split('\n')
      for (const line of envLines) {
        if (line.trim() === '') continue
        const indent = line.length - line.trimStart().length
        if (indent <= 8) break
        if (/^ {10}UNVALIDATED_ACTION:/.test(line)) { binds = true; break }
      }
    }
    expect(binds).toBe(
      SUMMARY_STEP_BINDS_UNVALIDATED_ACTION,
      binds
        ? 'the summary step binds UNVALIDATED_ACTION but SUMMARY_STEP_BINDS_UNVALIDATED_ACTION is false; flip the constant in the same change (issue #4234)'
        : 'the summary step dropped its UNVALIDATED_ACTION binding (#4234 landed it): restore the env line or flip SUMMARY_STEP_BINDS_UNVALIDATED_ACTION to false in the same change (issue #4234)',
    )
  })

  it('the unvalidated step writes unvalidated_action on its non-error exit paths (the wiring the binding reads)', () => {
    // The writes themselves landed with the step (#4217): this pin
    // holds them in place so the binding a workflows-capable lane
    // lands has something to read - a workflow edit dropping any one
    // of the three writes fails here before the record half can be
    // blamed for the unknown leg.
    const wf = readFileSync(join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'), 'utf8')
    const steps = wf.split(/^ {6}- /m).slice(1)
    const unvalidatedStep = steps.find((s) => /Check for merged-without-validation runs/.test(s.split('\n')[0]))
    expect(unvalidatedStep, 'the patrol workflow has an unvalidated step').toBeDefined()
    const writes = [...unvalidatedStep.matchAll(/^ {10,}echo "unvalidated_action=([a-z_]+)" >> "\$GITHUB_OUTPUT"$/gm)].map((m) => m[1])
    // none (measured clean window), comment and issue (the alarm
    // branch's two filings) - the three words the wired arms produce;
    // cancel_clean joins only if a re-run sweep ever lands here
    // (reserved vocabulary).
    const wired = writes.includes('none') && writes.includes('comment') && writes.includes('issue')
    expect(wired, `expected the three unvalidated_action writes, got: ${JSON.stringify(writes)}`).toBe(true)
  })

  // The #4324 instance record (issue #4349, the wired step's first
  // live catch, 2026-12-19): the detection section must keep the
  // triage outcome of every instance this repository records, the
  // same both-direction pin the instance-count pins above carry - a
  // record that names the instance but not its triage leaves the
  // next reader re-running a validation that already passed, and a
  // record that claims a triage that was never performed is worse
  // than none. Red-first verified: before the record landed, the
  // #4324 pin failed on the then-current text (which named only
  // #4161/#4167, whose triage the docs #7929 canonical write-up
  // carries).
  it('the detection section records the #4324 instance and its triage outcome (issue #4349)', () => {
    expect(detection).toContain('#4324')
    expect(detection).toContain('#4349')
    expect(detection).toMatch(/wired step's first\s+live catch/)
    // The triage verdict, anchored to the merge commit it ran at so
    // the claim is checkable, not folklore.
    expect(detection).toMatch(/bf47b4ec/)
    expect(detection).toMatch(/passed everything the\s+merge skipped/)
    // The narrower-than-the-red-runs residual the triage found: the
    // three PR-only gates. Naming them keeps the prevention
    // conversation anchored on the real gap (gates with no push arm)
    // instead of on the 9 red runs the push-event runs already
    // covered.
    expect(detection).toContain('mission-content-validation.yml')
    expect(detection).toContain('kb-quality-enforcement.yml')
    expect(detection).toContain('mission-safety-scan.yml')
  })

  it('the slo.md instance count carries the third instance and its first-catch reading', () => {
    expect(entry).toContain('six')
    expect(entry).toContain('#4324')
    expect(entry).toContain('first live catch')
    // issue #4536's pair: the two 2026-12-28 instances the
    // created-keyed window missed (the flip-keyed window's reason)
    expect(entry).toContain('#4479')
    expect(entry).toContain('#4483')
    expect(entry).toContain('#4536')
    // issue #4561's instance: the 2026-12-21 merge doubly orphaned
    // by its 53.7h gap - outside the pre-fix created-keyed window
    // AND the post-fix 26h flip-keyed window, caught only by the
    // hand replay, superseded on master by the 21a954af bump
    expect(entry).toContain('#4353')
    expect(entry).toContain('#4561')
    expect(entry).toContain('21a954af')
  })

  // Issue #4561's record: the sixth instance the hand replay found,
  // plus the deferred #4479/#4483 triage outcomes PR #4537 promised
  // and never delivered. The pins hold the detection section to
  // carrying both records (the #4349 convention: every instance's
  // triage outcome stays recorded so the next reader never re-runs
  // a validation that already passed).
  it('the detection section records the #4353 instance and the #4479/#4483 triage outcomes (issue #4561)', () => {
    expect(detection).toContain('#4353')
    expect(detection).toContain('#4561')
    // the triage verdicts, anchored to what makes them checkable:
    // the superseding commit for #4353, the pinned charts for the
    // #4536 pair
    expect(detection).toContain('21a954af')
    expect(detection).toContain('2.5.1 / 2.0.23')
  })

  // Issue #4536's window re-key: the fetch bound widens to 96h
  // while the real window stays 26h, and the client-side filter
  // restores the real window on each row's `updated_at`. The drift
  // pins below hold the lib's new exports, the projection's new
  // column, and the docs' description of the staged query to the
  // same change (the #25697 recorded-broken-state convention).
  it('the lib carries the flip-keyed window helpers and the projection carries the updated_at column (issue #4536)', () => {
    expect(lib).toContain('export const DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS')
    expect(lib).toContain('export function unvalidatedFetchCutoff')
    expect(lib).toContain('export function filterUnvalidatedCandidatesToWindow')
    expect(lib).toContain('DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS = 96')
    expect(lib).toContain('.updated_at // ""')
  })

  it('both docs describe the widened fetch and the client-side flip filter (issue #4536)', () => {
    expect(detection).toContain('DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS')
    expect(detection).toMatch(/restored client-side on\s+each row's `updated_at`/)
    expect(detection).toContain('#4479')
    expect(detection).toContain('#4483')
    expect(entry).toContain('DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS')
    expect(entry).toMatch(/restored client-side on each row's `updated_at`/)
  })

  it('the record the docs describe carries the unvalidated_action leg with the unknown-never-none default', () => {
    // The script half the pending arm above leaves unwired: the
    // record leg exists in the lib builder and the CLI emission, so
    // a workflows-capable lane has somewhere to bind the env - and a
    // regression that drops the leg fails here (a doc claim with no
    // record behind it is the citation-rot class this suite exists
    // for).
    expect(lib).toContain('unvalidatedAction = \'unknown\'')
    expect(lib).toContain('unvalidated_action: String(unvalidatedAction)')
    expect(lib).toContain("['unvalidated_action', 'Unvalidated arm action']")
    expect(script).toContain('UNVALIDATED_ACTION_VOCABULARY')
    expect(script).toContain('unvalidated_action: record.unvalidated_action')
    // and the docs keep claiming the leg and its polarity, anchored
    // to this entry's own slice (the #4096 collision class)
    expect(entry).toContain('unvalidated_action')
    expect(entry).toMatch(/literal `unknown`[^.]*never `none`/)
  })
})
