/**
 * alert-health-magnitude-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the fourth window's magnitude legs (the
 * alert-health step's failure_count/total pair) to
 * `.github/workflows/alert-canary.yml`'s actual binding state (the
 * folded finding on checklist #4421, the #4299 magnitude class one
 * window later).
 *
 * The legs' script half is on `master`: `canary-summary` reads
 * optional `ALERT_FAILURE_COUNT` / `ALERT_TOTAL_RUNS` env with the
 * absent-measurement defaults and the polarity-only cross-checks
 * against `ALERT_HEALTH`,
 * `buildCanarySummaryRecord` emits the `alert_failure_count` /
 * `alert_total_runs` keys, and `CANARY_SUMMARY_ROWS` renders both
 * rows beside `alert_health`. But the `Write canary outcome record`
 * step's env map binds `ALERT_HEALTH` (the window's outcome) and the
 * four-writer `CANARY_ACTION` chain - the chain whose third term
 * reads `steps.alert-health.outputs.canary_action`, so the step
 * already knows the health step's id - without binding the pair the
 * step publishes ahead of its `-eq 0` guard. Two live consequences,
 * both the #4299 shape (which filed the same dead hand-off for the
 * second and third windows' counts before its own landing):
 *
 *   1. every canary run reads `alert_failure_count: "unknown"` and
 *      `alert_total_runs: "unknown"` on the one grep-able line
 *      forever (the pair that says how many of the alert's runs are
 *      failing, of how many, is dead data on the wired fleet), and
 *   2. the alarm body the health step files carries the pair while
 *      the record does not - the tracker gets the triage's first
 *      number, the record the verdict alone.
 *
 * This is the alert-health instance of the magnitude wiring drift
 * shape (`alert-health-leg-wiring-doc-drift.test.mjs` pinned the
 * outcome leg the same way before its binding landed, and the
 * spec-12 `PATROL_RUN_COUNT` / `LATE_COUNT` bindings landed through
 * the same two-half split): the legs' script half landed after the
 * wiring suites pinned the record step's env map, so no suite holds
 * the bindings.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no workflow binds the pair, the spec text must carry the
 *   exact bindings and the not-yet wording, and the record's
 *   unmeasured reading must reproduce (the red-first arm: the wired
 *   healthy run env with the legs unbound emits the literal
 *   "unknown" for both - the honest absent reading, which is why the
 *   suite documents it rather than failing it);
 * - once the bindings land, the not-yet wording must be dropped in
 *   the same PR that lands them, and the live workflow must carry
 *   both bindings byte-identically (the ALERT_HEALTH_BINDING shape
 *   the outcome leg's suite holds); the slo.md record entry must
 *   drop its waiting-for-a-lane sentence in the same change (issue
 *   #4477, the landing PR #4473's missed doc-truth half - the
 *   sibling outcome leg's landing b966e15f carried its own flip).
 *
 * Pure filesystem reads plus in-process `main()` calls: no network,
 * no GitHub API calls, no workflow changes (the suite's filing lane
 * could not push workflow files, which is why the not-yet wording
 * existed until a workflows-capable lane applied the step-update and
 * flipped this suite's constant - PR #4473, issue #4472).
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const CANARY = join(REPO_ROOT, '.github', 'workflows', 'alert-canary.yml')
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'workflow-failure-notify.mjs')
const LIB = join(REPO_ROOT, 'scripts', 'lib', 'alert-canary.mjs')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/** The pair's env bindings, byte-identical in the spec and the live
 * workflow once they land (the ALERT_HEALTH_BINDING shape the
 * outcome leg's suite holds). */
export const ALERT_FAILURE_COUNT_BINDING =
  "ALERT_FAILURE_COUNT: ${{ steps.alert-health.outputs.failure_count || 'unknown' }}"
export const ALERT_TOTAL_RUNS_BINDING =
  "ALERT_TOTAL_RUNS: ${{ steps.alert-health.outputs.total || 'unknown' }}"

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * binds the pair (the recorded-broken-state convention, #25697's
 * shape). The same PR that lands the bindings flips this constant to
 * `true` AND drops the not-yet wording; either half landing alone
 * fails this suite. Flipped to `true` by the PR that bound the pair
 * in `alert-canary.yml`'s record step env map (issue #4472's
 * workflow half, applied per spec 16's step-update).
 */
export const MAGNITUDE_BINDING_LANDED = true

/** True when the live canary workflow binds the pair. Derived, never
 * pasted, so a workflows-lane PR flips every arm the day it lands
 * without touching this suite. */
function canaryBindsPair() {
  const canary = readFileSync(CANARY, 'utf8')
  return canary.includes('ALERT_FAILURE_COUNT:') && canary.includes('ALERT_TOTAL_RUNS:')
}

/** The spec slice carrying the pair's step-update: from the
 * `alert_health` leg's step-update heading to spec 17 that follows
 * it. The flip assertions read only this slice so a sibling spec's
 * not-yet wording (spec 7 carries its own) cannot trip them - the
 * PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling wiring suites' slices carry: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function magnitudeSpecSlice(spec) {
  const start = spec.indexOf(
    '#### The `alert_failure_count`/`alert_total_runs` legs',
  )
  const end = spec.indexOf('### Spec 17:')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'magnitude step-update anchors missing or out of order in prevention-specs.md; ' +
        'update magnitudeSpecSlice() when the section headings move',
    )
  }
  return spec.slice(start, end)
}

/**
 * The record entry's own slice of docs/slo.md: from the canary
 * record's paragraph start to the blind-spot paragraph that follows
 * it. The slo.md flip assertion reads only this slice so another
 * entry's waiting-for-a-lane wording (several siblings carry their
 * own) cannot trip it - the #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the spec slice carries: a moved paragraph must fail
 * the suite, not silently widen the slice.
 */
function sloRecordSlice(slo) {
  const start = slo.indexOf("The canary's own run outcome is the fourth blind spot's remaining")
  const end = slo.indexOf('One more blind spot of the same shape')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'slo.md record-entry anchors missing or out of order; ' +
        'update sloRecordSlice() when the paragraphs move',
    )
  }
  return slo.slice(start, end)
}

describe('alert-health magnitude legs wiring doc drift (the #4421 folded finding)', { timeout: 30_000 }, () => {
  const canary = readFileSync(CANARY, 'utf8')
  const spec = readFileSync(SPEC, 'utf8')
  const script = readFileSync(SCRIPT, 'utf8')
  const lib = readFileSync(LIB, 'utf8')
  const bound = canaryBindsPair()

  it('the legs the docs cite stay defined in the script and the lib (the citation cannot rot)', () => {
    expect(script).toContain('env.ALERT_FAILURE_COUNT')
    expect(script).toContain('env.ALERT_TOTAL_RUNS')
    expect(script).toContain("ALERT_FAILURE_COUNT '")
    expect(script).toContain("ALERT_TOTAL_RUNS '")
    expect(script).toContain('alert_failure_count: record.alert_failure_count')
    expect(script).toContain('alert_total_runs: record.alert_total_runs')
    expect(lib).toContain("alertFailureCount = 'unknown'")
    expect(lib).toContain("alertTotalRuns = 'unknown'")
    expect(lib).toContain('alert_failure_count: String(alertFailureCount)')
    expect(lib).toContain('alert_total_runs: String(alertTotalRuns)')
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    expect(bound).toBe(MAGNITUDE_BINDING_LANDED)
  })

  it('the health step exists with the id the bindings read (a landing cannot bind a dead step)', () => {
    // Both bindings read steps.alert-health.outputs, so the step
    // must carry id: alert-health; a rename of the step id would
    // make the bindings read 'unknown' on every run - the silent
    // regression this arm refuses.
    expect(canary).toContain('id: alert-health')
    expect(canary).toContain(
      'echo "failure_count=$FAILURE_COUNT" >> "$GITHUB_OUTPUT"',
    )
    expect(canary).toContain(
      'echo "total=$TOTAL_RUNS" >> "$GITHUB_OUTPUT"',
    )
  })

  it('the wired healthy run env with the legs unbound emits the honest unknown for both (the absent-measurement polarity)', async () => {
    // The forward-compatibility arm (the #4384 shape): the script
    // half is live and safe while the workflow half is missing -
    // the exact env a wired healthy run binds today emits the
    // record with both magnitude legs at the literal "unknown",
    // never a number, and exits 0. The day the bindings land this
    // arm still passes (the same env gains the pair); the flip arms
    // below own the wired state's stronger claims.
    const stdoutChunks = []
    const writeStdout = (chunk) => {
      stdoutChunks.push(String(chunk))
      return true
    }
    const stdoutWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = writeStdout
    try {
      vi.resetModules()
      const { main } = await import('../workflow-failure-notify.mjs')
      expect(() =>
        main('canary-summary', {
          REPOSITORY: 'kubestellar/console-kb',
          CANARY_STATUS: 'pass',
          RUN_COUNT: '100',
          CANARY_ACTION: 'none',
          PATROL_LIVENESS: 'success',
          PATROL_RUN_COUNT: '1',
          SCHEDULED_STALENESS: 'success',
          LATE_COUNT: '0',
          ALERT_HEALTH: 'success',
        }),
      ).not.toThrow()
    } finally {
      process.stdout.write = stdoutWrite
    }
    const emitted = stdoutChunks.join('')
    expect(emitted).toContain('alert-canary-summary')
    expect(emitted).toContain('"alert_health":"success"')
    expect(emitted).toContain('"alert_failure_count":"unknown"')
    expect(emitted).toContain('"alert_total_runs":"unknown"')
  })

  it('while the bindings are unwired, the spec carries the step-update with the exact bindings and the not-yet wording', () => {
    if (bound) return // the flip arm below owns the wired state
    const slice = magnitudeSpecSlice(spec)
    expect(slice).toContain(ALERT_FAILURE_COUNT_BINDING)
    expect(slice).toContain(ALERT_TOTAL_RUNS_BINDING)
    expect(slice).toMatch(/Not yet landed/)
    expect(slice).toContain('#4421')
  })

  it('once the bindings land, the not-yet wording must be gone and the live workflow carries both bindings byte-identically', () => {
    if (!bound) return // the pending arm above owns the unwired state
    const slice = magnitudeSpecSlice(spec)
    expect(slice).not.toMatch(/Not yet landed/)
    expect(slice).toContain(ALERT_FAILURE_COUNT_BINDING)
    expect(slice).toContain(ALERT_TOTAL_RUNS_BINDING)
    expect(canary).toContain(ALERT_FAILURE_COUNT_BINDING)
    expect(canary).toContain(ALERT_TOTAL_RUNS_BINDING)
  })

  it('while the bindings are unwired, no workflow line binds the pair (the grep-for-it diagnostic stays true)', () => {
    if (bound) return
    expect(canary).not.toContain('ALERT_FAILURE_COUNT:')
    expect(canary).not.toContain('ALERT_TOTAL_RUNS:')
  })

  it('once the bindings land, the slo.md record entry names the landed pair, never the waiting-for-a-lane wording', () => {
    // The landing's doc-truth half (issue #4477): the drift suite
    // that landed with the pair reads only the workflow and the
    // runbook spec, so the slo.md parenthetical that described the
    // gap in the waiting-for-a-lane voice could outlive the gap
    // itself - the landing PR #4473 merged with that sentence still
    // claiming no workflows-capable lane had landed the bindings.
    // The sibling outcome leg's landing flipped its own slo.md
    // parenthetical in the same change (b966e15f); this arm holds
    // the magnitude pair's flip to the same standard.
    if (!bound) return // the unwired state owns the waiting wording
    const slice = sloRecordSlice(readFileSync(SLO, 'utf8'))
    expect(slice).not.toMatch(/until a workflows-capable lane lands them/)
    expect(slice).not.toMatch(/is held in runbook Prevention spec 16's/)
    expect(slice).toContain('alert_failure_count')
    expect(slice).toContain('alert_total_runs')
    expect(slice).toContain('landed')
  })
})
