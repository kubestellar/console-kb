import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * spec7-pin-drift.test.mjs
 *
 * Drift guard pinning the `actions/setup-node` ref inside Prevention
 * spec 7's job YAML to the ref the target workflow file itself runs.
 *
 * The class (issue #4487): spec 7's YAML block is a live
 * to-be-applied spec - the workflow half of the pre-filled label
 * gate, waiting on a workflows-capable lane - but dependabot's pin
 * sweeps read only `.github/workflows/*.yml`. PR #4222 (2026-12-14)
 * bumped every job in `scripts-tests.yml` from `actions/setup-node`
 * v7.1.0 (`949feb2413d6458794dcd2491c4babbbce0c15c1`) to v7.2.0
 * (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`) and left the
 * runbook's copy at v7.1.0, so a lane applying the spec verbatim
 * today would land a stale action pin the next dependabot sweep
 * must re-fix - the ungated hand-maintained-copy class (#4480's
 * false citations were the same shape: runbook copies no gate
 * reads).
 *
 * Both directions are pinned:
 *
 *   1. while the job is unwired, the spec block's setup-node ref
 *      must equal the ref the jobs of the target file
 *      `.github/workflows/scripts-tests.yml` run (the file the spec
 *      names, whose jobs dependabot keeps on one pin), so the spec
 *      can never age past the file it will land in;
 *   2. once the job lands (any workflow file invoking
 *      `check-issue-labels.mjs --strict`), the spec's YAML block is
 *      the applied record and every arm here stops asserting - the
 *      landed state belongs to the spec-home drift suite's flip arms
 *      (`issue-labels-spec-home-drift.test.mjs`). The wired detector
 *      below is byte-identical to that suite's own, so the two
 *      suites cannot disagree about which state the repository is
 *      in.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes (this lane's token cannot push workflow files,
 * which is why the spec block is the durable home for the job YAML).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const WORKFLOW = join(WORKFLOWS_DIR, 'scripts-tests.yml')

const SPEC7_HEADING =
  '### Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)'

/** A `uses: actions/setup-node@<sha> # vX.Y.Z` line, either file. */
const SETUP_NODE_RE = /uses:\s*actions\/setup-node@([0-9a-f]{40})\s*#\s*(v[0-9.]+)/g

/** True when any workflow file's executed body invokes the gate. */
function workflowsInvokeGate() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes(
        'node check-issue-labels.mjs --strict',
      ),
    )
}

/** The `<sha> # vX.Y.Z` pairs a text carries. */
function setupNodePins(text) {
  return [...text.matchAll(SETUP_NODE_RE)].map((m) => `${m[1]} # ${m[2]}`)
}

describe('spec 7 job YAML setup-node pin drift guards', () => {
  const runbook = readFileSync(RUNBOOK, 'utf8')
  const specStart = runbook.indexOf(SPEC7_HEADING)
  // The spec runs to the next "### Spec" heading (or the file's end):
  // an EOF slice would let a later spec's content answer for this
  // one (the flip-arm slice defect fixed alongside this suite in
  // issue-labels-spec-home-drift.test.mjs).
  const nextHeading = runbook.indexOf('\n### Spec ', specStart + 1)
  const spec7 = runbook.slice(
    specStart,
    nextHeading === -1 ? undefined : nextHeading,
  )
  const wired = workflowsInvokeGate()

  it('the runbook still carries spec 7 with its YAML block (the suite reads a live section)', () => {
    // If the heading moved or the section retired, the needles below
    // would read prose that no longer exists; fail loudly rather
    // than pass silently on an empty slice.
    expect(specStart).toBeGreaterThan(-1)
    expect(spec7).toContain('```yaml')
    expect(spec7).toContain('node check-issue-labels.mjs --strict')
    expect(spec7).toContain('name: scripts/ pre-filled label gate')
  })

  it('the spec block carries exactly one setup-node ref (a one-job runtime pin)', () => {
    expect(setupNodePins(spec7)).toHaveLength(1)
  })

  it("the spec block's setup-node ref equals the one the target workflow's jobs run", () => {
    // The guard itself: dependabot bumps the workflow file, not the
    // runbook, so this is the seam where a future sweep (or a future
    // verbatim application of an aged spec) becomes visible. The
    // sibling evidence is every job in scripts-tests.yml - PR #4222's
    // sweep kept them on one pin - and the spec's own note names the
    // exec-sites-ledger job as the placement sibling whose runtime
    // pin it mirrors.
    if (wired) {
      // Landed: the applied workflow is dependabot's to sweep and
      // the spec-home suite's flip arms own the landed record; this
      // suite asserts nothing past its boundary.
      return
    }
    const workflowPins = setupNodePins(readFileSync(WORKFLOW, 'utf8'))
    expect(workflowPins.length).toBeGreaterThan(0)
    // A split file (some jobs on one pin, some on another) leaves
    // "the ref the file's jobs run" ambiguous; fail loudly so a
    // reviewer sees the split named, not absorbed.
    expect(new Set(workflowPins).size).toBe(1)
    expect(setupNodePins(spec7)[0]).toBe(workflowPins[0])
  })
})
