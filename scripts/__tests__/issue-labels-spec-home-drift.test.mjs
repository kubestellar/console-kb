import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * issue-labels-spec-home-drift.test.mjs
 *
 * Drift guards for the pre-filled label-gate job's in-repo spec home
 * (runbook "Prevention" spec 7).
 *
 * The gate is the fourth script-half/workflow-half split: the offline
 * gate landed as `scripts/check-issue-labels.mjs` (PR #4056, issue
 * #4055), but the `scripts-tests.yml` job that would run it in CI
 * lives in `.github/workflows/` and needs a workflows-capable lane.
 * Until that lane lands it, the exact job YAML must stay readable in
 * a durable in-repo home: the runbook's "Prevention (specs tracked,
 * not implemented by this runbook)" section, spec 7 - the same
 * recovery #4067 performed for specs 1 and 5 and the tier-body
 * filing step's spec 6 after the #4065 closing-keyword drift. The
 * label gate predates the convention by one day (its script-half PR
 * #4056 closed tracker #4055, whose body carried the only copy of
 * the job YAML), which is why #4081 files this as the missed
 * instance and this suite is its recovery.
 *
 * Both directions are pinned, the alert-canary doc-drift shape:
 *
 *   1. while no executed line of any `.github/workflows/*.yml`
 *      invokes the gate, the runbook must carry spec 7 with its YAML
 *      block and the gate's script must still define `--strict`
 *      (the invocation the spec carries must stay real);
 *   2. once a wiring job lands (any workflow file invoking
 *      `check-issue-labels.mjs`), these assertions flip in the same
 *      change: the spec home's job is done, so the suite stops
 *      requiring the spec-7 wording and instead requires the landed
 *      banner shape specs 1, 5, and 6 carry.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is why
 * the spec home exists at all).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'check-issue-labels.mjs')

/** The spec-7 heading text, the identity of the spec home. */
const SPEC7_HEADING =
  '### Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)'

/** True when any workflow file's executed body invokes the gate script. */
function workflowsInvokeGate() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes(
        'node check-issue-labels.mjs --strict',
      ),
    )
}

describe('issue-labels gate wiring spec home (runbook spec 7) drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const wired = workflowsInvokeGate()

  it('the runbook carries spec 7 with its YAML block while the gate job is unwired', () => {
    if (wired) return
    // The heading names the workflow, the gate and both origin issues,
    // so the spec is discoverable from the runbook's Prevention index
    // by any of the search terms an applier would use.
    expect(runbook).toContain(SPEC7_HEADING)
    // The spec must carry the exact job YAML (the ```yaml fence), not
    // only prose: the applier standard is "mechanical, no archaeology"
    // (the Prevention section's own preamble).
    const spec7 = runbook.slice(runbook.indexOf(SPEC7_HEADING))
    expect(spec7).toContain('```yaml')
    expect(spec7).toContain('node check-issue-labels.mjs --strict')
    // The job-name line the YAML defines, so a landed job with a
    // different name than the spec's is visible in review.
    expect(spec7).toContain('name: scripts/ pre-filled label gate')
    // The spec must name the interim enforcement (the real-tree arm
    // under npm test), so a reader can tell the gate is not fully
    // unenforced while unwired.
    expect(spec7).toContain('npm test')
  })

  it('the gate script the spec cites still defines the strict invocation', () => {
    // The invocation the spec carries must stay real: the script must
    // still exist and still parse --strict (the seam its behavior
    // suite drives). A renamed flag or a moved script must fail here
    // in the same PR, not rot silently inside the spec text.
    const script = readFileSync(SCRIPT, 'utf8')
    expect(script).toContain('--strict')
    expect(script).toContain('issue-labels-summary')
  })

  it('the spec names the #4055 drift-class origin so the recovery is auditable', () => {
    if (wired) return
    const spec7 = runbook.slice(runbook.indexOf(SPEC7_HEADING))
    // The closed-issue origin and the convention that superseded it:
    // without these, a future reader cannot tell why the spec lives in
    // the runbook rather than an open tracker.
    expect(spec7).toContain('#4055')
    expect(spec7).toContain('#4056')
    expect(spec7).toContain('closed issue is not a durable home')
  })

  it('flips to the landed banner when a workflow invokes the gate', () => {
    if (!wired) {
      // The flip-guard companion: while unwired, the landed banner must
      // NOT be present (a spec marked landed while no workflow invokes
      // the gate is the exact drift this suite exists to catch).
      expect(
        runbook,
      ).not.toContain(
        'Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)\n\n**Landed',
      )
      return
    }
    // Wired: spec 7 must have been marked landed in the same change
    // (the banner shape specs 1, 5, and 6 carry), and at least one
    // workflow file must carry the invocation. The slice is bounded
    // at the next "### Spec" heading: an EOF slice let spec 8's own
    // Landed banner answer for spec 7's, so a landing that wired the
    // job but missed this section's banner flip passed CI (the
    // one-word-boundary drift found with the spec7-pin suite's
    // simulated-landing probe, issue #4487).
    const spec7Start = runbook.indexOf(SPEC7_HEADING)
    const nextHeading = runbook.indexOf('\n### Spec ', spec7Start + 1)
    const spec7 = runbook.slice(
      spec7Start,
      nextHeading === -1 ? undefined : nextHeading,
    )
    expect(spec7).toContain('**Landed')
  })
})
