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
      // the alarm branch: a stuck count must file (issue or comment)
      // and record its action, not just log. Since #4360 (the #4355
      // workflow half) the branch no longer ends in `exit 1` - a
      // detected window concludes success and the record step
      // carries the verdict - so the pin holds the filing writes
      // that make a detection visible.
      expect(text).toMatch(/stuck_action=(comment|issue)/)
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

  // The summary step's stuck-leg bindings (issue #4188, the console
  // #25697/#25736 pin convention): the patrol workflow's "Write patrol
  // outcome record" step must read STUCK_STATUS/STUCK_RUN_COUNT from
  // the stuck step's outputs once the stuck step moves before it and
  // publishes them. Both halves have landed: the script half carried
  // the record's stuck legs, and the workflows lane landed the step
  // move (the stuck step now sits before the record step), the
  // id: stuck outputs capture and the two env lines, flipping this
  // constant to true in the same change - exactly as the console
  // sibling's pin did. The pin now fails in both directions: dropping
  // either env line, or flipping the constant back on a head that
  // still carries them.
  it('records whether the summary step binds the stuck legs, matching the workflow state', () => {
    const SUMMARY_STEP_BINDS_STUCK_LEGS = true
    const wf = readFileSync(join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'), 'utf8')
    // walk the workflow's steps the way the engine does: split on the
    // step bullet at 6-space indent
    const steps = wf.split(/^ {6}- /m).slice(1)
    const summaryStep = steps.find((s) => /Write patrol outcome record/.test(s.split('\n')[0]))
    expect(summaryStep, 'the patrol workflow has a summary step').toBeDefined()
    const envHeader = /\n {8}env:\n/.exec(summaryStep)
    // Both legs tracked independently: a single surviving line must
    // NOT satisfy the pin. The precise silent-degradation case this
    // pin exists to catch is a workflow edit dropping exactly one
    // binding - a dropped STUCK_STATUS line leaves the record falling
    // back to stuck_status=unknown while stuck_run_count still
    // carries the measurement, a mixed verdict the record's polarity
    // rules cannot express - so a first-match break (the pin's earlier
    // shape) let the one-line drop pass that the both-directions
    // comment below already claimed the pin caught.
    let bindsStatus = false
    let bindsCount = false
    if (envHeader !== null) {
      const envLines = summaryStep.slice(envHeader.index + envHeader[0].length).split('\n')
      for (const line of envLines) {
        if (line.trim() === '') continue
        const indent = line.length - line.trimStart().length
        if (indent <= 8) break
        if (/^ {10}STUCK_STATUS:/.test(line)) bindsStatus = true
        if (/^ {10}STUCK_RUN_COUNT:/.test(line)) bindsCount = true
      }
    }
    const binds = bindsStatus && bindsCount
    expect(binds).toBe(
      SUMMARY_STEP_BINDS_STUCK_LEGS,
      binds
        ? 'the summary step binds the stuck legs as the constant expects: if this fails, SUMMARY_STEP_BINDS_STUCK_LEGS was flipped to true on a head that still carries the env lines - restore the constant to the recorded state or land the env lines with it'
        : 'the summary step does not yet bind both STUCK_STATUS and STUCK_RUN_COUNT (the stuck-legs record PR left the workflow half to a workflows-capable lane): when that lane lands the two env lines, it must flip SUMMARY_STEP_BINDS_STUCK_LEGS to true in the same change - and a head that carries only ONE of the two lines is the silent-degradation drop this pin fails on',
    )
  })

  // The summary step's STUCK_ACTION binding and the stuck step's
  // action writes (issue #4197, the console #25766 pin convention):
  // the record's `action` leg names only the burst arm's filings, so
  // the stuck arm's filing needs its own leg AND its own wiring - the
  // stuck step must write `stuck_action` to $GITHUB_OUTPUT on every
  // non-error exit path (none on the measured-clean branch,
  // comment/issue on the alarm branch's two filings, each before the
  // exit it follows), and the summary step must bind STUCK_ACTION
  // from it. Both halves have landed: the script half carried the
  // record leg, the vocabulary and the validation, and the
  // workflows-capable lane landed the stuck step's three writes and
  // the env line, flipping this constant to true in the same change
  // (the #25697 recorded-broken-state convention the stuck-legs pin
  // above follows). The pin now fails in both directions: dropping
  // the env line, or flipping the constant back on a head that still
  // carries it.
  it('records whether the summary step binds STUCK_ACTION, matching the workflow state', () => {
    const SUMMARY_STEP_BINDS_STUCK_ACTION = true
    const wf = readFileSync(join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'), 'utf8')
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
        if (/^ {10}STUCK_ACTION:/.test(line)) { binds = true; break }
      }
    }
    expect(binds).toBe(
      SUMMARY_STEP_BINDS_STUCK_ACTION,
      binds
        ? 'the patrol workflow binds STUCK_ACTION but SUMMARY_STEP_BINDS_STUCK_ACTION is false; flip the constant in the same change (issue #4197)'
        : 'the summary step does not yet bind STUCK_ACTION (the stuck-action record PR left the workflow half to a workflows-capable lane): when that lane lands the stuck step\'s stuck_action writes and the env line, it must flip SUMMARY_STEP_BINDS_STUCK_ACTION to true in the same change (issue #4197)',
    )
  })

  // The binding above is only half the wiring: the stuck step must
  // actually WRITE the output the summary step will bind, on each of
  // its non-error exit paths - none on the measured-clean branch,
  // comment/issue on the alarm branch's two filings, each BEFORE the
  // exit it follows so the output survives into steps.stuck.outputs
  // (the exact way count=/status= are written). Landed with the env
  // line in the same workflows-capable change: this pin holds the
  // three writes in place and fails if any one is dropped again.
  it('the stuck step writes stuck_action on every non-error exit path once the workflow half lands (issue #4197)', () => {
    const SUMMARY_STEP_BINDS_STUCK_ACTION = true
    const wf = readFileSync(join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'), 'utf8')
    const steps = wf.split(/^ {6}- /m).slice(1)
    const stuckStep = steps.find((s) => /Check for stuck queued runs/.test(s.split('\n')[0]))
    expect(stuckStep, 'the patrol workflow has a stuck step').toBeDefined()
    const writes = [...stuckStep.matchAll(/^ {10,}echo "stuck_action=([a-z_]+)" >> "\$GITHUB_OUTPUT"$/gm)].map((m) => m[1])
    // none (measured clean window), comment and issue (the alarm
    // branch's two filings) - the three vocabulary words the wired
    // arms produce; cancel_clean joins only if a self-heal sweep
    // ever lands here (reserved vocabulary, the console #25765
    // shape).
    const wired = writes.includes('none') && writes.includes('comment') && writes.includes('issue')
    expect(wired).toBe(
      SUMMARY_STEP_BINDS_STUCK_ACTION,
      wired
        ? 'the stuck step writes stuck_action but SUMMARY_STEP_BINDS_STUCK_ACTION is false; flip the constant in the same change (issue #4197)'
        : 'the stuck step does not yet write stuck_action on its exit paths (the stuck-action record PR left the workflow half to a workflows-capable lane): when that lane lands the three writes and the env line, it must flip SUMMARY_STEP_BINDS_STUCK_ACTION to true in the same change (issue #4197)',
    )
  })
})
