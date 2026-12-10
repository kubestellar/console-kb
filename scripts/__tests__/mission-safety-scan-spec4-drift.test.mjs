import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * mission-safety-scan-spec4-drift.test.mjs
 *
 * Drift guards for Prevention spec 4 (`mission-safety-scan.yml`
 * `startup_failure` arm, from #3774) in
 * runbooks/incident-response-scheduled-workflow-failure/ (split #4145) — issue
 * #4070.
 *
 * Spec 4 was written before the 2026-12-04 verification (in #3980's
 * window, against #3972's identical arm) that GitHub never dispatches
 * a `workflow_run`-triggered run for a source run that failed at
 * startup: the arm's condition is never evaluated against a
 * `startup_failure` payload, so the arm the spec taught an applier to
 * add is dead logic. The patrol (spec 1) landed 2026-12-07 as the
 * working `startup_failure` detector, but it scopes to
 * `pull_request_target` runs only (`PATROL_EVENT` in
 * scripts/lib/startup-failure-patrol.mjs), so `mission-safety-scan.yml`
 * — a `pull_request`-only gate — is still outside every automated
 * detector, exactly as the spec's gap record says.
 *
 * The spec was also stale against the alert's real watch list: its
 * YAML block showed a 10-entry list ending at "Build Mission Index",
 * while the live `scheduled-workflow-failure-issue.yml` list has 16
 * entries (specs 1/2/5 and #3972's arm added six more). A mechanical
 * applier splicing the spec's block over the live one would delete six
 * watch-list entries and break scheduled-fleet-inventory-drift's
 * every-scheduled-workflow-is-watched assertion mid-apply.
 *
 * These tests pin the refreshed state, both directions:
 *
 *   1. the spec must not present the `startup_failure` arm as the fix
 *      (its supersession by the patrol must be stated in the spec
 *      itself, not only in the runbook-wide caveat below it);
 *   2. the spec's watch-list YAML block must match the alert's real
 *      watch list entry-for-entry, plus the "Mission Safety Scan"
 *      entry the spec adds;
 *   3. docs/slo.md's genuinely-uncovered paragraph must carry the
 *      dead-arm note rather than teaching the arm as "the correct
 *      signal".
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is why
 * the spec home exists at all).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const ALERT_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'scheduled-workflow-failure-issue.yml',
)

/** The spec-4 heading text, the identity of the spec home. */
const SPEC4_HEADING =
  '### Spec 4: `mission-safety-scan.yml` `startup_failure` arm (from #3774)'

/** Reads the alert's on.workflow_run.workflows list entries (quoted names). */
function alertWatchList() {
  const alertText = readFileSync(ALERT_WORKFLOW, 'utf-8')
  const m = alertText.match(
    /^  workflow_run:\s*\n((?:\s+workflows:\s*\n)?(?:\s+-\s+"[^"]+"\s*\n)+)/m,
  )
  if (!m) return null
  return [...m[1].matchAll(/^\s+-\s+"([^"]+)"\s*$/gm)].map((x) => x[1])
}

/** The watch-list names the spec's YAML block carries (quoted entries). */
function spec4WatchList(spec4Text) {
  return [...spec4Text.matchAll(/^\s+-\s+"([^"]+)"\s*$/gm)].map((x) => x[1])
}

describe('mission-safety-scan spec 4 (runbook) drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf8')
  const watched = alertWatchList()

  const spec4Start = runbook.indexOf(SPEC4_HEADING)
  // The spec runs to the next ### heading (spec 5's) or the next ##
  // heading, whichever comes first.
  const afterStart = runbook.slice(spec4Start + SPEC4_HEADING.length)
  const nextHeading = afterStart.search(/^#{2,3} /m)
  const spec4 =
    spec4Start === -1
      ? ''
      : runbook.slice(
          spec4Start,
          spec4Start + SPEC4_HEADING.length + (nextHeading === -1 ? undefined : nextHeading),
        )

  it('the runbook carries the spec 4 heading', () => {
    expect(spec4Start, 'spec 4 must keep its heading; rename it in the same change as every doc that cites "spec 4"').toBeGreaterThan(-1)
  })

  it('the spec states the arm half is superseded by the patrol, not pending', () => {
    // The arm text below the supersession note is the historical
    // record; the note itself is what an applier reads first. Without
    // it, the spec teaches adding dead logic (the #3972 verification:
    // 81 alert runs, all skipped, zero issues, against 22
    // startup_failure completions).
    expect(spec4).toContain('superseded by spec 1')
    // And the pre-refresh phrasing must not return: the spec must not
    // open with an instruction to make two edits whose second is the
    // dead arm, presented as the fix.
    expect(
      spec4.match(/^Two\s*edits in/m),
      'spec 4 must not teach the startup_failure arm as a live edit; GitHub never dispatches workflow_run for a startup_failure source (#4070)',
    ).toBe(null)
  })

  it('the spec names the patrol-scoped boundary (pull_request_target only)', () => {
    // The honest coverage statement: the landed patrol scopes to
    // pull_request_target runs (PATROL_EVENT in
    // scripts/lib/startup-failure-patrol.mjs), so this PR-only gate
    // stays outside it. An applier deciding between extending the
    // patrol and accepting manual detection needs this fact in the
    // spec, not only in the runbook's burst-class section.
    expect(spec4).toContain('PATROL_EVENT')
    expect(spec4).toContain('pull_request_target')
  })

  it('the Detection fallback loop names mission-safety-scan.yml, as the supersession note claims', () => {
    // The supersession note says startup failures of this gate remain
    // "manually detected via this runbook's Detection section (the
    // fallback history-check loop includes it)". That parenthetical is
    // the coverage claim for the one workflow no automated detector
    // sees: if the loop drops the entry, the claim is false and an
    // operator following the runbook verifies nothing. The
    // scheduled-fleet-inventory suite cannot catch this (its loop
    // assertion covers scheduled workflows only; this gate is
    // on: pull_request), so this suite owns the pin. Asserted against
    // the loop's own fenced block so a mention elsewhere in the
    // runbook cannot satisfy it.
    const detection = runbook.slice(
      runbook.indexOf('## Detection'),
      runbook.indexOf('## Immediate mitigation'),
    )
    const loop = detection.slice(
      detection.indexOf('for wf in'),
      detection.indexOf('; do'),
    )
    expect(loop, 'the Detection section must carry its for wf in loop').toContain('for wf in')
    expect(
      loop,
      'the Detection fallback loop must name mission-safety-scan.yml — the spec 4 supersession note claims "(the fallback history-check loop includes it)" and this gate is outside every automated detector (#4073)',
    ).toContain('mission-safety-scan.yml')
    // Both directions: the claim must stay beside the loop it names,
    // so a future edit cannot move the parenthetical onto some other
    // check while the loop keeps the entry by accident.
    expect(
      spec4,
      'the spec 4 supersession note must keep saying the fallback history-check loop includes mission-safety-scan.yml (that claim is what this suite pins to the loop)',
    ).toContain('the fallback\nhistory-check loop includes it')
  })

  it('the spec watch-list YAML block matches the live alert list plus its own addition', () => {
    // Entry-for-entry: the spec's block must be exactly the live list
    // with "Mission Safety Scan" appended. A stale block (the
    // pre-refresh 10-entry shape) splices over six live entries and
    // breaks scheduled-fleet-inventory-drift mid-apply.
    expect(watched, 'the alert watch list must parse').not.toBeNull()
    const specList = spec4WatchList(spec4)
    expect(specList.length, 'the spec must carry a watch-list YAML block').toBeGreaterThan(0)
    const expected = [...watched, 'Mission Safety Scan']
    expect(
      specList,
      `the spec watch-list block must match the live alert list plus "Mission Safety Scan" — live list is ${watched.length} entries; a splice that removes live entries breaks scheduled-fleet-inventory-drift`,
    ).toEqual(expected)
  })

  it('docs/slo.md keeps the dead-arm note beside the correct-signal sentence', () => {
    // The genuinely-uncovered paragraph may still explain why a
    // startup_failure-conclusion signal is the right discriminator for
    // this gate; what it must not do is teach that signal as an arm
    // an applier can add. The note pairs the two.
    const para = slo
      .split('\n')
      .slice(0, slo.split('\n').findIndex((l) => l.includes('stale.yml` (daily,')))
    const uncovered = slo.slice(
      slo.indexOf('One workflow remains genuinely uncovered'),
      slo.indexOf('`stale.yml` (daily,'),
    )
    // One-line fragments only (the wrapped-grep lesson the fleet
    // inventory suite records): a phrase that wraps across lines in
    // the markdown cannot be asserted as a single substring.
    expect(uncovered).toContain('startup_failure')
    expect(uncovered).toContain('#3972')
    expect(uncovered).toContain('81')
    // The dead-arm statement: the paragraph must say the arm cannot
    // fire (GitHub never dispatches the trigger), matched as
    // line-local fragments because the sentence wraps.
    const deadArmLine = uncovered
      .split('\n')
      .find((l) => l.includes('no `workflow_run`-triggered arm can see that signal'))
    expect(deadArmLine, 'the slo paragraph must state no workflow_run arm can see the startup_failure signal').toBeDefined()
    const dispatchLine = uncovered
      .split('\n')
      .find((l) => l.trim().startsWith('dispatches a `workflow_run`-triggered run'))
    expect(dispatchLine, 'the slo paragraph must carry the GitHub-never-dispatches statement beside the correct-signal sentence').toBeDefined()
    // The pointer must stay: the spec home is where the refreshed
    // record lives.
    expect(uncovered).toContain('spec 4')
  })
})
