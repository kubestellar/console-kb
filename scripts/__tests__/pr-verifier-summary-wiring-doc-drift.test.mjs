/**
 * pr-verifier-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the pr-verifier-summary record's coverage claim
 * to `.github/workflows/pr-verifier.yml`'s actual wiring state (the
 * event-triggered caller family's last watch-listed member with no
 * structured record, the fourteenth gap docs/slo.md carries).
 *
 * `scripts/pr-verifier-summary.mjs` emits the bounded
 * `pr-verifier-summary` record (status, job, checked, repository) so
 * a green `PR Verifier` run leaves a grep-able outcome behind, a
 * fork-PR skip reads as its own named state, and a failed one cannot
 * read as clean. The mode's contract is behavior-tested in
 * `scripts/__tests__/pr-verifier-summary.test.mjs` (in-process, per
 * the CLI entry coverage floor); the workflow half that would invoke
 * it lives under `.github/workflows/pr-verifier.yml` (an
 * `if: always()` summary JOB that `needs` the gated `verify` job and
 * reads `needs.verify.result`, plus the check step's write-ahead
 * `checked=` output publication - Prevention spec 22 carries the
 * exact YAML) and needs a workflows-capable lane, so the job is
 * pending and `docs/slo.md`'s fourteenth-gap entry documents it as
 * such.
 *
 * This is the kb instance of the alert-issue-summary wiring drift
 * shape (`scripts/__tests__/alert-issue-summary-wiring-doc-drift.test.mjs`,
 * itself the lint-summary family): the pending wording is held by
 * nothing, so the slo.md entry could silently rot in either direction
 * (a landed job still described as unwired, or present-tense coverage
 * while no job exists) with no failing test.
 *
 * The placement is pinned the same way spec 19's is (issue #4336, the
 * homebrew-tap #1124 class): the original draft of any such record
 * sits as a step INSIDE the gated `verify` job, but a step-level
 * `if: always()` cannot override the job-level `if:` gate that
 * rejects every fork PR, so the record would land only on non-fork
 * runs and the skip majority - the exact state the record exists to
 * name - would stay invisible. The placement pins below hold the
 * corrected form in the spec AND require the landed wiring to keep
 * it: a future lane applying the old step shape, or a refactor moving
 * the invocation back inside the gated job, fails this suite.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of the workflow invokes the script, the
 *   slo.md entry must carry the not-yet wording anchored to its own
 *   subject;
 * - once a job invokes `pr-verifier-summary.mjs`, the not-yet wording
 *   must be dropped in the same PR that lands it.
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
const RUNBOOK_INDEX = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'README.md',
)
const VERIFY_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'pr-verifier.yml')
const SCRIPT = join(REPO_ROOT, 'scripts', 'pr-verifier-summary.mjs')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * job invokes scripts/pr-verifier-summary.mjs (the
 * recorded-broken-state convention, #25697's shape). The same PR that
 * lands the job flips this constant to `true` AND drops the not-yet
 * wording; either half landing alone fails this suite.
 */
export const SUMMARY_STEP_INVOKE = true

/**
 * The fourteenth-gap entry's own slice of docs/slo.md: from the
 * entry's opening anchor to the References heading that follows it.
 * The slo.md flip assertions read only this slice so that another
 * entry's paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the lint-summary suite's slice uses: a moved heading
 * must fail the suite, not silently widen the slice.
 */
function prVerifierEntrySlice(slo) {
  const start = slo.indexOf('A fourteenth gap of the same family exists')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'pr-verifier-summary entry anchors missing or out of order in docs/slo.md; ' +
        'update prVerifierEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('pr-verifier-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = prVerifierEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const index = readFileSync(RUNBOOK_INDEX, 'utf-8')
  const workflow = readFileSync(VERIFY_WORKFLOW, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const wired = workflow.includes('node scripts/pr-verifier-summary.mjs')

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('pr-verifier-summary')
    expect(script).toContain('PR_VERIFIER_JOB_STATUS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'pr-verifier-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(SUMMARY_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('pr-verifier-summary')
    expect(entry).toContain('scripts/pr-verifier-summary.mjs')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // script name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step invokes the[\s\S]*?scripts\/pr-verifier-summary\.mjs/)
    expect(entry).toMatch(/Prevention spec 22/)
  })

  it('once a workflow job invokes pr-verifier-summary.mjs, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes the[\s\S]*?scripts\/pr-verifier-summary\.mjs/)
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(entry).toContain('scripts/pr-verifier-summary.mjs')
    expect(entry).not.toMatch(/is Prevention spec 22 in the[\s\S]*?waiting for a workflows-capable lane/)
  })

  it('Prevention spec 22 carries the summary-JOB YAML while the workflow half is unwired', () => {
    // The durable spec home: the exact job text a workflows-capable
    // lane applies. While the job is unwired the spec must carry it;
    // the flip arm above owns the landed-state wording.
    expect(spec).toContain(
      '### Spec 22: `pr-verifier.yml` pr-verifier-summary job',
    )
    expect(spec).toContain('node scripts/pr-verifier-summary.mjs')
    expect(spec).toContain('PR_VERIFIER_JOB_STATUS: ${{ needs.verify.result }}')
    expect(spec).toContain("PR_VERIFIER_CHECKED: ${{ needs.verify.outputs.pr_checked || 'unknown' }}")
    // The write-ahead publication the checked leg reads.
    expect(spec).toContain('echo "checked=fail" >> "$GITHUB_OUTPUT"')
    expect(spec).toContain('echo "checked=both" >> "$GITHUB_OUTPUT"')
    expect(spec).toContain('pr_checked: ${{ steps.check.outputs.checked')
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('Prevention spec 22 never carries the gated-job step shape (the #4336 placement correction)', () => {
    // The step-level placement cannot reach the fork-PR skip majority
    // (a step-level if: always() cannot override the job-level gate),
    // so the spec must never present it as the wiring a lane applies
    // - the homebrew-tap #1124 lesson, written down before the
    // wiring lands here.
    expect(spec).not.toContain('PR_VERIFIER_JOB_STATUS: ${{ job.status }}')
    // The corrected form's summary job block, with both load-bearing
    // properties named: the needs-based gate bypass and the
    // needs-read status binding (never the summary job's own
    // job.status, which would read success on every healthy run).
    expect(spec).toContain('needs: verify')
    expect(spec).toContain('if: always()')
    expect(spec).toContain('PR_VERIFIER_JOB_STATUS: ${{ needs.verify.result }}')
    // The correction is recorded as a correction (a reader diffing
    // against the sibling repos' first landings needs the why).
    expect(spec).toContain('the homebrew-tap #1124 class')
  })

  it('the runbook index row covers spec 22 (the spec-count bump the landing owes)', () => {
    // runbook-spec-count-drift.test.mjs derives the highest spec
    // number from the headings; this pin holds the index row this
    // spec's section exists beside, so the row and the section cannot
    // drift apart through this suite's subject either. The row reads
    // the inventory's CURRENT top (spec 24, the pr-gate-skip summary
    // steps issue #4574 spec'd), so this pin and the derivation suite
    // agree instead of pinning two different numbers.
    expect(spec).toMatch(/^### Spec 22:/m)
    expect(index).toContain('specs 1-24')
  })

  it('while the workflow half is unwired, the workflow carries no summary step (the grep-for-it diagnostic stays true)', () => {
    if (wired) return // the placement arms below own the wired state
    expect(workflow).not.toContain('node scripts/pr-verifier-summary.mjs')
  })

  it('once wired, the workflow invokes the script from a summary job, never from inside the gated verify job', () => {
    if (!wired) return // the pending arm above owns the unwired state
    // The placement pin (issue #4336): the invocation must sit in a
    // summary:-level job whose needs reads verify, because the record
    // exists to name the gate-skipped fork-PR minority and a step
    // inside the gated job can never run on one. Splitting the file
    // at the summary job's key and checking the invocation appears
    // only in the tail half holds the placement structurally, not
    // just textually.
    const summaryIdx = workflow.indexOf('  summary:')
    const verifyIdx = workflow.indexOf('  verify:')
    expect(
      summaryIdx,
      'the pr-verifier-summary invocation is wired but no `  summary:` job exists - ' +
        'a step inside the gated verify job cannot reach the fork-PR skips ' +
        '(issue #4336, the homebrew-tap #1124 class); apply Prevention spec 22\'s summary job',
    ).toBeGreaterThan(-1)
    expect(verifyIdx).toBeGreaterThan(-1)
    const summaryJobBlock = workflow.slice(summaryIdx)
    const gatedJobBlock = workflow.slice(verifyIdx, summaryIdx > verifyIdx ? summaryIdx : undefined)
    expect(summaryJobBlock).toContain('needs: verify')
    expect(summaryJobBlock).toContain('if: always()')
    expect(summaryJobBlock).toContain('PR_VERIFIER_JOB_STATUS: ${{ needs.verify.result }}')
    expect(summaryJobBlock).toContain('node scripts/pr-verifier-summary.mjs')
    // And the gated job itself must not carry the invocation (the
    // #1124 shape: a step there runs only on non-fork runs).
    expect(
      gatedJobBlock,
      'the pr-verifier-summary invocation sits inside the gated verify job, ' +
        'where it can never run on a fork-PR skip (issue #4336, the homebrew-tap ' +
        '#1124 class); move it to the summary job Prevention spec 22 carries',
    ).not.toContain('node scripts/pr-verifier-summary.mjs')
  })

  it('the verify workflow stays the check the record describes (no silent rename)', () => {
    // The workflow file the record is for must still exist and still
    // carry its single verify job; a renamed check means the record
    // describes a check this repository no longer runs.
    expect(workflow).toContain('name: PR Verifier')
    expect(workflow).toContain('verify:')
  })

  it('the SPLIT_HALVES enumeration carries the spec-22 half (the derivation guard the CONTRIBUTING rule names)', () => {
    const tracker = readFileSync(
      join(
        REPO_ROOT,
        'scripts',
        '__tests__',
        'workflow-half-tracker-drift.test.mjs',
      ),
      'utf-8',
    )
    expect(tracker).toContain('node scripts/pr-verifier-summary.mjs')
    expect(tracker).toContain('pr-verifier-summary job')
  })
})
