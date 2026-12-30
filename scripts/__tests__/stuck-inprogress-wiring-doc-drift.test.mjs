/**
 * stuck-inprogress-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the stuck-inprogress-count mode's coverage
 * claim to the actual workflow wiring state, in both directions.
 *
 * The `stuck-inprogress-count` mode of
 * `scripts/startup-failure-patrol.mjs` (the finished-jobs residue
 * class, the sibling of the stuck-queued window - the
 * console-marketplace #1544/#1545 landed shape, its homebrew-tap
 * sibling #1251) counts the repository's runs still `in_progress`
 * older than `STUCK_INPROGRESS_THRESHOLD_HOURS` so the class has a
 * detector neither the conclusion-reading arms (a stuck run has no
 * conclusion) nor the age-reading liveness legs (a stuck run keeps
 * updating the newest-run age) can ever provide. The mode's contract
 * is behavior-tested in
 * `scripts/__tests__/startup-failure-patrol.test.mjs` (spawn) and
 * `scripts/__tests__/startup-failure-patrol-main.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke it lives under
 * `.github/workflows/startup-failure-patrol.yml` (a future
 * Prevention spec, the stuck-queued step's twin) and needs a
 * workflows-capable lane, so the step is pending and this suite pins
 * that the docs say so.
 *
 * This is the console-kb instance of the tap's
 * `test_canary_summary_wiring_doc_drift.py` wiring-pins family
 * (homebrew-tap issue #901's family, the stuck-queued sibling suite
 * the same shape): without pins the not-yet-wired wording could
 * silently rot in either direction (a landed step still described as
 * unwired, or present-tense coverage while no step exists) with no
 * failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of any workflow invokes the mode, the
 *   runbook's detection-section record and the docs/slo.md entry
 *   must carry the not-yet wording anchored to this mode's own
 *   subject, and the by-hand backstop command must stay runnable
 *   verbatim from any checkout;
 * - once a step invokes `stuck-inprogress-count`, the not-yet wording
 *   must be dropped in the same PR that lands it, and the invoking
 *   workflow must carry the alarm branch (an `exit 1`), the same
 *   both-direction pin the stuck-queued wiring pins use.
 *
 * The pending pins are anchored to this half's own slice of
 * docs/slo.md (between its section anchor and the next section that
 * follows it) on BOTH sides of the flip, the #4096 collision class:
 * docs/slo.md carries several near-identical "not yet
 * invoked/wired" clauses whose own steps stay genuinely unwired, and
 * an un-anchored assertNotRegex scanning the whole document fails
 * the suite on a doc that is right when a sibling entry's clause
 * trips it.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes (this lane's token cannot push workflow files,
 * which is why the pending wording exists at all).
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

/**
 * This half's own slice of docs/slo.md: from the entry's opening
 * anchor (the fifteenth gap's first sentence) to the References
 * heading that follows it (this entry is the section's last). The
 * flip assertions read only this slice so that another entry's
 * paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip them - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling suites' slices use: a moved heading must
 * fail the suite, not silently widen the slice.
 */
function stuckInprogressEntrySlice(slo) {
  const start = slo.indexOf('A fifteenth gap of the same family exists on the run side')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'stuck-inprogress entry anchors missing or out of order in docs/slo.md; ' +
        'update stuckInprogressEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/**
 * Every workflow that invokes the stuck-inprogress mode (normally
 * zero). The substring is the mode's own dispatch token, so the
 * stuck-queued step (a different token) never satisfies it.
 */
function listStuckInprogressInvokees() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .filter((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes('stuck-inprogress-count'),
    )
    .sort()
}

describe('stuck-inprogress-count wiring doc drift', () => {
  // The detection-section record is pinned from ITS OWN part file, not
  // the joined runbook: prevention-specs.md may someday carry its own
  // copy of the same not-yet wording and the same by-hand command
  // (the workflow half's apply sheet, the stuck-queued spec 13
  // shape), so a whole-runbook pin would let the spec's copy satisfy
  // a stripped detection record - the same cross-half satisfaction
  // the slo.md slice exists to prevent.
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
  const entry = stuckInprogressEntrySlice(slo)
  const invokees = listStuckInprogressInvokees()
  const script = readFileSync(SCRIPT, 'utf8')

  it('the mode the docs cite stays defined in the script (the citation cannot rot)', () => {
    expect(script).toContain("case 'stuck-inprogress-count':")
    expect(script).toContain('stuck-inprogress-count')
  })

  it('the runbook detection section names the class, the mode, and the by-hand backstop', () => {
    expect(detection).toContain('A run whose jobs finished but whose run-level record never closed')
    expect(detection).toContain('stuck-inprogress-count')
  })

  it('while the workflow step is unlanded, both docs carry the not-yet wording anchored to the mode', () => {
    if (invokees.length > 0) return // flips when the step lands
    // The not-yet wording, anchored to THIS entry's own subject (the
    // mode name), not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toContain('stuck-inprogress-count')
    expect(entry).toMatch(/No\s+workflow step invokes\s+`stuck-inprogress-count`/)
    // The sentence wraps across the runbook's 72-column lines, so the
    // pin tolerates the line break the markdown reflow inserts.
    expect(detection).toMatch(/The mode is not yet invoked by any\s+workflow/)
    // the manual command must be runnable verbatim from any checkout,
    // from the detection section itself
    expect(detection).toMatch(
      /REPOSITORY=kubestellar\/console-kb node scripts\/startup-failure-patrol\.mjs stuck-inprogress-count/,
    )
  })

  it('when a workflow step lands, it invokes the tested mode with the alarm branch', () => {
    if (invokees.length === 0) return // pins only once the step exists
    for (const wf of invokees) {
      const text = readFileSync(join(WORKFLOWS_DIR, wf), 'utf8')
      expect(text, `${wf} invokes the stuck-inprogress mode`).toMatch(
        /stuck-inprogress-count/,
      )
      // the alarm branch: a detected count must file (issue or
      // comment) and record its action, not just log. Since #4360
      // (the #4355 workflow half) the branch no longer ends in
      // `exit 1` - a detected window concludes success and the
      // record step carries the verdict.
      expect(text).toMatch(/stuck_inprogress_action=(comment|issue)/)
    }
  })

  it('once a workflow step lands, the not-yet wording must be gone', () => {
    if (invokees.length === 0) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No\s+workflow step invokes\s+`stuck-inprogress-count`/)
    expect(detection).not.toMatch(/The mode is not yet invoked by any\s+workflow/)
    // And the landed state is claimed present-tense, anchored to the
    // mode name.
    expect(entry).toContain('stuck-inprogress-count')
  })
})
