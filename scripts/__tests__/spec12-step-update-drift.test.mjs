import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * spec12-step-update-drift.test.mjs
 *
 * Drift guard pinning the spec-12 "step-update" the runbook promises
 * to the two homes the workflow half needs: a YAML block inside
 * Prevention spec 12 carrying the exact replacement text for
 * `.github/workflows/alert-canary.yml`, and (once a workflows-capable
 * lane lands it) line-for-line agreement between that block and the
 * live workflow file.
 *
 * Issue #4299's script half (PR #4304) added the two magnitude legs
 * and the `scheduled-staleness-summary` mode, and its spec-12 update
 * says "the workflow half that binds them into the record step's env
 * is the step-update below, waiting for a workflows-capable lane" -
 * but the commit that added that sentence carried no such block: the
 * only ```yaml fence in spec 12 is the ORIGINAL landed record step,
 * which binds neither `PATROL_RUN_COUNT` nor `LATE_COUNT` and invokes
 * no `scheduled-staleness-summary` step. A workflows lane applying
 * the spec "as the runbook has it" finds nothing to apply, the exact
 * promised-spec-missing class the #3992 durable-home rule exists
 * for, one half later: the promise has no body behind it.
 *
 * What this suite pins (pure filesystem reads, no network):
 *
 *   1. spec 12's prose and the live workflow agree that the
 *      magnitude half is unwired (the block exists, the workflow
 *      binds neither leg, no step invokes the summary mode);
 *   2. the step-update block exists, carries both magnitude
 *      bindings, the absent-measurement `|| 'unknown'` defaults, and
 *      a second `if: always()` step invoking the summary mode;
 *   3. once a workflows-capable lane applies the block, the live
 *      workflow and the block agree line for line on the two
 *      bindings and the summary step's env - a runbook that records
 *      a step the workflow no longer carries (or never got) is the
 *      record-drift class spec 8's landing documented.
 *
 * The wiring state is derived, never pasted: `wired` reads the live
 * workflow file, so a workflows-lane PR flips every arm the day it
 * lands without touching this suite (the recorded-broken-state
 * convention's derived form).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const CANARY = join(WORKFLOWS_DIR, 'alert-canary.yml')
const SCRIPT = join(REPO_ROOT, 'scripts', 'workflow-failure-notify.mjs')

/** The magnitude legs' env bindings, byte-identical in both homes. */
export const PATROL_RUN_COUNT_BINDING =
  "PATROL_RUN_COUNT: ${{ steps.patrol-liveness.outputs.run_count || 'unknown' }}"
export const LATE_COUNT_BINDING =
  "LATE_COUNT: ${{ steps.scheduled-staleness.outputs.late_count || 'unknown' }}"

/** The summary mode's step, as the step-update block carries it. */
export const STALENESS_SUMMARY_STEP_RUN =
  'run: node scripts/workflow-failure-notify.mjs scheduled-staleness-summary'

/**
 * Extracts the nth ```yaml block from a spec section. The close is
 * searched from PAST the opening fence's own backticks
 * (`indexOf('```', open)` would find the opening fence itself), and
 * a block that never closes reads as empty so the caller's
 * toContain assertions fail on a named empty string rather than a
 * confusing partial slice.
 */
function yamlBlock(section, fenceIndex) {
  const fences = [...section.matchAll(/```yaml/g)].map((m) => m.index)
  if (fences.length <= fenceIndex) return ''
  const open = fences[fenceIndex]
  const close = section.indexOf('```', open + '```yaml'.length)
  if (close === -1) return ''
  return section.slice(open, close)
}

describe('spec 12 step-update drift (the #4299 workflow half)', () => {
  const runbook = readFileSync(SPEC, 'utf-8')
  const spec12Start = runbook.indexOf(
    "### Spec 12: `alert-canary.yml` canary outcome-record step",
  )
  const spec13Start = runbook.indexOf('### Spec 13:', spec12Start)
  const spec12 = spec12Start === -1 || spec13Start === -1
    ? ''
    : runbook.slice(spec12Start, spec13Start)
  const canary = readFileSync(CANARY, 'utf-8')

  // Derived wiring state: the magnitude half is wired when the live
  // record step binds both counts. A workflows-lane PR flips this
  // without touching this suite.
  const workflowBindsMagnitude =
    canary.includes(PATROL_RUN_COUNT_BINDING) && canary.includes(LATE_COUNT_BINDING)
  const workflowInvokesSummaryMode = canary.includes(
    'scheduled-staleness-summary',
  )

  it('the spec 12 section exists and is fenced (the slice cannot silently widen)', () => {
    expect(spec12Start, 'spec 12 heading missing from the runbook').toBeGreaterThan(-1)
    expect(spec13Start, 'spec 13 heading missing after spec 12').toBeGreaterThan(spec12Start)
    expect(spec12).toContain('```yaml')
  })

  it('the modes and legs the spec cites stay defined in the script (the citation cannot rot)', () => {
    const script = readFileSync(SCRIPT, 'utf-8')
    expect(script).toContain("case 'canary-summary'")
    expect(script).toContain("case 'scheduled-staleness-summary'")
    expect(script).toContain("case 'scheduled-staleness'")
  })

  it("the spec-12 prose's promise is kept: a step-update block follows the 'step-update below' sentence", () => {
    // The PR #4304 sentence promises "the step-update below" (applied
    // to the live workflow by a workflows-capable lane). This is
    // the anchor: the promise must have a body, in the same section,
    // and the body must be the SECOND yaml fence (the first is the
    // original landed record step, which the update amends).
    expect(spec12).toMatch(/the step-update below, applied to[\s\S]*?workflows-capable lane/)
    const stepUpdate = yamlBlock(spec12, 1)
    expect(
      stepUpdate,
      'spec 12 must carry a second yaml fence: the step-update itself',
    ).not.toBe('')
    // The block is the update, not a copy of the landed step: it
    // carries the two magnitude bindings the landed step lacks.
    expect(stepUpdate).toContain(PATROL_RUN_COUNT_BINDING)
    expect(stepUpdate).toContain(LATE_COUNT_BINDING)
    expect(stepUpdate).toContain(STALENESS_SUMMARY_STEP_RUN)
  })

  it('the step-update block binds the absent-measurement default on both legs, never a fake zero', () => {
    const stepUpdate = yamlBlock(spec12, 1)
    expect(stepUpdate, 'the step-update block is missing').not.toBe('')
    // Both bindings' || 'unknown' fallback: an unbound leg must read
    // unknown, never a number, the polarity every record leg carries.
    expect(stepUpdate).toContain("|| 'unknown' }}")
    // And the block amends the record step it names - the CANARY_STATUS
    // derivation and the three-term action chain stay in it, so an
    // applier replaces the step rather than adding a second one.
    expect(stepUpdate).toContain('CANARY_STATUS:')
    expect(stepUpdate).toContain('CANARY_ACTION:')
    expect(stepUpdate).toContain('run: node scripts/workflow-failure-notify.mjs canary-summary')
  })

  it('the step-update block carries the summary-mode step with its own if: always()', () => {
    const stepUpdate = yamlBlock(spec12, 1)
    expect(stepUpdate, 'the step-update block is missing').not.toBe('')
    // The second step: the staleness window's own record, runnable on
    // every exit path of the canary job (the emit-before-exit contract
    // the mode carries: "late" exits 0, "query_error" exits 1).
    expect(stepUpdate).toContain('if: always()')
    expect(stepUpdate).toContain('STALENESS_STATUS:')
    expect(stepUpdate).toContain('LATE_COUNT:')
    expect(stepUpdate).toContain(STALENESS_SUMMARY_STEP_RUN)
  })

  it("while the workflow half is unwired, the live workflow binds neither magnitude leg (the spec's promise is the only home)", () => {
    if (workflowBindsMagnitude) return // the flip arm below owns the wired state
    expect(canary).not.toContain('PATROL_RUN_COUNT')
    expect(canary).not.toContain('LATE_COUNT: ${{ steps.scheduled-staleness.outputs.late_count')
  })

  it('while the workflow half is unwired, no workflow step invokes the summary mode', () => {
    if (workflowInvokesSummaryMode) return
    const names = readdirSync(WORKFLOWS_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    for (const name of names) {
      expect(
        readFileSync(join(WORKFLOWS_DIR, name), 'utf-8'),
        `${name} invokes scheduled-staleness-summary while spec 12 says the step is unwired`,
      ).not.toContain('scheduled-staleness-summary')
    }
  })

  it('once the magnitude bindings land, the live workflow carries both byte-identically', () => {
    if (!workflowBindsMagnitude) return // the pending arm above owns the unwired state
    expect(canary).toContain(PATROL_RUN_COUNT_BINDING)
    expect(canary).toContain(LATE_COUNT_BINDING)
    // And the summary step landed with them (the spec's two halves of
    // one step-update; one landing without the other is the
    // half-applied shape the spec6 suite fails loudly on).
    expect(canary).toContain(STALENESS_SUMMARY_STEP_RUN)
  })

  it('once the summary mode is invoked, the invoking step derives STALENESS_STATUS the way the block prescribes', () => {
    if (!workflowInvokesSummaryMode) return
    // The mode's vocabulary is pass|late|query_error and its
    // cross-check pins each verdict to its count shape (pass pairs
    // with '0', late with a positive integer, query_error with the
    // literal unknown). The derivation must key on the PUBLISHED
    // COUNT, never on the step outcome alone: the detected arm exits
    // 1 with late_count=<N> set, so an outcome-keyed mapping reads
    // that run as query_error and the mode refuses the record of the
    // run that detected the class (the #4263 refusal shape, one
    // window over). The block's expression: late_count '0' is pass,
    // any other set value is late, unset is query_error.
    const canaryNow = readFileSync(CANARY, 'utf-8')
    expect(canaryNow).toMatch(
      /STALENESS_STATUS: \$\{\{ steps\.scheduled-staleness\.outputs\.late_count == '0' && 'pass' \|\| \(steps\.scheduled-staleness\.outputs\.late_count && 'late' \|\| 'query_error'\) \}\}/,
    )
  })
})
