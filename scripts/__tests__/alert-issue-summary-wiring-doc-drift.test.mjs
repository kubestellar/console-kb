/**
 * alert-issue-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the alert-issue-summary record's coverage claim
 * to `.github/workflows/scheduled-workflow-failure-issue.yml`'s
 * actual wiring state (issue #4296's folded finding, the homebrew-tap
 * #1113 / console-marketplace #1428 class).
 *
 * `scripts/alert-issue-summary.mjs` emits the bounded
 * `alert-issue-summary` record (status, job, action, watched_count,
 * repository) so a firing dispatch run leaves a grep-able outcome
 * behind and a gated-out (skipped) one cannot read as anything other
 * than its own named state. The mode's contract is behavior-tested
 * in `scripts/__tests__/alert-issue-summary.test.mjs` (in-process,
 * per the CLI entry coverage floor); the workflow half that would
 * invoke it lives under
 * `.github/workflows/scheduled-workflow-failure-issue.yml` (an
 * `if: always()` summary JOB that `needs` the gated `open-issue` job
 * and reads `needs.open-issue.result`, plus the two filing steps'
 * write-ahead `alert_issue_action=` output re-publications and the
 * job-level output lift - Prevention spec 19 carries the exact YAML)
 * and needs a workflows-capable lane, so the job is pending and
 * `docs/slo.md`'s eleventh-gap entry documents it as such.
 *
 * The placement is a spec 19 correction (issue #4336, the
 * homebrew-tap #1124 class): the original draft placed the summary
 * step INSIDE the `open-issue` job, but a step-level `if: always()`
 * cannot override the job-level `if:` gate that rejects every green
 * watched completion, so the record would land only on firing runs -
 * the sibling landed that shape and measured 53 post-merge dispatch
 * runs at 100% skipped with empty log archives. The placement pins
 * below hold the corrected form in the spec AND require the landed
 * wiring to keep it: a future lane applying the old step shape, or a
 * refactor moving the invocation back inside the gated job, fails
 * this suite.
 *
 * This is the kb instance of the lint-summary wiring drift shape
 * (`scripts/__tests__/lint-summary-wiring-doc-drift.test.mjs`, itself
 * the canary-summary family): the pending wording is held by
 * nothing, so the slo.md entry could silently rot in either
 * direction (a landed step still described as unwired, or
 * present-tense coverage while no step exists) with no failing test.
 *
 * Both directions are pinned, the same shape:
 *
 * - while no executed line of the workflow invokes the script, the
 *   slo.md entry must carry the not-yet wording anchored to its own
 *   subject;
 * - once a step invokes `alert-issue-summary.mjs`, the not-yet
 *   wording must be dropped in the same PR that lands it.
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
const ALERT_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'scheduled-workflow-failure-issue.yml',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'alert-issue-summary.mjs')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes scripts/alert-issue-summary.mjs (the
 * recorded-broken-state convention, #25697's shape). The same PR that
 * lands the step flips this constant to `true` AND drops the not-yet
 * wording; either half landing alone fails this suite.
 */
export const SUMMARY_STEP_INVOKE = false

/**
 * The eleventh-gap entry's own slice of docs/slo.md: from the entry's
 * opening anchor to the References heading that follows it. The
 * slo.md flip assertions read only this slice so that another
 * entry's paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the lint-summary suite's slice uses: a moved heading
 * must fail the suite, not silently widen the slice.
 */
function alertIssueEntrySlice(slo) {
  const start = slo.indexOf('An eleventh gap of the same family exists')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'alert-issue-summary entry anchors missing or out of order in docs/slo.md; ' +
        'update alertIssueEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('alert-issue-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = alertIssueEntrySlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const workflow = readFileSync(ALERT_WORKFLOW, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const wired = workflow.includes('node scripts/alert-issue-summary.mjs')

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('alert-issue-summary')
    expect(script).toContain('ALERT_ISSUE_JOB_STATUS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'alert-issue-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(SUMMARY_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the slo.md entry carries the not-yet wording anchored to the record name', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(entry).toContain('alert-issue-summary')
    expect(entry).toContain('scripts/alert-issue-summary.mjs')
    // The not-yet wording, anchored to THIS entry's own subject: the
    // script name, not a bare "not yet wired" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(entry).toMatch(/No workflow step invokes the[\s\S]*?scripts\/alert-issue-summary\.mjs/)
    expect(entry).toMatch(/Prevention spec 19/)
  })

  it('once a workflow step invokes alert-issue-summary.mjs, the not-yet wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(entry).not.toMatch(/No workflow step invokes the[\s\S]*?scripts\/alert-issue-summary\.mjs/)
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(entry).toContain('scripts/alert-issue-summary.mjs')
    expect(entry).not.toMatch(/is Prevention spec 19 in the[\s\S]*?waiting for a workflows-capable lane/)
  })

  it('Prevention spec 19 carries the summary-JOB YAML while the workflow half is unwired', () => {
    // The durable spec home: the exact job text a workflows-capable
    // lane applies. While the step is unwired the spec must carry it;
    // the flip arm above owns the landed-state wording.
    expect(spec).toContain(
      '### Spec 19: `scheduled-workflow-failure-issue.yml` alert-issue-summary step',
    )
    expect(spec).toContain('node scripts/alert-issue-summary.mjs')
    expect(spec).toContain('ALERT_ISSUE_JOB_STATUS: ${{ needs.open-issue.result }}')
    expect(spec).toContain('alert_issue_action=comment')
    expect(spec).toContain('alert_issue_action=issue')
    if (!wired) {
      expect(spec).toContain('Not yet landed')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('Prevention spec 19 never carries the gated-job step shape (the #4336 placement correction)', () => {
    // The step-level placement cannot reach the skipped majority (a
    // step-level if: always() cannot override the job-level gate), so
    // the spec must never again present it as the wiring a lane
    // applies - the homebrew-tap #1124 lesson, written down before
    // the wiring lands here.
    expect(spec).not.toContain('ALERT_ISSUE_JOB_STATUS: ${{ job.status }}')
    // The corrected form's summary job block, with both load-bearing
    // properties named: the needs-based gate bypass and the
    // needs-read status binding (never the summary job's own
    // job.status, which would read success on every healthy run).
    expect(spec).toContain('needs: open-issue')
    expect(spec).toContain('if: always()')
    expect(spec).toContain('ALERT_ISSUE_JOB_STATUS: ${{ needs.open-issue.result }}')
    expect(spec).toContain("ALERT_ISSUE_ACTION: ${{ needs.open-issue.outputs.alert_issue_action || 'unknown' }}")
    // The job-output lift the summary job's action binding reads.
    expect(spec).toContain('alert_issue_action: ${{ steps.comment-on-existing-issue.outputs.alert_issue_action')
    // The correction is recorded as a correction (a reader diffing
    // against the sibling repos' first landings needs the why).
    expect(spec).toContain('the homebrew-tap #1124 class')
  })

  it('while the workflow half is unwired, the workflow carries no gated-job summary step (the grep-for-it diagnostic stays true)', () => {
    if (wired) return // the placement arms below own the wired state
    expect(workflow).not.toContain('node scripts/alert-issue-summary.mjs')
  })

  it('once wired, the workflow invokes the script from a summary job, never from inside the gated open-issue job', () => {
    if (!wired) return // the pending arm above owns the unwired state
    // The placement pin (issue #4336): the invocation must sit in a
    // summary:-level job whose needs reads open-issue, because the
    // record exists to name the gate-skipped majority and a step
    // inside the gated job can never run on one. Splitting the file
    // at the summary job's key and checking the invocation appears
    // only in the tail half holds the placement structurally, not
    // just textually.
    const summaryIdx = workflow.indexOf('  summary:')
    const openIssueIdx = workflow.indexOf('  open-issue:')
    expect(
      summaryIdx,
      'the alert-issue-summary invocation is wired but no `  summary:` job exists - ' +
        'a step inside the gated open-issue job cannot reach the gate-skipped runs ' +
        '(issue #4336, the homebrew-tap #1124 class); apply Prevention spec 19\'s summary job',
    ).toBeGreaterThan(-1)
    expect(openIssueIdx).toBeGreaterThan(-1)
    const summaryJobBlock = workflow.slice(summaryIdx)
    const gatedJobBlock = workflow.slice(openIssueIdx, summaryIdx > openIssueIdx ? summaryIdx : undefined)
    expect(summaryJobBlock).toContain('needs: open-issue')
    expect(summaryJobBlock).toContain('if: always()')
    expect(summaryJobBlock).toContain('ALERT_ISSUE_JOB_STATUS: ${{ needs.open-issue.result }}')
    expect(summaryJobBlock).toContain('node scripts/alert-issue-summary.mjs')
    // And the gated job itself must not carry the invocation (the
    // #1124 shape: a step there runs only on firing runs).
    expect(
      gatedJobBlock,
      'the alert-issue-summary invocation sits inside the gated open-issue job, ' +
        'where it can never run on a gate-skipped run (issue #4336, the homebrew-tap ' +
        '#1124 class); move it to the summary job Prevention spec 19 carries',
    ).not.toContain('node scripts/alert-issue-summary.mjs')
  })

  it('the dispatch workflow stays the check the record describes (no silent rename)', () => {
    // The workflow file the record is for must still exist and still
    // carry its single open-issue job; a renamed check means the
    // record describes a check this repository no longer runs.
    expect(workflow).toContain('name: Open Issue on Scheduled Workflow Failure')
    expect(workflow).toContain('open-issue:')
  })

  it('the SPLIT_HALVES enumeration carries the spec-19 half (the derivation guard the runbook inventory rule names)', () => {
    const tracker = readFileSync(
      join(
        REPO_ROOT,
        'scripts',
        '__tests__',
        'workflow-half-tracker-drift.test.mjs',
      ),
      'utf-8',
    )
    expect(tracker).toContain('node scripts/alert-issue-summary.mjs')
    expect(tracker).toContain('alert-issue-summary step (the dispatch layer')
  })
})
