/**
 * lint-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the lint-summary record's coverage claim to
 * `.github/workflows/actionlint.yml`'s actual wiring state.
 *
 * `scripts/lint-summary.mjs` emits the bounded `actionlint-summary`
 * record (status, job, file_count, repository) so a green "Lint
 * Workflows" run leaves a grep-able outcome behind and a red or
 * skipped one cannot read as clean. The mode's contract is
 * behavior-tested in `scripts/__tests__/lint-summary.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow step
 * that would invoke it lives under `.github/workflows/actionlint.yml`
 * (an `if: always()` step, the homebrew-tap sibling's
 * "Emit CI-observability summary" shape) and needs a
 * workflows-capable lane, so the step is pending and
 * `docs/slo.md`'s eighth-gap entry documents it as such.
 *
 * This is the kb instance of the canary-summary wiring drift shape
 * (`scripts/__tests__/canary-summary-wiring-doc-drift.test.mjs`,
 * itself the tap's #901 family): the pending wording is held by
 * nothing, so the slo.md entry could silently rot in either
 * direction (a landed step still described as unwired, or
 * present-tense coverage while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of `actionlint.yml` invokes the script,
 *   the slo.md entry must carry the not-yet wording anchored to its
 *   own subject;
 * - once a step invokes `lint-summary.mjs`, the not-yet wording must
 *   be dropped in the same PR that lands it.
 *
 * The pending pin is anchored to the entry's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "not yet invoked/wired" clauses whose own
 * steps stay genuinely unwired, and an un-anchored wired-branch
 * assertNotRegex scanning the whole document fails the suite on a
 * doc that is right when a sibling entry's clause trips it.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is
 * why the pending wording exists at all).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const LINT_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'actionlint.yml')
const SCRIPT = join(REPO_ROOT, 'scripts', 'lint-summary.mjs')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes scripts/lint-summary.mjs (the recorded-broken-state
 * convention, #25697's shape). The same PR that lands the step flips
 * this constant to `true` AND drops the not-yet wording; either half
 * landing alone fails this suite.
 */
export const SUMMARY_STEP_INVOKE = false

/**
 * The eighth-gap entry's own slice of docs/slo.md: from the entry's
 * opening anchor to the References heading that follows it. The slo.md
 * flip assertions read only this slice so that another entry's
 * paragraph (which carries its own copy of the same hand-off wording)
 * cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the canary-summary suite's slice uses: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function lintEntrySlice(slo) {
  const start = slo.indexOf('An eighth gap of the same family exists')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'lint-summary entry anchors missing or out of order in docs/slo.md; ' +
        'update lintEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('lint-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = lintEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const workflow = readFileSync(LINT_WORKFLOW, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const wired = workflow.includes('node scripts/lint-summary.mjs')

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('actionlint-summary')
    expect(script).toContain('LINT_JOB_STATUS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'actionlint-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(SUMMARY_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('actionlint-summary')
    expect(entry).toContain('scripts/lint-summary.mjs')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // script name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step invokes the[\s\S]*?scripts\/lint-summary\.mjs/)
    expect(entry).toMatch(/Prevention spec 15/)
  })

  it('once a workflow step invokes lint-summary.mjs, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes the[\s\S]*?scripts\/lint-summary\.mjs/)
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(entry).toContain('scripts/lint-summary.mjs')
    expect(entry).not.toMatch(/is Prevention spec 15 in the[\s\S]*?waiting for a workflows-capable lane/)
  })

  it('Prevention spec 15 carries the step YAML while the step is unwired', () => {
    // The durable spec home: the exact step text a workflows-capable
    // lane applies. While the step is unwired the spec must carry it;
    // the flip arm above owns the landed-state wording.
    expect(spec).toContain('### Spec 15: `actionlint.yml` lint-summary step')
    expect(spec).toContain('node scripts/lint-summary.mjs')
    expect(spec).toContain('LINT_JOB_STATUS: ${{ job.status }}')
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('the lint workflow stays the check the record describes (no silent rename)', () => {
    // The workflow file the record is for must still exist and still
    // run the actionlint action; a renamed check means the record
    // describes a check this repository no longer runs.
    expect(workflow).toContain('name: Lint Workflows')
    expect(workflow).toContain('rhysd/actionlint')
  })
})
