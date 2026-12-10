/**
 * patrol-canary-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the patrol-liveness canary: the
 * fifth alert blind spot docs/slo.md records (the startup-failure
 * patrol's own never-runs mode has no detector) and the spec 5 /
 * "Feedback loop into the alert" paragraphs in
 * runbooks/incident-response-scheduled-workflow-failure/ (the
 * four-part split, #4145; this suite reads the concatenation the
 * sibling drift suites read).
 *
 * Both halves have landed (issue #4135: the script half's
 * `patrol-canary-run-count` / `patrol-canary-body` in
 * scripts/workflow-failure-notify.mjs, helpers in
 * scripts/lib/patrol-canary.mjs; and the workflow half, a
 * `Check startup-failure patrol ran in last 24h` step in
 * alert-canary.yml, runbook spec 10). These tests pin the state in
 * BOTH directions, so the docs cannot claim wired coverage while no
 * workflow invokes the mode, nor keep the not-wired caveat after it
 * lands - the same shape alert-canary-doc-drift.test.mjs
 * enforces for the alert canary's own two halves:
 *
 *   1. detection is on the mode invocation itself - not step names
 *      or env - so any wiring shape that calls the tested mode counts
 *      as the patrol canary, and removing the invocation flips these
 *      tests and forces the docs to follow in the same change;
 *   2. the docs must claim present-tense patrol-liveness coverage
 *      only while a workflow invokes the mode, and the not-wired
 *      caveat (spec 10, the manual-detection sentence) must stay
 *      while none does;
 *   3. the runbook must carry spec 10 with its YAML, so the workflow
 *      half's spec survives outside this issue the way the origin
 *      issues' specs did not (#3992's finding class: closed issues
 *      are not durable homes - the same recovery specs 6 and 9
 *      performed); with the step landed, the YAML is the record of
 *      what runs.
 *
 * Pure filesystem reads: no network, no GitHub API calls.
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

/**
 * The patrol-canary half's own slice of docs/slo.md: from this half's
 * section anchor to the next paragraph that follows it. The flip
 * assertion reads only this slice so that another half's paragraph
 * (the alert canary's own both-halves-landed wording above) cannot
 * trip it - the PR #4096 collision class the alert-canary suite's
 * canaryParagraph() slice exists to prevent.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling suites' slices use: a moved heading must
 * fail the suite, not silently widen the slice.
 */
function patrolCanaryParagraph(slo) {
  const start = slo.indexOf('A fifth blind spot of the same shape exists one workflow short:')
  const end = slo.indexOf('Separately, the section 2 "known exception"')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'patrol-canary paragraph anchors missing or out of order in docs/slo.md; ' +
        'update patrolCanaryParagraph() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file's executed body invokes the mode. */
function workflowsInvokePatrolCanaryMode() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf-8').includes('patrol-canary-run-count'),
    )
}

describe('patrol-canary doc drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf-8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf-8')

  it('docs/slo.md records the fifth blind spot with the script-half-landed state', () => {
    expect(slo).toContain('A fifth blind spot of the same shape exists one workflow short:')
    // The tested modes and their homes are named, so a reader of the
    // SLO doc alone can find the landed half.
    expect(slo).toContain('patrol-canary-run-count')
    expect(slo).toContain('patrol-canary-body')
    expect(slo).toContain('scripts/lib/patrol-canary.mjs')
    expect(slo).toContain('scripts/__tests__/patrol-canary.test.mjs')
    // The finding is cited.
    expect(slo).toContain('#4135')
  })

  it('the runbook names the patrol-canary modes and their tests as the landed script half', () => {
    expect(runbook).toContain('`patrol-canary-run-count` / `patrol-canary-body`')
    expect(runbook).toContain('scripts/lib/patrol-canary.mjs')
    expect(runbook).toContain('scripts/__tests__/patrol-canary.test.mjs')
    expect(runbook).toContain('scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs')
  })

  it('the runbook carries spec 10 with its YAML, so the workflow half survives outside a closed issue', () => {
    expect(runbook).toContain('### Spec 10: `alert-canary.yml` patrol-liveness step (from #4135)')
    expect(runbook).toContain('```yaml')
    expect(runbook).toContain('- name: Check startup-failure patrol ran in last 24h')
    expect(runbook).toContain(
      'node scripts/workflow-failure-notify.mjs patrol-canary-run-count',
    )
    expect(runbook).toContain(
      'node scripts/workflow-failure-notify.mjs patrol-canary-body',
    )
    expect(runbook).toContain('PATROL_FILE: startup-failure-patrol.yml')
  })

  it('the docs match the wiring state: present-tense patrol-liveness coverage only when a workflow invokes the mode', () => {
    const wired = workflowsInvokePatrolCanaryMode()
    if (!wired) {
      // Not yet wired: the SLO doc's own paragraph must keep the
      // manual-detection caveat and must not claim a workflow step
      // exists. The caveat wraps across lines at its anchor words, so
      // the pin reads the wrapped form the paragraph carries.
      expect(patrolCanaryParagraph(slo)).toMatch(
        /the\s+patrol's liveness stays manually detected/,
      )
      expect(patrolCanaryParagraph(slo)).not.toMatch(
        /patrol-liveness step (has landed|landed)/,
      )
    } else {
      // Wired: the not-yet wording must have been dropped in the same
      // change that added the wiring step, and the spec's landed
      // state recorded.
      expect(patrolCanaryParagraph(slo)).not.toMatch(
        /the\s+patrol's liveness stays manually detected/,
      )
      expect(runbook).toContain('**Landed**')
    }
  })

  it('a workflow invokes the mode (flip guard: the wired state is the pinned present)', () => {
    // The companion to the conditional test above, asserting the
    // filesystem side directly: the script half landed first and the
    // workflow half (alert-canary.yml's patrol-liveness step, spec
    // 10) landed after, so this reads true now. If the invocation is
    // ever removed, the conditional test above flips back to the
    // not-wired branch and fails until the docs follow - the
    // same-change pairing this suite enforces.
    expect(workflowsInvokePatrolCanaryMode()).toBe(true)
  })
})
