/**
 * pr-gate-skip-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the pr-gate-skip-summary record's coverage
 * claim to the three count-gated PR-mode mission gates' actual wiring
 * state (issue #4574, the sixteenth gap docs/slo.md carries: the
 * zero-scan skip arm of `scan-missions.yml`, `validate-schema.yml`
 * and `kb-quality-enforcement.yml` leaves no record, while every
 * gate's script already implements its own zero-scan record on the
 * empty-input path).
 *
 * `scripts/pr-gate-skip-summary.mjs` emits the bounded
 * `pr-gate-skip-summary` record (status, gate, job, scan_status,
 * changed_count, repository) so a green zero-scan PR-mode run leaves
 * a grep-able MEASURED-skip record behind, and a future pathspec
 * regression of the #4508 class (whose window made the skip arm the
 * majority arm) reads as its own named state instead of
 * green-with-zero-evidence. The mode's contract is behavior-tested
 * in `scripts/__tests__/pr-gate-skip-summary.test.mjs` (in-process,
 * per the CLI entry coverage floor); the workflow half that would
 * invoke it lives under `.github/workflows/` (Prevention spec 24
 * carries the exact YAML, both forms) and needs a workflows-capable
 * lane, so the steps are pending and `docs/slo.md`'s sixteenth-gap
 * entry documents them as such.
 *
 * This is the kb instance of the pr-verifier-summary wiring drift
 * shape (`scripts/__tests__/pr-verifier-summary-wiring-doc-drift.test.mjs`,
 * itself the lint-summary family): the pending wording is held by
 * nothing, so the slo.md entry could silently rot in either direction
 * (a landed step still described as unwired, or present-tense
 * coverage while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of any workflow invokes the script, the
 *   slo.md entry must carry the not-yet wording anchored to its own
 *   subject;
 * - once a workflow step invokes `pr-gate-skip-summary.mjs`, the
 *   not-yet wording must be dropped in the same PR that lands it.
 *
 * The pending pin is anchored to the entry's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "No workflow step invokes" clauses whose own
 * steps stay genuinely unwired, and an un-anchored wired-branch
 * assertNotRegex scanning the whole document fails the suite on a doc
 * that is right when a sibling entry's clause trips it.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is
 * why the pending wording exists at all).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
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
const RUNBOOK_INDEX = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'README.md',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'pr-gate-skip-summary.mjs')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes scripts/pr-gate-skip-summary.mjs (the
 * recorded-broken-state convention, #25697's shape). The same PR that
 * lands the step flips this constant to `true` AND drops the not-yet
 * wording; either half landing alone fails this suite.
 */
export const SUMMARY_STEP_INVOKE = false

/**
 * The sixteenth-gap entry's own slice of docs/slo.md: from the
 * entry's opening anchor to the References heading that follows it.
 * The slo.md flip assertions read only this slice so that another
 * entry's paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the pr-verifier-summary suite's slice uses: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function prGateSkipEntrySlice(slo) {
  const start = slo.indexOf('A sixteenth gap of the same family exists')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'pr-gate-skip-summary entry anchors missing or out of order in docs/slo.md; ' +
        'update prGateSkipEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file invokes the script. */
function workflowsInvoke() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes(
        'node scripts/pr-gate-skip-summary.mjs',
      ),
    )
}

describe('pr-gate-skip-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf8')
  const entry = prGateSkipEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf8')
  const index = readFileSync(RUNBOOK_INDEX, 'utf8')
  const script = readFileSync(SCRIPT, 'utf8')
  const wired = workflowsInvoke()

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('pr-gate-skip-summary')
    expect(script).toContain('GATE_CHANGED_COUNT')
    expect(script).toContain('GATE_JOB_STATUS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf8',
    )
    expect(renderer).toContain("'pr-gate-skip-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(SUMMARY_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('pr-gate-skip-summary')
    expect(entry).toContain('scripts/pr-gate-skip-summary.mjs')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // script name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step[\s\S]*?invokes[\s\S]*?scripts\/pr-gate-skip-summary\.mjs/)
    expect(entry).toMatch(/Prevention spec 24/)
  })

  it('once a workflow step invokes pr-gate-skip-summary.mjs, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step[\s\S]*?invokes[\s\S]*?scripts\/pr-gate-skip-summary\.mjs/)
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(entry).toContain('scripts/pr-gate-skip-summary.mjs')
    expect(entry).not.toMatch(/is Prevention spec 24 in the[\s\S]*?waiting for a workflows-capable lane/)
  })

  it('Prevention spec 24 carries the summary-step YAML while the workflow half is unwired', () => {
    // The durable spec home: the exact step text a workflows-capable
    // lane applies. While the step is unwired the spec must carry it;
    // the flip arm above owns the landed-state wording.
    expect(spec).toContain('### Spec 24:')
    expect(spec).toMatch(
      /### Spec 24: `scan-missions\.yml` \/ `validate-schema\.yml` \/ `kb-quality-enforcement\.yml` pr-gate-skip summary steps/,
    )
    expect(spec).toContain('node scripts/pr-gate-skip-summary.mjs')
    expect(spec).toContain('GATE_CHANGED_COUNT: ${{ steps.changed.outputs.count || \'\' }}')
    // The two forms the spec names, so an applying lane has both and
    // the recommendation is a choice, not an omission.
    expect(spec).toMatch(/recommended form \(a\)/)
    expect(spec).toMatch(/alternative form \(b\)/)
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('the runbook index row covers spec 24 (the spec-count bump the landing owes)', () => {
    // runbook-spec-count-drift.test.mjs derives the highest spec
    // number from the headings; this pin holds the index row this
    // spec's section exists beside, so the row and the section cannot
    // drift apart through this suite's subject either.
    expect(spec).toMatch(/^### Spec 24:/m)
    expect(index).toContain('specs 1-24')
  })

  it('while the workflow half is unwired, no workflow carries the summary step (the grep-for-it diagnostic stays true)', () => {
    if (wired) return // the flip arm above owns the wired state
    expect(workflowsInvoke()).toBe(false)
  })

  it('the three gates the record covers stay the count-gated set (the scope the spec names)', () => {
    // The record describes the three count-gated PR-mode mission
    // gates; a fourth gate gaining a count condition, or one of these
    // three dropping it, must fail here rather than leave the
    // record's scope stale (the derivation contract the behavior
    // suite's own derivation pin shares).
    const gates = [
      { file: 'scan-missions.yml', needle: "outputs.count != '0'" },
      { file: 'validate-schema.yml', needle: "outputs.count != '0'" },
      { file: 'kb-quality-enforcement.yml', needle: "outputs.files_changed == 'true'" },
    ]
    for (const gate of gates) {
      const body = readFileSync(join(WORKFLOWS_DIR, gate.file), 'utf8')
      expect(
        body,
        `${gate.file} no longer carries its count gate (${gate.needle}); ` +
          `the pr-gate-skip-summary scope pin and the behavior suite's derivation pin both need the flip`,
      ).toContain(gate.needle)
    }
  })
})
