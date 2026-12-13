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
 * changes (this lane's token cannot push workflow files, which is why
 * the pending wording exists at all).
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
      // the alarm branch: a detected count must red the calling job, not
      // just log
      expect(text).toMatch(/exit 1/)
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

  it('the docs describe the final-head classifier the script implements (issue #4213, both directions)', () => {
    // The mode's query grew a third stage (the commits/<head_sha>/pulls
    // head comparison with its pulls?head= fork fallback), and its
    // class narrowed to runs at the PR's final head. A doc that still
    // says "two-stage" or "at either stage" describes a classifier
    // the script no longer runs - the drift this pin catches in both
    // directions: the three-stage shape and the head filter must be
    // stated wherever the mode's query is described, and the stale
    // two-stage wording must be gone. Wrapped phrases are joined
    // before matching (the runbook wraps mid-sentence).
    const joinedDetection = detection.replace(/\s+/g, ' ')
    const joinedEntry = entry.replace(/\s+/g, ' ')
    const joinedSpec = readFileSync(
      join(RUNBOOK_DIR, 'prevention-specs.md'),
      'utf8',
    ).replace(/\s+/g, ' ')
    // the classifier's contract words, in every doc surface that
    // describes the mode's query
    expect(joinedDetection).toContain('a three-stage query')
    expect(joinedDetection).toContain('at the PR\'s final head')
    expect(joinedDetection).toContain('never reads as excluded')
    expect(joinedDetection).toContain('pulls?head=<owner>:<branch>&state=all')
    expect(joinedEntry).toContain('a three-stage query')
    expect(joinedSpec).toContain('a three-stage query')
    // the stale wording is gone from every surface that describes
    // this mode (the SLO entry, the detection record, and the spec)
    expect(joinedDetection).not.toMatch(/a two-stage query/)
    expect(joinedEntry).not.toMatch(/a two-stage query/)
    expect(joinedSpec).not.toMatch(/a two-stage query \(the/)
    // the script half actually implements what the docs claim: the
    // head projection, the fork fallback and the head comparison are
    // in the code the docs cite
    expect(lib).toContain('.head_sha // ""')
    expect(lib).toContain('export function buildPullsByHeadUrl')
    expect(script).toContain('function zeroJobRunCounts')
    expect(script).toContain('commits/${runHeadSha}/pulls')
  })
})
