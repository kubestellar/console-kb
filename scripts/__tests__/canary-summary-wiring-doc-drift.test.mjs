/**
 * canary-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the canary-summary record's coverage claim to
 * `.github/workflows/alert-canary.yml`'s actual wiring state.
 *
 * The `canary-summary` mode of `scripts/workflow-failure-notify.mjs`
 * emits the bounded `alert-canary-summary` record (status,
 * run_count, window_hours, action) so a green canary run leaves a
 * grep-able outcome behind and a dead query cannot read as a healthy
 * window. The mode's contract is behavior-tested in
 * `scripts/__tests__/workflow-failure-notify-canary-summary-main.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke it lives under `.github/workflows/alert-canary.yml`
 * (an `if: always()` step, the same final-record shape
 * `startup-failure-patrol.yml`'s summary step takes) and needs a
 * workflows-capable lane, so the step is pending and `docs/slo.md`'s
 * fourth-blind-spot entry documents it as such.
 *
 * This is the kb instance of the tap's
 * `scripts/test_canary_summary_wiring_doc_drift.py` (homebrew-tap
 * issue #901's family): the pending wording was held by nothing, so
 * the slo.md entry could silently rot in either direction (a landed
 * step still described as unwired, or present-tense coverage while
 * no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of `alert-canary.yml` invokes the mode,
 *   the slo.md entry must carry the not-yet wording anchored to its
 *   own subject;
 * - once a step invokes `canary-summary`, the not-yet wording must
 *   be dropped in the same PR that lands it.
 *
 * The pending pin is anchored to the entry's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "not yet invoked/wired" clauses whose own
 * steps stay genuinely unwired, and an un-anchored wired-branch
 * assertNotRegex scanning the whole document fails the suite on a
 * doc that is right when a sibling entry's clause trips it. The pin
 * pairs the clause with this entry's own subject - the
 * `alert-canary-summary` record name - so a sibling entry's clause
 * cannot satisfy or trip either branch.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is
 * why the pending wording exists at all).
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SCRIPT = join(REPO_ROOT, 'scripts', 'workflow-failure-notify.mjs')

/**
 * The fourth-blind-spot entry's own slice of docs/slo.md: from the
 * entry's opening anchor to the fifth blind spot that follows it.
 * The slo.md flip assertions read only this slice so that another
 * entry's paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip them - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the alert-canary-doc-drift suite's slice uses: a
 * moved heading must fail the suite, not silently widen the slice.
 */
function canaryEntrySlice(slo) {
  const start = slo.indexOf("A fourth alert blind spot exists for the alert's own liveness:")
  const end = slo.indexOf('A fifth blind spot of the same shape exists')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'canary entry anchors missing or out of order in docs/slo.md; ' +
        'update canaryEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file's executed body invokes the mode. */
function workflowsInvokeCanarySummary() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf-8').includes('canary-summary'),
    )
}

describe('canary-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = canaryEntrySlice(slo)
  const wired = workflowsInvokeCanarySummary()
  const script = readFileSync(SCRIPT, 'utf-8')

  it('the mode the docs cite stays defined in the script (the citation cannot rot)', () => {
    expect(script).toContain("case 'canary-summary'")
    expect(script).toContain('alert-canary-summary')
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('canary-summary')
    expect(entry).toContain('alert-canary-summary')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // record name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/alert-canary-summary[\s\S]*?no workflow step invokes `canary-summary`/i)
    expect(entry).toMatch(/The workflow half[\s\S]*?is pending/i)
  })

  it('once a workflow step invokes canary-summary, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/no workflow step invokes `canary-summary`/i)
    expect(entry).not.toMatch(/The workflow half[\s\S]*?is pending/i)
    // And the landed state is claimed present-tense, anchored to the
    // record name.
    expect(entry).toContain('alert-canary-summary')
  })

  it('once the workflow half lands, alert-canary.yml binds PATROL_LIVENESS from the patrol-liveness step', () => {
    if (!wired) return // the unwired arm above owns the pending state
    const canary = readFileSync(join(WORKFLOWS_DIR, 'alert-canary.yml'), 'utf-8')
    // The leg's binding: the patrol-liveness step's outcome, with the
    // absent-measurement default (the tap #978 workflow-half shape).
    // A landed summary step that omits the binding makes every record
    // read patrol_liveness: unknown - visible, but a dead hand-off
    // the docs' wired wording would hide.
    expect(canary).toContain('PATROL_LIVENESS:')
    expect(canary).toContain("steps.patrol-liveness.outcome || 'unknown'")
  })

  it('the landed summary step derives CANARY_STATUS from the alert-liveness outcome plus count, the PATROL_STATUS shape', () => {
    if (!wired) return // the wiring itself is what flips this arm on
    const canary = readFileSync(join(WORKFLOWS_DIR, 'alert-canary.yml'), 'utf-8')
    // The status derivation the runbook spec 12 records: outcome
    // success is a pass, outcome failure with a published run_count
    // of 0 is the stale window the alarm branch just filed (info
    // level, exit 0 in the mode - the canary DETECTING its class),
    // and outcome failure with no published count is a dead query.
    // Keying on the outcome alone (the spec's earlier draft shape)
    // maps the detected-stale window onto query_error, which the
    // mode's own contract keeps distinct - this pin holds the
    // derivation to the PATROL_STATUS shape the landed wiring takes.
    expect(canary).toContain(
      "steps.alert-liveness.outcome == 'success' && 'pass' || (steps.alert-liveness.outputs.run_count == '0' && 'stale' || 'query_error')",
    )
    // RUN_COUNT is the alert window's leg alone: it reads the
    // alert-liveness step's published count, never the patrol
    // step's - a patrol-window count is not the alert window's
    // measurement, and falling through to it would dress an
    // unmeasured alert window as measured.
    expect(canary).toContain(
      "RUN_COUNT: \${{ steps.alert-liveness.outputs.run_count || 'unknown' }}",
    )
    // Both liveness steps publish their counts before their -gt 0
    // guards, so the record step's env reaches the measured number
    // without a re-query.
    expect(canary).toContain(
      'echo "run_count=$COUNT" >> "$GITHUB_OUTPUT"',
    )
  })

  it('the grep-for-it diagnostic stays true while unwired: no workflow line names the record', () => {
    if (wired) return
    const names = readdirSync(WORKFLOWS_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .map((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf-8'))
    for (const body of names) {
      expect(body).not.toContain('alert-canary-summary')
    }
  })

  it('the record carries the patrol_liveness leg the docs describe, with the unknown-never-success default', () => {
    // The second-detector-window pin (the tap #978 shape): the slo.md
    // entry and runbook spec 12 describe a record whose patrol_liveness
    // leg defaults to the literal "unknown" and validates its
    // vocabulary, so the record shape the docs claim must exist in
    // both the lib builder and the CLI's emission - a doc claim with
    // no record behind it is the citation-rot class this suite
    // exists for.
    const lib = readFileSync(
      join(REPO_ROOT, 'scripts', 'lib', 'alert-canary.mjs'),
      'utf-8',
    )
    expect(script).toContain('patrolLiveness')
    expect(script).toContain('PATROL_LIVENESS')
    expect(script).toContain('patrol_liveness: record.patrol_liveness')
    expect(lib).toContain("patrolLiveness = 'unknown'")
    // The docs keep claiming the leg and its polarity, anchored to
    // this entry's own slice (the #4096 collision class).
    expect(entry).toContain('patrol_liveness')
    expect(entry).toMatch(/literal `unknown`[^.]*never `success`/)
  })

  it('while the workflow half is unwired, no workflow line binds PATROL_LIVENESS (the leg reads unknown on every run)', () => {
    if (wired) return // the flip arm: once wired, the binding must exist
    const names = readdirSync(WORKFLOWS_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .map((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf-8'))
    for (const body of names) {
      expect(body).not.toContain('PATROL_LIVENESS')
    }
  })
})

describe('canary-summary run-wide action leg wiring (the tracker fold on #4249)', () => {
  // The action leg's pass-path write: while no pass arm in
  // alert-canary.yml writes canary_action (or CANARY_ACTION), every
  // green canary run records the honest unknown on a measured pass
  // window - the slo.md entry must say so, and the day the workflow
  // half lands its writes this suite flips with it (the same
  // both-directions shape the SUMMARY_STEP_INVOKE constant's suite
  // holds for the lint-summary half).
  const canary = readFileSync(join(WORKFLOWS_DIR, 'alert-canary.yml'), 'utf-8')
  const passArmWritesAction = /canary_action=none/.test(canary)
  const slo = readFileSync(SLO, 'utf-8')
  const actionSlice = (() => {
    const start = slo.indexOf('The run-wide\n`action` leg is guarded the same way')
    const end = slo.indexOf('The workflow half', start)
    if (start === -1 || end === -1 || end <= start) {
      throw new Error(
        'canary action-leg anchors missing or out of order in docs/slo.md; ' +
          'update this slice when the entry moves',
      )
    }
    return slo.slice(start, end)
  })()

  it('records the pass-path write state it pins (the tree and the pin agree)', () => {
    expect(passArmWritesAction).toBe(true)
  })

  it('while no pass arm writes the leg, the slo.md entry carries the not-yet wording anchored to the workflow file', () => {
    if (passArmWritesAction) return // the flip arm below owns the wired state
    expect(actionSlice).toContain('no pass arm in `alert-canary.yml` writes')
    expect(actionSlice).toContain('action:"unknown"')
    // The vocabulary and coherence guards the docs describe must
    // exist in the lib and the CLI (the citation cannot rot).
    const lib = readFileSync(
      join(REPO_ROOT, 'scripts', 'lib', 'alert-canary.mjs'),
      'utf-8',
    )
    const script = readFileSync(SCRIPT, 'utf-8')
    expect(lib).toContain('CANARY_ACTION_VOCABULARY')
    expect(lib).toContain('canaryActionCoheres')
    expect(script).toContain('isCanaryActionValue(canaryAction)')
    // The coherence call conditions on BOTH independent alarm
    // writers (the patrol window's and the scheduled-set window's
    // outcomes), the shape widened after the #4256 landing: a
    // patrol-only condition would refuse the first real staleness
    // detection's own record.
    expect(script).toContain('scheduledStaleness,')
    expect(script).toMatch(
      /canaryActionCoheres\(\{\s*status,\s*action: canaryAction,\s*patrolLiveness,\s*scheduledStaleness,\s*\}\)/,
    )
  })

  it('once a pass arm writes the leg, the not-yet wording must be gone and the write must exist', () => {
    if (!passArmWritesAction) return // the pending arm above owns the unwired state
    expect(actionSlice).not.toContain('no pass arm in `alert-canary.yml` writes')
    expect(canary).toMatch(/canary_action=none/)
  })

  it('the alarm branches keep their canary_action writes on their filing arms (the coherence guard\'s producers)', () => {
    // The coherence check keys on the alarm branches' writes: each
    // filing arm carries its write, so a run that reached an alarm
    // branch records its action. Landed with the #4269 three-writer
    // wiring: all six filing writes (two alarm arms in each of the
    // alert-liveness, patrol-liveness and scheduled-staleness steps)
    // now write `canary_action` to $GITHUB_OUTPUT AHEAD of the gh
    // calls they precede - the write-ahead-of-the-call move the tap's
    // #1028 wiring made first, so a gh failure under set -e can no
    // longer lose the write while the filing may have landed
    // server-side. After this landing no CANARY_ACTION write to
    // $GITHUB_ENV remains anywhere in the file; a fourth writer step
    // cannot silently regress to the env shape.
    expect(canary).toMatch(/echo "canary_action=comment" >> "\$GITHUB_OUTPUT"\n\s+gh issue comment/)
    expect(canary).toMatch(/echo "canary_action=issue" >> "\$GITHUB_OUTPUT"\n\s+gh label create/)
    expect(canary).not.toMatch(/CANARY_ACTION=.*GITHUB_ENV/)
  })

  it('the summary step binds CANARY_ACTION through all four writer steps, last-run precedence first', () => {
    // The #4269 writer binding chain, ordered per #4287: the
    // summary step reads each liveness/staleness step's canary_action
    // output with the LAST-RUN step first - staleness window, then
    // patrol, then the #4268 alert-health step, then alert - with
    // the literal unknown last. The order is load-bearing: step
    // gating means only the last step that ran can have filed, and
    // every earlier step's pass arm wrote canary_action=none, so an
    // alert-first || chain returns the alert window's none and hides
    // any later step's filing - the invisible-filing shape again (a
    // chain of ANY length reads the first real detection's filing as
    // action:"none" whenever its earlier terms are always-written
    // pass arms; the fix is the order, not the term count). The
    // #4268 alert-health step's writer sits between patrol-liveness
    // and alert-liveness - its REVERSE RUN ORDER position, second of
    // the four writers - never at the front; a future writer that
    // runs LAST among writers must be PREPENDED to this chain in the
    // same PR - a pin that only asserted the four step-ids appear in
    // any order would hold a future append, and an append re-opens
    // this defect.
    expect(canary).toContain(
      'CANARY_ACTION: ${{ steps.scheduled-staleness.outputs.canary_action || steps.patrol-liveness.outputs.canary_action || steps.alert-health.outputs.canary_action || steps.alert-liveness.outputs.canary_action || \'unknown\' }}',
    )
  })
})
