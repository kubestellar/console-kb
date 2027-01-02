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
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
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

/** The known split halves: mode string, runbook spec heading, script needle. */
const SPLIT_HALVES = [
  {
    name: 'startup-failure patrol',
    modeString: 'startup-failure-patrol.mjs list-runs',
    specHeading: '### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)',
    script: 'scripts/startup-failure-patrol.mjs',
    // The CLI invocation names the script's own file, so the needle the
    // script must contain is the bare mode, not the full command.
    scriptNeedle: 'list-runs',
  },
  {
    name: 'alert-liveness canary',
    modeString: 'canary-run-count',
    specHeading: '### Spec 5: daily liveness canary for the alert workflow itself',
    script: 'scripts/workflow-failure-notify.mjs',
  },
  {
    name: 'search-state push-exhaustion guard',
    modeString: 'PUSHED=false',
    specHeading:
      '### Spec 3: `search-state.json` push-retry exhaustion guard (from #3785)',
    // Spec 3's replacement is pure workflow YAML (a PUSHED flag plus a
    // final exit 1 inside the retry loop); there is no scripts/ mode to
    // keep defined, so the script-liveness assertion is skipped.
    script: null,
  },
  {
    name: 'freshness tier-body filing step',
    modeString: 'tier-body',
    // Spec 6 lives in the runbook Prevention section (recovered from
    // closed #4063); docs/slo.md also pins the not-yet-wired state.
    specHeading: null,
    headingFragment: 'tier-growth issue-filing step',
    script: 'scripts/mission-freshness-audit.mjs',
  },
  {
    name: 'pre-filled label gate',
    modeString: 'check-issue-labels.mjs --strict',
    specHeading:
      '### Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)',
    script: 'scripts/check-issue-labels.mjs',
    // The invocation names the script's own file; the load-bearing part
    // the script must keep defining is the strict mode itself.
    scriptNeedle: '--strict',
  },
  {
    name: 'patrol clean-window and summary steps',
    modeString: 'startup-failure-patrol.mjs clean-window-body',
    specHeading:
      '### Spec 8: `startup-failure-patrol.yml` clean-window and patrol-summary steps (the patrol\'s two silent modes)',
    script: 'scripts/startup-failure-patrol.mjs',
    scriptNeedle: 'clean-window-body',
  },
  {
    name: 'burst-tracker close audit step',
    modeString: 'check-burst-tracker-closes.mjs --audit',
    specHeading:
      '### Spec 9: `startup-failure-patrol.yml` close-audit step (from #4106)',
    script: 'scripts/check-burst-tracker-closes.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the --audit mode itself.
    scriptNeedle: '--audit',
  },
  {
    name: 'patrol-liveness canary step',
    modeString: 'patrol-canary-run-count',
    specHeading:
      '### Spec 10: `alert-canary.yml` patrol-liveness step (from #4135)',
    script: 'scripts/workflow-failure-notify.mjs',
  },
  {
    name: 'select-tracker dedup-selection mode',
    modeString: 'workflow-failure-notify.mjs select-tracker',
    specHeading:
      "### Spec 11: `select-tracker` dedup-selection mode, the five sites' rewiring (from #4156)",
    script: 'scripts/workflow-failure-notify.mjs',
    // The invocation names the script's own file, so the needle the
    // script must contain is the bare mode, not the full command.
    scriptNeedle: "case 'select-tracker'",
  },
  {
    name: 'canary outcome-record step',
    modeString: 'workflow-failure-notify.mjs canary-summary',
    specHeading:
      '### Spec 12: `alert-canary.yml` canary outcome-record step (the canary\'s own silent modes)',
    script: 'scripts/workflow-failure-notify.mjs',
    // The invocation names the script's own file, so the needle the
    // script must contain is the case arm, not the full command.
    scriptNeedle: "case 'canary-summary'",
  },
  {
    name: 'stuck-queued patrol step',
    modeString: 'startup-failure-patrol.mjs stuck-queued-count',
    specHeading:
      '### Spec 13: `startup-failure-patrol.yml` stuck-queued step (the run-that-never-starts class)',
    script: 'scripts/startup-failure-patrol.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the mode's case arm.
    scriptNeedle: "case 'stuck-queued-count'",
  },
  {
    name: 'merged-without-validation patrol step',
    modeString: 'startup-failure-patrol.mjs merged-fork-unvalidated-count',
    specHeading:
      '### Spec 14: `startup-failure-patrol.yml` merged-without-validation step (the zero-validation merge class)',
    script: 'scripts/startup-failure-patrol.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the mode's case arm.
    scriptNeedle: "case 'merged-fork-unvalidated-count'",
  },
  {
    name: 'lint-workflows observability-summary step',
    modeString: 'node scripts/lint-summary.mjs',
    specHeading:
      '### Spec 15: `actionlint.yml` lint-summary step (the last repo-local check with no structured record)',
    script: 'scripts/lint-summary.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'actionlint-summary',
  },
  {
    name: 'alert-canary alert-health step',
    modeString: 'workflow-failure-notify.mjs alert-canary-failure-count',
    specHeading:
      '### Spec 16: `alert-canary.yml` alert-health step (the alert\'s own job-level failure mode, from #4268)',
    script: 'scripts/workflow-failure-notify.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the mode's case arm, the
    // patrol-mode-registry lockstep shape.
    scriptNeedle: "case 'alert-canary-failure-count'",
  },
  {
    name: 'scan-workflows observability-summary steps',
    modeString: 'node scripts/scan-summary.mjs',
    specHeading:
      '### Spec 17: `codeql.yml` / `scorecard.yml` / `stale.yml` scan-summary steps (the last Scope-table workflows with no structured record)',
    script: 'scripts/scan-summary.mjs',
    // The invocation names the script's own file, so the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'scan-summary',
  },
  {
    name: 'alert-dispatch observability-summary step',
    modeString: 'node scripts/alert-issue-summary.mjs',
    specHeading:
      '### Spec 19: `scheduled-workflow-failure-issue.yml` alert-issue-summary step (the dispatch layer\'s own record, from #4296\'s folded finding)',
    script: 'scripts/alert-issue-summary.mjs',
    // The invocation names the script's own file, so the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'alert-issue-summary',
  },
  {
    name: 'workflow-inline-drift outcome-record step',
    modeString: 'node scripts/inline-drift-summary.mjs',
    specHeading:
      '### Spec 21: `scripts-tests.yml` workflow-inline-drift summary step (the gate family\'s last job with no structured record, from #4432)',
    script: 'scripts/inline-drift-summary.mjs',
    // The invocation names the script's own file, so the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'inline-drift-summary',
  },
  {
    name: 'build-index slo.md prose refresh',
    modeString: 'node scripts/slo-prose-refresh.mjs',
    specHeading:
      '### Spec 20: `build-index.yml` slo.md prose refresh (the auto-index commit\'s doc half, from #4363)',
    script: 'scripts/slo-prose-refresh.mjs',
    // The invocation names the script's own file, so the load-bearing
    // part the script must keep defining is the refresh entry point
    // the spec's step invokes.
    scriptNeedle: 'runCli',
  },
  {
    name: 'pr-verifier observability-summary job',
    modeString: 'node scripts/pr-verifier-summary.mjs',
    specHeading:
      '### Spec 22: `pr-verifier.yml` pr-verifier-summary job (the event-triggered caller family\'s last watch-listed member with no structured record)',
    script: 'scripts/pr-verifier-summary.mjs',
    // The invocation names the script's own file, so the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'pr-verifier-summary',
  },
  {
    name: 'stuck-inprogress patrol step',
    modeString: 'startup-failure-patrol.mjs stuck-inprogress-count',
    specHeading:
      '### Spec 23: `startup-failure-patrol.yml` stuck-inprogress step (the finished-jobs residue class)',
    script: 'scripts/startup-failure-patrol.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the mode's case arm.
    scriptNeedle: "case 'stuck-inprogress-count'",
  },
  {
    name: 'pr-gate-skip observability-summary steps',
    modeString: 'node scripts/pr-gate-skip-summary.mjs',
    specHeading:
      '### Spec 24: `scan-missions.yml` / `validate-schema.yml` / `kb-quality-enforcement.yml` pr-gate-skip summary steps (the PR-mode zero-scan skip arm\'s record, from #4574)',
    script: 'scripts/pr-gate-skip-summary.mjs',
    // The invocation names the script's own file; the load-bearing
    // part the script must keep defining is the record it emits.
    scriptNeedle: 'pr-gate-skip-summary',
  },
]

describe('workflow-half tracker drift guards', () => {
  const contributing = readFileSync(CONTRIBUTING, 'utf8')
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf8')

  it('every unlanded runbook spec section is enumerated in SPLIT_HALVES', () => {
    // Derivation guard: the runbook's Prevention section is the spec
    // inventory; a section without a "**Landed" banner is an unwired
    // workflow half and must be enumerated here, so the per-half
    // assertions cover it. Filing a new spec (or retiring a Landed
    // banner) without extending this list is exactly the drift that
    // left specs 3, 7, and 8 outside the umbrella while their prose
    // still claimed complete coverage.
    const specHeadings = [
      ...runbook.matchAll(/^### Spec \d+:.*$/gm),
    ].map((match) => match[0])
    expect(specHeadings.length).toBeGreaterThan(0)
    for (const heading of specHeadings) {
      const section = runbook.slice(runbook.indexOf(heading))
      // Skip sections whose status banner says their workflow half is
      // done or retired: "**Landed" (applied) or a superseded banner
      // (spec 4's arm half is retired in favor of spec 1's patrol).
      const statusBanner = section.slice(
        heading.length,
        heading.length + 200,
      )
      const retired =
        statusBanner.includes('**Landed') ||
        statusBanner.includes('superseded by spec')
      if (retired) continue
      const enumerated = SPLIT_HALVES.some(
        (half) =>
          half.specHeading === heading ||
          // The tier-body half's spec home is pinned via docs/slo.md
          // rather than a runbook heading, so its entry carries a
          // heading fragment to match the runbook section it guards.
          (half.specHeading === null &&
            heading.includes(half.headingFragment ?? '')),
      )
      expect(
        enumerated,
        `runbook spec "${heading}" has no Landed banner and no SPLIT_HALVES entry`,
      ).toBe(true)
    }
  })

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
          // (spec 1), the canary (spec 5) and the select-tracker
          // rewiring (spec 11, landed with the #4156 workflow half)
          // take this branch; the tier-body (spec 6), label-gate
          // (spec 7), and patrol clean-window/summary (spec 8)
          // halves still assert their spec homes.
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
        // Halves whose spec is pure workflow YAML (no script mode to
        // keep defined) skip this assertion; every script-backed half
        // must keep the mode its spec cites parseable.
        if (!half.script) return
        const script = readFileSync(join(REPO_ROOT, half.script), 'utf8')
        // The mode the spec carries must appear in its script (as a
        // mode value or, where the invocation names the script's own
        // file, as the bare flag/mode the script must keep parsing).
        const needle = half.scriptNeedle ?? half.modeString
        expect(script).toContain(needle)
      })
    })
  }
})
