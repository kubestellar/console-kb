/**
 * stuck-queued-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the stuck-queued-count mode's coverage claim
 * to the actual workflow wiring state, in both directions.
 *
 * The `stuck-queued-count` mode of
 * `scripts/startup-failure-patrol.mjs` (the run-that-never-starts
 * class, the port of kubestellar-mcp's #1552; console's #25722 and
 * docs' #7905 are the Node siblings) counts the repository's runs
 * still `queued` older than `STUCK_THRESHOLD_HOURS` so the class has
 * a detector the conclusion-reading arms can never provide. The
 * mode's contract is behavior-tested in
 * `scripts/__tests__/startup-failure-patrol.test.mjs` (spawn) and
 * `scripts/__tests__/startup-failure-patrol-main.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke it lives under
 * `.github/workflows/startup-failure-patrol.yml` (Prevention spec 13
 * of the incident-response runbook, the console PR #25734 precedent)
 * and needs a workflows-capable lane, so the step is pending and
 * this suite pins that the docs say so.
 *
 * This is the console-kb instance of the tap's
 * `test_canary_summary_wiring_doc_drift.py` / docs'
 * `startup-failure-patrol.test.mjs` wiring-pins family (homebrew-tap
 * issue #901's family, docs #7904's block): without pins the
 * not-yet-wired wording could silently rot in either direction (a
 * landed step still described as unwired, or present-tense coverage
 * while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of any workflow invokes the mode, the
 *   runbook's detection-section record and the docs/slo.md entry
 *   must carry the not-yet wording anchored to this mode's own
 *   subject, and the by-hand backstop command must stay runnable
 *   verbatim from any checkout;
 * - once a step invokes `stuck-queued-count`, the not-yet wording
 *   must be dropped in the same PR that lands it, and the invoking
 *   workflow must carry the alarm branch (an `exit 1`), the same
 *   both-direction pin the liveness wiring pins use.
 *
 * The pending pins are anchored to this half's own slice of
 * docs/slo.md (between its section anchor and the next paragraph
 * that follows it) on BOTH sides of the flip, the #4096 collision
 * class: docs/slo.md carries several near-identical "not yet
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
 * Whether the patrol's record step binds the stuck legs from the
 * stuck step's outputs (issue #4188, the console #25736 class), in
 * the #25697 recorded-state-pin convention: `false` while the
 * workflow remainder (the step move plus the `id: stuck` outputs
 * capture plus the two record-step env bindings, specced on
 * Prevention spec 13's update) is unlanded, recording that state;
 * the same PR that lands the workflow half flips this to `true` and
 * the pins below then fail if either half drifts alone. The record
 * legs themselves are additive and landed: an unbound stuck leg
 * reads the literal `unknown`, never `clean`/`0`, so the unlanded
 * binding state is fail-safe, not a false all-clear.
 */
const SUMMARY_STEP_BINDS_STUCK_LEGS = false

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
function stuckQueuedEntrySlice(slo) {
  const start = slo.indexOf('A sixth blind spot of a different shape exists')
  const end = slo.indexOf('Separately, the section 2 "known exception" above')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'stuck-queued entry anchors missing or out of order in docs/slo.md; ' +
        'update stuckQueuedEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** Every workflow that invokes the stuck-queued mode (normally zero). */
function listStuckInvokees() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .filter((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes('stuck-queued-count'),
    )
    .sort()
}

describe('stuck-queued-count wiring doc drift', () => {
  // The detection-section record is pinned from ITS OWN part file, not
  // the joined runbook: prevention-specs.md's spec 13 carries its own
  // copy of the same not-yet wording and the same by-hand command
  // (it is the workflow half's apply sheet), so a whole-runbook pin
  // let the spec's copy satisfy a stripped detection record - the
  // same cross-half satisfaction the slo.md slice exists to prevent.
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
  const entry = stuckQueuedEntrySlice(slo)
  const invokees = listStuckInvokees()
  const script = readFileSync(SCRIPT, 'utf8')

  it('the mode the docs cite stays defined in the script (the citation cannot rot)', () => {
    expect(script).toContain("case 'stuck-queued-count':")
    expect(script).toContain('stuck-queued-count')
  })

  it('the runbook detection section names the class, the mode, and the by-hand backstop', () => {
    expect(runbook).toContain('A run that never starts (stuck `queued`)')
    expect(runbook).toContain('stuck-queued-count')
  })

  it('the runbook carries Prevention spec 13 with the step YAML while unwired', () => {
    if (invokees.length > 0) return // flips when the step lands
    // The spec is the workflows lane's mechanical apply sheet: the
    // heading, the step name, the stable dedup title, and the alarm
    // branch must stay in the runbook until the workflow half lands.
    expect(runbook).toContain(
      '### Spec 13: `startup-failure-patrol.yml` stuck-queued step (the run-that-never-starts class)',
    )
    expect(runbook).toContain('- name: Check for stuck queued runs')
    expect(runbook).toContain(
      'Workflow failure: run stuck in queued and never started',
    )
    expect(runbook).toContain('node scripts/startup-failure-patrol.mjs stuck-queued-count')
    expect(runbook).toContain('```yaml')
  })

  it('while the canary step is unlanded, both docs carry the not-yet wording anchored to the mode', () => {
    if (invokees.length > 0) return // flips when the step lands
    // The not-yet wording, anchored to THIS entry's own subject (the
    // mode name), not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toContain('stuck-queued-count')
    expect(entry).toMatch(/no workflow step invokes\s+`stuck-queued-count`/)
    expect(detection).toContain('The mode is not yet invoked by any workflow')
    // the manual command must be runnable verbatim from any checkout,
    // from the detection section itself
    expect(detection).toMatch(
      /REPOSITORY=kubestellar\/console-kb node scripts\/startup-failure-patrol\.mjs stuck-queued-count/,
    )
  })

  it('when a canary step lands, it invokes the tested mode with the alarm branch', () => {
    if (invokees.length === 0) return // pins only once the step exists
    for (const wf of invokees) {
      const text = readFileSync(join(WORKFLOWS_DIR, wf), 'utf8')
      expect(text, `${wf} invokes the stuck-queued mode`).toMatch(
        /stuck-queued-count/,
      )
      // the alarm branch: a stuck count must red the calling job, not
      // just log
      expect(text).toMatch(/exit 1/)
    }
  })

  it('once a workflow step lands, the not-yet wording must be gone', () => {
    if (invokees.length === 0) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/no workflow step invokes\s+`stuck-queued-count`/)
    expect(detection).not.toContain('The mode is not yet invoked by any workflow')
    // And the landed state is claimed present-tense, anchored to the
    // mode name.
    expect(entry).toContain('stuck-queued-count')
  })

  // ── the record's stuck legs (issue #4188, the console #25736
  // class): the script half is landed (the record carries
  // stuck_status/stuck_run_count with the literal-unknown default),
  // and these pins hold the docs to whichever state the workflow
  // bindings are in, per SUMMARY_STEP_BINDS_STUCK_LEGS above.
  const patrolWorkflow = readFileSync(
    join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
    'utf8',
  )

  it('the docs claim the record carries the stuck legs, both halves named', () => {
    // The how-to-read text must name both legs and the two polarity
    // rules a responder greps the record for: the absent-measurement
    // default (unknown, never clean) and the query_error exit.
    expect(detection).toContain('The outcome record carries both legs')
    expect(detection).toContain('`stuck_status`')
    expect(detection).toContain('`stuck_run_count`')
    expect(detection).toMatch(/literal `unknown` - never `clean`\/`0`/)
    expect(entry).toContain('`stuck_status`')
    expect(entry).toContain('`stuck_run_count`')
  })

  it('the mode the docs cite still reads STUCK_STATUS/STUCK_RUN_COUNT (the citation cannot rot)', () => {
    // The record legs are only as good as the mode reading them; the
    // CLI must keep reading the two env vars for the docs' claim to
    // stay true (a dropped reader silently reverts every run to the
    // unknown default).
    expect(script).toContain('STUCK_STATUS')
    expect(script).toContain('STUCK_RUN_COUNT')
  })

  it('while the record step binds no stuck legs, the docs must say the bindings are the workflow remainder', () => {
    // The recorded-broken state, pinned in the #25697 convention:
    // the workflow half (the step move plus outputs plus bindings)
    // is pending, and the docs must not claim a wired record feed
    // while no binding exists - the same both-direction rule the
    // step pins above carry.
    const binds =
      /STUCK_STATUS: \$\{\{ steps\.stuck\.outputs\.status \|\| 'unknown' \}\}/.test(
        patrolWorkflow,
      ) &&
      /STUCK_RUN_COUNT: \$\{\{ steps\.stuck\.outputs\.count \|\| 'unknown' \}\}/.test(
        patrolWorkflow,
      )
    expect(
      binds,
      'the patrol workflow binds the stuck legs but SUMMARY_STEP_BINDS_STUCK_LEGS is false; flip the constant in the same change (issue #4188)',
    ).toBe(SUMMARY_STEP_BINDS_STUCK_LEGS)
    if (SUMMARY_STEP_BINDS_STUCK_LEGS) return
    expect(detection).toMatch(/Until the workflow half lands/)
    expect(entry).toMatch(/The record-step bindings that feed the two legs[\s\S]*?are the workflow remainder/)
  })

  it('the workflow half spec is complete in the runbook (the applier can apply it mechanically)', () => {
    // Spec 13's update must carry the three pieces of the remainder
    // so a workflows-capable lane applies it without re-deriving:
    // the step move, the outputs capture (both of the mode's lines,
    // published before any alarm branch), and the record-step
    // bindings.
    expect(runbook).toContain('Spec 13 update (the #4188 workflow remainder')
    expect(runbook).toContain('id: stuck')
    expect(runbook).toMatch(/echo "count=\$COUNT"/)
    expect(runbook).toMatch(/echo "status=\$STUCK_ST"/)
    expect(runbook).toContain(
      "STUCK_STATUS: ${{ steps.stuck.outputs.status || 'unknown' }}",
    )
    expect(runbook).toContain(
      "STUCK_RUN_COUNT: ${{ steps.stuck.outputs.count || 'unknown' }}",
    )
  })
})
