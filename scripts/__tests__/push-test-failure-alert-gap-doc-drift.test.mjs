/**
 * Documentation-drift invariants for the push-triggered
 * `Fuzzing`/`Scripts Tests` alert blind spot documented in
 * runbooks/incident-response-scheduled-workflow-failure.md's
 * "push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert"
 * incident class.
 *
 * The incident class makes four verifiable claims about files in this
 * repository:
 *
 *   1. The alert (scheduled-workflow-failure-issue.yml) gates its
 *      failure arm on `event == 'schedule'` or the name-based
 *      `Build Mission Index` case, so a push-triggered failure of
 *      `Fuzzing` or `Scripts Tests` files no issue. Both test workflows
 *      run `on: push` to master with no `paths:` filter (fuzz.yml,
 *      scripts-tests.yml), which is what makes the gap reachable at all.
 *   2. The false-red half is fixed in code: the orphan-index invariant in
 *      runbook-catalog-invariants.test.mjs classifies "every orphan is a
 *      file a fresh rebuild of the same tree indexes" as the known
 *      merge-race (logged, passed) instead of failing. The runbook must
 *      keep describing this discriminator while the code keeps providing
 *      it - if either half changes, this test forces the pairing.
 *   3. The alert-coverage half is a `.github/workflows/**` change whose
 *      spec lives in the runbook's "Prevention (specs tracked, not
 *      implemented)" section (spec 2), not in a closed issue.
 *   4. docs/slo.md's follow-up section records the third blind spot with
 *      the same shape as the first two (finding, evidence, fixed half,
 *      spec-carrier pointer).
 *
 * The eleven verified silent instances (2026-11-08 through 2026-12-04)
 * were diagnosed from GitHub's Actions API; the facts about this
 * repository's own files are the part that can silently rot, so they are
 * pinned here. Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure.md')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const ALERT_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'scheduled-workflow-failure-issue.yml')
const FUZZ_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'fuzz.yml')
const SCRIPTS_TESTS_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'scripts-tests.yml')
const INVARIANTS_TEST = join(
  REPO_ROOT, 'scripts', '__tests__', 'runbook-catalog-invariants.test.mjs',
)
const BUILD_INDEX = join(REPO_ROOT, 'scripts', 'build-index.mjs')

describe('push-triggered test-failure alert-gap runbook drift guards', () => {
  const runbook = readFileSync(RUNBOOK, 'utf-8')

  it('documents the incident class with its evidence table', () => {
    expect(runbook).toContain(
      '## Incident class: push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert (the merge-race red flash)',
    )
    // Worked examples from the verified instances: the 2026-12-04 19:38Z
    // instance (run + merge SHA) and the November recurrence that bounds
    // the class's history.
    expect(runbook).toContain('47410367160')
    expect(runbook).toContain('9005acb')
    expect(runbook).toContain('2026-11-08 01:50')
  })

  it('keeps the "alert cannot see push failures" claim true: the gate and both workflows still have the shape the docs describe', () => {
    // The incident class rests on a three-part shape: (a) the alert's
    // failure arm is gated on schedule-or-Build-Mission-Index, (b) both
    // test workflows run on push to master, (c) neither carries a
    // `paths:` filter that would exclude mission merges. If any leg
    // changes, the docs' "cannot see" claim is stale - either the gap
    // closed (update the docs to claim coverage) or it moved shape.
    const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
    expect(alert).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(alert).toContain("github.event.workflow_run.event == 'schedule'")
    expect(alert).toContain("github.event.workflow_run.name == 'Build Mission Index'")
    // A push-arm for the test workflows would mean spec 2 landed; the
    // docs must be updated in the same change, and this assertion is
    // what forces that pairing.
    expect(alert).not.toContain(
      "github.event.workflow_run.name == 'Scripts Tests'",
    )

    for (const wf of [FUZZ_WORKFLOW, SCRIPTS_TESTS_WORKFLOW]) {
      const body = readFileSync(wf, 'utf-8')
      // `on.push.branches: ["master"]` at the top level of the trigger
      // block, in either order relative to pull_request.
      const pushBlock = /^  push:\n    branches: \["master"\]|^  push:\n    branches: \[master\]/m
      expect(pushBlock.test(body), `${wf} no longer runs on push to master`).toBe(true)
      // A `paths:` filter on the push trigger would make mission merges
      // stop triggering these workflows - the race would vanish and the
      // runbook's premise with it.
      expect(
        /push:\n\s+branches:[^\n]*\n\s+paths:/.test(body),
        `${wf} gained a paths: filter on its push trigger - the incident class no longer applies as documented`,
      ).toBe(false)
    }
  })

  it('keeps the false-red fix and its description paired: the discriminator exists in code and the runbook names it', () => {
    const invariants = readFileSync(INVARIANTS_TEST, 'utf-8')
    expect(invariants).toContain('classifyOrphans')
    expect(invariants).toContain('[orphan-index race]')
    // The read-only rebuild the discriminator uses is exported from
    // build-index.mjs; if that export is renamed or removed, the
    // discriminator breaks silently.
    const buildIndexSrc = readFileSync(BUILD_INDEX, 'utf-8')
    expect(buildIndexSrc).toContain('export async function computeIndex')
    // The runbook must keep describing the discriminator (the "Fixed"
    // paragraph), not regress to presenting the red flash as unfixed.
    expect(runbook).toContain('distinguishes the race from real staleness')
    expect(runbook).toContain('`[orphan-index race]`')
  })

  it('carries the alert-coverage spec in the runbook, named by its event-scoped shape', () => {
    // Spec 2 (extended) is the workflow-file half's durable home; the
    // event-scoped gate text is what distinguishes it from the original
    // #3980 shape (bare name arm, pull_request noise flagged as open).
    expect(runbook).toContain(
      "github.event.workflow_run.event == 'push' &&",
    )
    expect(runbook).toContain(
      "github.event.workflow_run.name == 'Scripts Tests'",
    )
    const readme = readFileSync(join(REPO_ROOT, 'runbooks', 'README.md'), 'utf-8')
    // The README index row must name the incident class and both halves.
    expect(readme).toContain('merge-race red flashes')
    expect(readme).toContain('race discriminator')
    expect(readme).toContain('spec 2')
  })

  it('records the third alert blind spot in docs/slo.md follow-up section', () => {
    const slo = readFileSync(SLO, 'utf-8')
    expect(slo).toContain('A third alert blind spot was confirmed on 2026-12-04')
    // The fixed half and the spec-carrier pointer must both stay.
    expect(slo).toContain('Eleven such silent red')
    expect(slo).toContain('classifies "every orphan is a file the rebuild indexes')
    expect(slo).toContain('this lane\'s token cannot\npush workflow files')
  })
})
