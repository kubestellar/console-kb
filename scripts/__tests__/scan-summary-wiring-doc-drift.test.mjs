/**
 * scan-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the scan-summary record's coverage claim to the
 * three workflows' actual wiring state.
 *
 * `scripts/scan-summary.mjs` emits the bounded `scan-summary` record
 * (status, workflow, job, matrix, repository) so a green CodeQL,
 * Scorecard or Stale Issues run leaves a grep-able outcome behind and
 * a red or skipped one cannot read as clean. The mode's contract is
 * behavior-tested in `scripts/__tests__/scan-summary.test.mjs`
 * (in-process, per the CLI entry coverage floor); the workflow steps
 * that would invoke it live under `.github/workflows/codeql.yml`,
 * `scorecard.yml` and `stale.yml` (an `if: always()` step beside the
 * scanned job for codeql, and an `if: always()` summary job reading
 * `needs.<job>.result` for the two reusable-workflow callers) and need
 * a workflows-capable lane, so the steps are pending and `docs/slo.md`'s
 * tenth-gap entry documents them as such.
 *
 * This is the kb instance of the lint-summary wiring drift shape
 * (`scripts/__tests__/lint-summary-wiring-doc-drift.test.mjs`, itself
 * the canary-summary family): the pending wording is held by nothing,
 * so the slo.md entry could silently rot in either direction (a
 * landed step still described as unwired, or present-tense coverage
 * while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of any of the three workflow files invokes
 *   the script, the slo.md entry must carry the not-yet wording
 *   anchored to its own subject;
 * - once a step invokes `scan-summary.mjs`, the not-yet wording must
 *   be dropped in the same PR that lands it.
 *
 * The pending pin is anchored to the entry's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "not yet invoked/wired" clauses whose own
 * steps stay genuinely unwired, and an un-anchored wired-branch
 * assertNotRegex scanning the whole document fails the suite on a doc
 * that is right when a sibling entry's clause trips it.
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
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const SCRIPT = join(REPO_ROOT, 'scripts', 'scan-summary.mjs')

// The three workflow files the record describes (mirrors
// SCAN_WORKFLOW_JOBS in scripts/lib/scan-summary.mjs; the lib does not
// import here so this suite stays a doc-drift suite over the tree).
const SCAN_WORKFLOW_FILES = ['codeql.yml', 'scorecard.yml', 'stale.yml']

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes scripts/scan-summary.mjs (the recorded-broken-state
 * convention, #25697's shape). The same PR that lands a step flips
 * this constant to `true` AND drops the not-yet wording; either half
 * landing alone fails this suite.
 */
export const SUMMARY_STEP_INVOKE = false

/**
 * The tenth-gap entry's own slice of docs/slo.md: from the entry's
 * opening anchor to the References heading that follows it. The
 * slo.md flip assertions read only this slice so that another entry's
 * paragraph (which carries its own copy of the same hand-off wording)
 * cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the lint-summary suite's slice uses: a moved heading
 * must fail the suite, not silently widen the slice.
 */
function scanEntrySlice(slo) {
  const start = slo.indexOf('A tenth gap of the same family exists')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'scan-summary entry anchors missing or out of order in docs/slo.md; ' +
        'update scanEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any of the three workflow files invokes the script. */
function workflowsInvoke() {
  return SCAN_WORKFLOW_FILES.some((file) =>
    readFileSync(join(WORKFLOWS_DIR, file), 'utf-8').includes(
      'node scripts/scan-summary.mjs',
    ),
  )
}

describe('scan-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = scanEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const wired = workflowsInvoke()

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('scan-summary')
    expect(script).toContain('SCAN_JOB_STATUS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'scan-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(SUMMARY_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('scan-summary')
    expect(entry).toContain('scripts/scan-summary.mjs')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // script name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step invokes the[\s\S]*?scripts\/scan-summary\.mjs/)
    expect(entry).toMatch(/Prevention spec 17/)
  })

  it('once a workflow step invokes scan-summary.mjs, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes the[\s\S]*?scripts\/scan-summary\.mjs/)
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(entry).toContain('scripts/scan-summary.mjs')
    expect(entry).not.toMatch(/is Prevention spec 17 in the[\s\S]*?waiting for a workflows-capable lane/)
  })

  it('Prevention spec 17 carries the step YAML while the steps are unwired', () => {
    // The durable spec home: the exact step text a workflows-capable
    // lane applies. While the steps are unwired the spec must carry
    // them; the flip arm above owns the landed-state wording.
    expect(spec).toContain(
      '### Spec 17: `codeql.yml` / `scorecard.yml` / `stale.yml` scan-summary steps',
    )
    expect(spec).toContain('node scripts/scan-summary.mjs')
    expect(spec).toContain('SCAN_JOB_STATUS: ${{ job.status }}')
    expect(spec).toContain('SCAN_JOB_STATUS: ${{ needs.analysis.result }}')
    expect(spec).toContain('SCAN_JOB_STATUS: ${{ needs.stale.result }}')
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('the three workflows stay the checks the record describes (no silent rename)', () => {
    // The workflow files the record is for must still exist and still
    // delegate or run the scans they are named for; a renamed check
    // means the record describes checks this repository no longer
    // runs.
    const codeql = readFileSync(join(WORKFLOWS_DIR, 'codeql.yml'), 'utf-8')
    const scorecard = readFileSync(join(WORKFLOWS_DIR, 'scorecard.yml'), 'utf-8')
    const stale = readFileSync(join(WORKFLOWS_DIR, 'stale.yml'), 'utf-8')
    expect(codeql).toContain('name: CodeQL Security Analysis')
    expect(codeql).toContain('github/codeql-action/analyze')
    expect(scorecard).toContain('name: OpenSSF Scorecard')
    expect(scorecard).toContain('reusable-scorecard.yml')
    expect(stale).toContain('name: Stale Issues')
    expect(stale).toContain('reusable-stale.yml')
  })

  it('the SPLIT_HALVES enumeration carries the spec-17 half (the derivation guard the CONTRIBUTING rule names)', () => {
    const tracker = readFileSync(
      join(
        REPO_ROOT,
        'scripts',
        '__tests__',
        'workflow-half-tracker-drift.test.mjs',
      ),
      'utf-8',
    )
    expect(tracker).toContain('node scripts/scan-summary.mjs')
    expect(tracker).toContain('scan-summary steps (the last Scope-table workflows with no structured record)')
  })
})
