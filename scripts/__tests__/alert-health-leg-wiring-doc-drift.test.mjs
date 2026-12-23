/**
 * alert-health-leg-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the alert_health record leg's WORKFLOW binding
 * to `.github/workflows/alert-canary.yml`'s actual state (issue
 * #4386, the leg #4383's script half landed without its wiring half).
 *
 * The leg's script half is on `master`: `canary-summary` reads
 * optional `ALERT_HEALTH` env with the absent-measurement default,
 * `canaryActionCoheres`'s fourth conditioning keys on it, and
 * `buildCanarySummaryRecord` emits the `alert_health` key
 * (PR #4384, behavior-tested in
 * `scripts/__tests__/workflow-failure-notify-canary-summary-main.test.mjs`).
 * But the `Write canary outcome record` step's env map binds
 * `PATROL_LIVENESS`, `PATROL_RUN_COUNT`, `SCHEDULED_STALENESS`,
 * `LATE_COUNT` and the four-writer `CANARY_ACTION` chain - the chain
 * whose third term reads `steps.alert-health.outputs.canary_action`,
 * so the step already knows the health step's id - without binding
 * the leg itself. Two live consequences:
 *
 *   1. every canary run reads `alert_health: "unknown"` on the one
 *      grep-able line forever (the health window's verdict is dead
 *      data on the wired fleet), and
 *   2. the first real health detection's own record is refused with
 *      exit 1 and NO emission - the health step's detected exit 1
 *      skips the two later windows, so the wired tuple is
 *      pass/skipped/skipped/<filing> with the leg unbound, the exact
 *      tuple `canaryActionCoheres`'s fourth conditioning exists to
 *      accept and cannot, because the conditioning reads a leg
 *      nothing binds (the #4383 refusal class, live on the unbound
 *      leg).
 *
 * This is the alert-health instance of the canary-summary wiring
 * drift shape (`canary-summary-wiring-doc-drift.test.mjs`, the tap
 * #901 family): the leg's script half landed AFTER the wiring suites
 * pinned the record step's env map, and #4383's own tracker closed on
 * the script-half PR's keyword (the #4065 closing-keyword drift, one
 * instance too late for this leg), so no suite holds the binding.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no workflow binds `ALERT_HEALTH`, the spec-16 step-update
 *   (the runbook's durable home for the one-line replacement) must
 *   carry the exact binding text and the not-yet-landed wording, and
 *   the health-step evidence below must name the live defect the
 *   binding closes (the red-first arm: the wired detection tuple
 *   exits 1 on the unbound leg - that refusal is this suite's
 *   reason to exist, so the suite documents it and fails the moment
 *   the script half stops reproducing it);
 * - once the binding lands, the not-yet wording must be dropped in
 *   the same PR that lands it, and the live workflow must carry the
 *   binding byte-identically (the `PATROL_RUN_COUNT_BINDING` /
 *   `LATE_COUNT_BINDING` shape the spec-12 suite holds).
 *
 * Pure filesystem reads plus one in-process `main()` call: no
 * network, no GitHub API calls, no workflow changes (the suite's
 * filing lane could not push workflow files, which is why the
 * not-yet wording existed until a workflows-capable lane applied
 * spec 16's step-update and flipped this suite's constant).
 */
import { describe, it, expect } from 'vitest'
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

/** The leg's env binding, byte-identical in the spec and the live
 * workflow once it lands (the PATROL_RUN_COUNT_BINDING shape the
 * spec-12 suite holds). */
export const ALERT_HEALTH_BINDING =
  "ALERT_HEALTH: ${{ steps.alert-health.outcome || 'unknown' }}"

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * binds ALERT_HEALTH (the recorded-broken-state convention,
 * #25697's shape). The same PR that lands the binding flips this
 * constant to `true` AND drops the not-yet wording; either half
 * landing alone fails this suite. Flipped to `true` by the PR that
 * bound the leg in `alert-canary.yml`'s record step env map (issue
 * #4386's workflow half, applied per spec 16's step-update).
 */
export const LEG_BINDING_LANDED = true

/** True when the live canary workflow binds the leg. Derived, never
 * pasted, so a workflows-lane PR flips every arm the day it lands
 * without touching this suite. */
function canaryBindsLeg() {
  return readFileSync(CANARY, 'utf8').includes('ALERT_HEALTH:')
}

/**
 * The spec-16 section's own slice of the runbook: from the section
 * heading to spec 17 that follows it. The flip assertions read only
 * this slice so a sibling spec's not-yet wording (spec 7 carries its
 * own) cannot trip them - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling wiring suites' slices carry: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function spec16Slice(spec) {
  const start = spec.indexOf(
    "### Spec 16: `alert-canary.yml` alert-health step",
  )
  // The slice ends at the magnitude legs' own step-update subsection
  // (the #4421 folded finding), which sits between the outcome leg's
  // step-update and spec 17 and carries its own "Not yet landed"
  // banner - wording the flip arm below must not read as this
  // section's (the PR #4096 collision class, one level down).
  const end = spec.indexOf(
    "#### The `alert_failure_count`/`alert_total_runs` legs' step-update",
  )
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'spec 16 anchors missing or out of order in prevention-specs.md; ' +
        'update spec16Slice() when the section headings move',
    )
  }
  return spec.slice(start, end)
}

/**
 * The env the wired record step binds on the first real health
 * detection: the alert-liveness window stays green (status pass -
 * the health step runs after it), the health step's detected exit 1
 * SKIPS the two later windows (both liveness legs skipped), and the
 * action chain reads the health step's own filing. The leg itself is
 * unbound while the wiring half is missing.
 */
const WIRED_DETECTION_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  CANARY_STATUS: 'pass',
  RUN_COUNT: '100',
  CANARY_ACTION: 'issue',
  PATROL_LIVENESS: 'skipped',
  SCHEDULED_STALENESS: 'skipped',
}

describe('alert_health leg wiring doc drift (issue #4386)', () => {
  const canary = readFileSync(CANARY, 'utf8')
  const spec = readFileSync(SPEC, 'utf8')
  const script = readFileSync(SCRIPT, 'utf8')
  const lib = readFileSync(LIB, 'utf8')
  const spec16 = spec16Slice(spec)
  const bound = canaryBindsLeg()

  it('the leg the docs cite stays defined in the script and the lib (the citation cannot rot)', () => {
    expect(script).toContain('env.ALERT_HEALTH')
    expect(script).toContain("ALERT_HEALTH '")
    expect(script).toContain('alertHealth')
    expect(script).toContain('alert_health: record.alert_health')
    expect(lib).toContain("alertHealth = 'unknown'")
    expect(lib).toContain('alert_health: String(alertHealth)')
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    expect(bound).toBe(LEG_BINDING_LANDED)
  })

  it('the health step exists with the id the binding reads (a landing cannot bind a dead step)', () => {
    // The binding reads steps.alert-health.outcome, so the step must
    // carry id: alert-health; a rename of the step id would make the
    // binding read 'unknown' on every run - the silent regression
    // this arm refuses.
    expect(canary).toContain('id: alert-health')
    expect(canary).toContain("Check the alert workflow's recent runs succeeded")
  })

  it('the wired detection tuple is refused on the unbound leg (the live defect this suite exists to close)', async () => {
    // The red-first arm: while the binding is missing, the exact env
    // the wired record step binds on the first real health detection
    // exits 1 with no emission - the #4383 refusal class on the
    // unbound leg. If this arm ever passes while `bound` is false,
    // the script half changed under the suite and the docs below
    // describe a defect that no longer exists; if it passes because
    // the binding landed, the flip arms below own that state.
    if (bound) return // the flip arms below own the wired state
    const stdoutSpy = []
    const stderrChunks = []
    const writeStdout = (chunk) => {
      stdoutSpy.push(String(chunk))
      return true
    }
    const writeStderr = (chunk) => {
      stderrChunks.push(String(chunk))
      return true
    }
    const stdoutWrite = process.stdout.write.bind(process.stdout)
    const stderrWrite = process.stderr.write.bind(process.stderr)
    process.stdout.write = writeStdout
    process.stderr.write = writeStderr
    let exitCode = null
    const realExit = process.exit.bind(process)
    process.exit = (code) => {
      exitCode = code ?? 0
      throw new Error(`__PROCESS_EXIT_${exitCode}__`)
    }
    try {
      const { main } = await import('../workflow-failure-notify.mjs')
      expect(() => main('canary-summary', { ...WIRED_DETECTION_ENV })).toThrow(
        '__PROCESS_EXIT_1__',
      )
    } finally {
      process.stdout.write = stdoutWrite
      process.stderr.write = stderrWrite
      process.exit = realExit
    }
    const stderrText = stderrChunks.join('')
    expect(stderrText).toContain('does not cohere with CANARY_STATUS')
    expect(stderrText).toContain("alert_health 'unknown'")
    // Nothing emitted: the record step dies before its one grep-able
    // line, which is exactly why the binding must land.
    expect(stdoutSpy.join('')).not.toContain('alert-canary-summary')
  })

  it('the wired detection tuple emits once the leg is bound (the flip arm the binding unlocks)', async () => {
    // The mirror of the refusal arm: with ALERT_HEALTH bound to the
    // health step's detected outcome - the value the landed binding
    // reads on exactly the run the refusal arm describes - the same
    // tuple emits its record and exits 0. This arm pins WHY the
    // binding is the fix (not a doc edit): the fourth conditioning
    // is live in the guard and only the env binding is missing.
    const stdoutChunks = []
    const writeStdout = (chunk) => {
      stdoutChunks.push(String(chunk))
      return true
    }
    const stdoutWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = writeStdout
    let exitCode = null
    const realExit = process.exit.bind(process)
    process.exit = (code) => {
      exitCode = code ?? 0
      throw new Error(`__PROCESS_EXIT_${exitCode}__`)
    }
    try {
      const { main } = await import('../workflow-failure-notify.mjs')
      expect(() =>
        main('canary-summary', {
          ...WIRED_DETECTION_ENV,
          ALERT_HEALTH: 'failure',
        }),
      ).not.toThrow()
    } finally {
      process.stdout.write = stdoutWrite
      process.exit = realExit
    }
    const emitted = stdoutChunks.join('')
    expect(emitted).toContain('alert-canary-summary')
    expect(emitted).toContain('"alert_health":"failure"')
  })

  it('while the binding is unwired, spec 16 carries the step-update with the exact binding and the not-yet wording', () => {
    if (bound) return // the flip arm below owns the wired state
    // The durable spec home: the one-line replacement a
    // workflows-capable lane applies. The binding must sit in the
    // record step's env map with the absent-measurement default
    // (never a fake success), and the not-yet wording must name the
    // tracker so a reader knows the state is live.
    expect(spec16).toContain(ALERT_HEALTH_BINDING)
    expect(spec16).toMatch(/Not yet landed/)
    expect(spec16).toContain('#4386')
  })

  it('once the binding lands, the not-yet wording must be gone and the live workflow carries the binding byte-identically', () => {
    if (!bound) return // the pending arm above owns the unwired state
    expect(spec16).not.toMatch(/Not yet landed/)
    expect(spec16).toContain(ALERT_HEALTH_BINDING)
    expect(canary).toContain(ALERT_HEALTH_BINDING)
  })

  it('while the binding is unwired, no workflow line binds the leg (the grep-for-it diagnostic stays true)', () => {
    if (bound) return
    expect(canary).not.toContain('ALERT_HEALTH:')
  })
})
