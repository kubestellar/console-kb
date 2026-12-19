import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * mission-freshness-audit-spec6-yaml-drift.test.mjs
 *
 * Drift guard pinning the spec-6 YAML block in the incident-response
 * runbook to the live filing step in
 * `.github/workflows/mission-freshness-audit.yml`, line for line on
 * the two lines the folded finding on #4289 corrected.
 *
 * The wiring PR (#4291) applied the spec-6 YAML verbatim, and the
 * verification pass found the spec itself carried two defects that
 * fire on the first scheduled run:
 *
 *   1. the title read `.counts.broken`, a key no report carries
 *      since the broken tier's remediation (`auditCatalog` builds
 *      counts only from the tiers that occur), so the filed title
 *      rendered a literal `null` and omitted `stale-app`, the
 *      largest action tier;
 *   2. the dedup capture piped `gh issue list` into `jq` with no
 *      failure check, so a dead query read as no-open-issue and the
 *      create branch filed a duplicate tracker (the polarity rule
 *      the tested select-tracker mode carries, bypassed).
 *
 * The runbook block is the corrected form and the mechanical spec for
 * the workflow-side follow-up; this suite holds the two together in
 * both directions: the runbook cannot silently drift from the
 * corrected shape, and once a workflows-capable lane applies the
 * correction to the live step, the two files must agree line for
 * line (a runbook block that records a step the workflow no longer
 * carries is the exact record-drift spec 8's landing documented).
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is
 * why the spec block is the durable home for the corrected shape).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'mission-freshness-audit.yml',
)

/** The corrected title line as the live workflow runs it (three-tier
 * form): byte-identical in the workflow while the tier-set widening
 * is pending. The runbook block carries the WIDENED five-tier line
 * (the second folded finding on this block); see TITLE_LINE_WIDENED. */
const TITLE_LINE =
  'TITLE="Catalog freshness: stale-chart=$(jq -r \'.counts["stale-chart"] // 0\' /tmp/freshness.json) stale-app=$(jq -r \'.counts["stale-app"] // 0\' /tmp/freshness.json) unknown=$(jq -r \'.counts.unknown // 0\' /tmp/freshness.json)"'

/** The widened title line the runbook block carries (five action
 * tiers, the renderer's full vocabulary): the applying lane's target.
 * Pinned set-wise (not byte-wise, to keep the order a human reads) by
 * mission-freshness-audit-title-tier-set-drift.test.mjs; this suite
 * pins its presence in the runbook while the widening is pending. */
const TITLE_LINE_WIDENED =
  'TITLE="Catalog freshness: broken=$(jq -r \'.counts["broken"] // 0\' /tmp/freshness.json) behind-prerelease=$(jq -r \'.counts["behind-prerelease"] // 0\' /tmp/freshness.json) stale-chart=$(jq -r \'.counts["stale-chart"] // 0\' /tmp/freshness.json) stale-app=$(jq -r \'.counts["stale-app"] // 0\' /tmp/freshness.json) unknown=$(jq -r \'.counts.unknown // 0\' /tmp/freshness.json)"'

/** The corrected dedup capture: the listing exits the step on a dead query. */
const DEDUP_CAPTURE = [
  'LISTING=$(gh issue list --repo "$REPOSITORY" --state open \\',
  '            --search \'in:title "Catalog freshness:"\' --json number,title) || exit 1',
  '          EXISTING=$(printf \'%s\' "$LISTING" \\',
  '            | jq -r \'.[] | select(.title | startswith("Catalog freshness:")) | .number\' | head -n1)',
].join('\n')

describe('mission-freshness-audit spec 6 corrected YAML drift guards', () => {
  const runbook = readFileSync(RUNBOOK, 'utf8')
  const spec6 = runbook.slice(runbook.indexOf('### Spec 6:'))

  it('the runbook spec-6 YAML block carries the corrected title line', () => {
    // The pre-correction defect: .counts.broken renders the literal
    // string null on every report since the broken tier's
    // remediation, and the title omitted the stale-app tier the body
    // renders (62 of 200 missions today).
    //
    // Since the tier-set widening (the second folded finding on this
    // block), the runbook block carries the WIDENED five-tier line
    // (TITLE_LINE_WIDENED below) while the live workflow still runs
    // the three-tier form above until a workflows-capable lane
    // applies it; this arm requires the runbook to carry the widened
    // line, and the widened line must not reintroduce the null
    // defect (a tier read without `// 0`).
    expect(spec6).toContain(TITLE_LINE_WIDENED)
    expect(spec6).not.toContain(".counts.broken' /tmp/freshness.json")
    // The widened line must not coexist with the narrower corrected
    // form in the same block (one TITLE line, one truth).
    expect(spec6).not.toContain(TITLE_LINE + '\n')
  })

  it('the runbook spec-6 YAML block carries the dead-query-safe dedup capture', () => {
    // The pre-correction defect: the bare pipeline read a failed
    // gh issue list as no-open-issue and filed a duplicate tracker.
    expect(spec6).toContain(DEDUP_CAPTURE)
  })

  it('the live workflow and the runbook block agree once the correction is applied', () => {
    const workflow = readFileSync(WORKFLOW, 'utf8')
    const workflowCarriesTitle = workflow.includes(
      'stale-app=$(jq -r \'.counts["stale-app"] // 0\' /tmp/freshness.json)',
    )
    const workflowCarriesDedup = workflow.includes(
      '--json number,title) || exit 1',
    )
    if (workflowCarriesTitle !== workflowCarriesDedup) {
      // A HALF-applied correction (one line landed, the other not) is
      // the exact split this suite exists to catch: the pending
      // banner says the whole follow-up is outstanding while half of
      // it runs. Fail loudly rather than take either branch.
      throw new Error(
        'mission-freshness-audit.yml carries one corrected line but not ' +
          'the other (title: ' + workflowCarriesTitle +
          ', dedup: ' + workflowCarriesDedup +
          ') - apply both spec-6 correction lines in the same change ' +
          'and flip the runbook banner with them',
      )
    }
    if (!workflowCarriesTitle) {
      // The follow-up has not landed: the runbook banner must still
      // say so (the correction is pending on a workflows-capable
      // lane), so the pending record cannot rot silently.
      expect(spec6).toContain('CORRECTED form')
      expect(spec6).toContain('must apply')
      return
    }
    // Applied: the workflow carries the corrected (or widened) title
    // line and the dedup capture. The title line the workflow carries
    // may be either the three-tier corrected form or the five-tier
    // widened form (the widening is applied by a later workflows-lane
    // change, whose same-change runbook flip
    // mission-freshness-audit-title-tier-set-drift.test.mjs enforces);
    // whichever form runs, the workflow must carry it exactly as the
    // runbook block records it, so the record matches what runs.
    const workflowCarriesWidened = workflow.includes('behind-prerelease=$(jq')
    expect(workflow).toContain(workflowCarriesWidened ? TITLE_LINE_WIDENED : TITLE_LINE)
    expect(workflow).toContain(DEDUP_CAPTURE)
  })
})
