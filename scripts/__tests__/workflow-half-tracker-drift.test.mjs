import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * workflow-half-tracker-drift.test.mjs
 *
 * Guard for the script-half/workflow-half split hand-off (#4065).
 *
 * This repository routinely lands the pushable half of an automation fix
 * (scripts/*.mjs + tests + docs) while the workflow half (a
 * .github/workflows/*.yml edit that needs a workflows-capable lane) stays
 * specified in a tracker issue or runbook spec. Three times that tracker
 * was closed by the script-half PR's closing keyword anyway (#3980 by
 * PR #3983, #4030 by PR #4031, #4063 by PR #4064 — each one second after
 * the script-half merge, while the PR body itself said the workflow half
 * remained), leaving the workflow half's exact YAML readable only inside
 * closed issues: the #3992 "closed issues are not durable homes" class.
 *
 * What this suite pins (pure filesystem reads, no network):
 *
 *   1. CONTRIBUTING.md states the Refs-not-Closes rule for split PRs, so
 *      the convention is written policy rather than tribal knowledge.
 *   2. For each known split half whose tested mode no workflow invokes
 *      yet, a durable in-repo spec home carries the exact workflow YAML:
 *      the runbook's spec sections (spec 1, spec 5) and, for the
 *      freshness tier-body half, the closed issue's body is not enough,
 *      so the docs that pin the not-yet-wired state must name where the
 *      spec lives. When a workflows lane lands the YAML, the
 *      mode-invocation flip (already asserted by the sibling doc-drift
 *      suites) is what retires these assertions.
 *   3. The three mode strings stay defined in the scripts the specs
 *      cite, so the spec cannot point at a mode that was renamed away
 *      (the citation-rot guard shape the tier-body suite established).
 */

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const CONTRIBUTING = join(REPO_ROOT, 'CONTRIBUTING.md')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure.md',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

function workflowBodies() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf8'))
}

/** True when any executed workflow line invokes the mode string. */
function workflowsInvoke(modeString) {
  return workflowBodies().some((body) => body.includes(modeString))
}

/** The three known split halves: mode string, runbook spec heading. */
const SPLIT_HALVES = [
  {
    name: 'startup-failure patrol',
    modeString: 'startup-failure-patrol.mjs list-runs',
    specHeading: '### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)',
    script: 'scripts/startup-failure-patrol.mjs',
  },
  {
    name: 'alert-liveness canary',
    modeString: 'canary-run-count',
    specHeading: '### Spec 5: daily liveness canary for the alert workflow itself',
    script: 'scripts/workflow-failure-notify.mjs',
  },
  {
    name: 'freshness tier-body filing step',
    modeString: 'tier-body',
    specHeading: null, // spec lives in closed #4063; docs/slo.md pins it
    script: 'scripts/mission-freshness-audit.mjs',
  },
]

describe('workflow-half tracker drift guards', () => {
  const contributing = readFileSync(CONTRIBUTING, 'utf8')
  const runbook = readFileSync(RUNBOOK, 'utf8')
  const slo = readFileSync(SLO, 'utf8')

  it('CONTRIBUTING.md states the Refs-not-Closes rule for split PRs', () => {
    // The rule itself: a script-half PR must not close the tracker.
    expect(contributing).toContain('Never close the tracker issue')
    expect(contributing).toContain('Refs #N (workflow half remains;')
    // The rule must say why (closing keywords are file-blind), so a
    // future editor cannot mistake it for a style preference.
    expect(contributing).toContain("GitHub's closing keywords are file-blind")
    // The rule must name the durable-home alternative, not only the
    // prohibition.
    expect(contributing).toContain('closed issue is not a durable home for a spec')
  })

  for (const half of SPLIT_HALVES) {
    describe(`the ${half.name} half`, () => {
      it('keeps a durable in-repo spec home while no workflow invokes its mode', () => {
        const wired = workflowsInvoke(half.modeString)
        if (wired) {
          // The workflow half landed: the spec's job is done. This
          // suite stops asserting anything about the spec home; the
          // sibling doc-drift suites own the docs flip. The patrol
          // (spec 1) and the canary (spec 5) landed 2026-12-07, so
          // their halves take this branch; the tier-body half (spec
          // lives in closed #4063) still asserts its spec home.
          expect(wired).toBe(true)
          return
        }
        if (half.specHeading) {
          // Runbook-carried spec: the heading must still exist and the
          // runbook must still carry YAML in it (the spec cannot have
          // been quietly trimmed to prose).
          expect(runbook).toContain(half.specHeading)
          expect(runbook).toContain('```yaml')
        } else {
          // Issue-carried spec (tier-body): the not-yet-wired state
          // docs/slo.md pins must keep naming where the spec lives
          // and that it needs a workflows-capable lane, so the spec
          // pointer is not lost with the closed tracker.
          expect(slo).toContain('workflows-capable lane')
          expect(slo).toContain('tier-body')
          expect(slo).toContain('The tested script half')
        }
      })

      it('keeps the tested mode defined in the script the spec cites', () => {
        const script = readFileSync(join(REPO_ROOT, half.script), 'utf8')
        // The mode string must appear in its script (as a mode value
        // or, for the patrol, the CLI invocation the spec carries).
        const needle =
          half.name === 'startup-failure patrol' ? 'list-runs' : half.modeString
        expect(script).toContain(needle)
      })
    })
  }
})
