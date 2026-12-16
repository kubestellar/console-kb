/**
 * alert-health-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the alert-health modes' coverage claim to
 * `.github/workflows/alert-canary.yml`'s actual wiring state
 * (issue #4268).
 *
 * The `alert-canary-failure-count` / `alert-canary-failure-body`
 * modes of `scripts/workflow-failure-notify.mjs` close the alert
 * workflow's own job-level `failure` blind spot: the liveness count
 * is conclusions-free, so an alert stuck failing reads run_count=100
 * and the canary's record prints status: pass. The modes' contract is
 * behavior-tested in
 * `scripts/__tests__/workflow-failure-notify-alert-health-main.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke them lives under `.github/workflows/alert-canary.yml`
 * (a `Check the alert workflow's recent runs succeeded` step beside
 * the liveness step) and needs a workflows-capable lane, so the step
 * is pending and `docs/slo.md`'s ninth-blind-spot entry documents it
 * as such.
 *
 * This is the kb instance of the canary-summary wiring drift shape
 * (`scripts/__tests__/canary-summary-wiring-doc-drift.test.mjs`,
 * itself the tap's #901 family) and the lint-summary instance
 * (`scripts/__tests__/lint-summary-wiring-doc-drift.test.mjs`): the
 * pending wording is held by nothing, so the slo.md entry could
 * silently rot in either direction (a landed step still described as
 * unwired, or present-tense coverage while no step exists) with no
 * failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of `alert-canary.yml` invokes the mode,
 *   the slo.md entry must carry the not-yet wording anchored to its
 *   own subject;
 * - once a step invokes `alert-canary-failure-count`, the not-yet
 *   wording must be dropped in the same PR that lands it.
 *
 * The pending pin is anchored to the entry's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "not yet invoked/wired" clauses whose own
 * steps stay genuinely unwired, and an un-anchored assertNotRegex
 * scanning the whole document fails the suite on a doc that is right
 * when a sibling entry's clause trips it.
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
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'workflow-failure-notify.mjs')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes the alert-canary-failure-count mode (the
 * recorded-broken-state convention, #25697's shape). The same PR that
 * lands the step flips this constant to `true` AND drops the not-yet
 * wording; either half landing alone fails this suite.
 */
export const HEALTH_STEP_INVOKE = false

/**
 * The ninth-blind-spot entry's own slice of docs/slo.md: from the
 * entry's opening anchor to the References heading that follows it.
 * The slo.md flip assertions read only this slice so that another
 * entry's paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the sibling wiring suites' slices use: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function healthEntrySlice(slo) {
  const start = slo.indexOf(
    "A ninth blind spot of the same family exists on the alert itself:",
  )
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'alert-health entry anchors missing or out of order in docs/slo.md; ' +
        'update healthEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('alert-health wiring doc drift (issue #4268)', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = healthEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const workflowBodies = readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf-8'))
  const wired = workflowBodies.some((body) =>
    body.includes('alert-canary-failure-count'),
  )

  it('the modes the docs cite stay defined in the script (the citation cannot rot)', () => {
    expect(script).toContain("case 'alert-canary-failure-count'")
    expect(script).toContain("case 'alert-canary-failure-body'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the mode;
    // the flip PR changes both in one change.
    expect(wired).toBe(HEALTH_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the mode name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('alert-canary-failure-count')
    expect(entry).toContain('alert-canary-failure-body')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // mode name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step invokes `alert-canary-failure-count`/)
    expect(entry).toMatch(/Prevention spec 16/)
  })

  it('once a workflow step invokes the mode, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes `alert-canary-failure-count`/)
    // And the landed state is claimed present-tense, anchored to the
    // mode name.
    expect(entry).toContain('alert-canary-failure-count')
    expect(entry).not.toMatch(/waiting for a workflows-capable lane/)
  })

  it('while the workflow half is unwired, no workflow line names the mode (the grep-for-it diagnostic stays true)', () => {
    if (wired) return
    for (const body of workflowBodies) {
      expect(body).not.toContain('alert-canary-failure-count')
    }
  })

  it('Prevention spec 16 carries the step YAML while the step is unwired', () => {
    // The durable spec home: the exact step text a workflows-capable
    // lane applies. While the step is unwired the spec must carry it;
    // the flip arm above owns the landed-state wording.
    expect(spec).toContain(
      "### Spec 16: `alert-canary.yml` alert-health step (the alert's own job-level failure mode, from #4268)",
    )
    expect(spec).toContain('alert-canary-failure-count')
    expect(spec).toContain('alert-canary-failure-body')
    expect(spec).toContain(
      "Check the alert workflow's recent runs succeeded",
    )
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('the canary stays the workflow the modes describe (no silent rename)', () => {
    // The workflow file the health modes are for must still exist and
    // still carry the liveness step the health step sits beside; a
    // renamed canary means the modes describe a workflow this
    // repository no longer runs.
    const canary = readFileSync(join(WORKFLOWS_DIR, 'alert-canary.yml'), 'utf-8')
    expect(canary).toContain('name: Alert Workflow Canary')
    expect(canary).toContain('Check alert workflow ran in last 24h')
  })
})
