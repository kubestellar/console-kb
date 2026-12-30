/**
 * search-state-collect-alert-drift.test.mjs
 *
 * Drift tests pinning the closed-state claim in
 * runbooks/incident-response-search-state-corruption.md's Prevention
 * section to the watch list that makes it true (issue
 * kubestellar/console-kb#4538, the scheduled-fleet-inventory class
 * applied to a coverage claim instead of a fleet enumeration).
 *
 * The Prevention section once listed, as its second open gap, "An
 * `if: failure()` alert on the `collect` job itself, for failure
 * modes the guard doesn't cover (e.g. the job erroring out before it
 * reaches the merge step)" - an open-gap claim that had been false
 * since #3728 (2026-10-08) put "Generate CNCF Missions" on
 * scheduled-workflow-failure-issue.yml's `workflow_run` watch list:
 * a collect job that errors out fails the run, and the watcher's
 * `conclusion == 'failure' && event == 'schedule'` arm files the
 * frozen tracker. The runbook's rewrite (2026-12-11) postdates the
 * watch-list addition but kept the gap listed, so an incident
 * responder reading Prevention believed a collect-job error produced
 * no automated signal while it was already paging.
 *
 * The runbook now states the closed state and names the watcher. A
 * coverage claim of that shape must not be able to rot silently in
 * either direction, the same forcing function
 * scheduled-fleet-inventory-drift.test.mjs applies to the fleet's
 * hand-maintained inventories:
 *
 * - while the watch list carries "Generate CNCF Missions" (and the
 *   alert gate fires on scheduled failures), the Prevention section
 *   must not re-list the collect-job alert as an open gap: it must
 *   name `scheduled-workflow-failure-issue.yml` as the covering
 *   mechanism;
 * - if "Generate CNCF Missions" is ever dropped from the watch list
 *   (or the gate's failure arm is removed), the runbook must go back
 *   to listing the collect-job alert as an open gap instead of
 *   claiming the watcher covers it.
 *
 * The one genuinely uncovered collect failure mode the rewritten
 * section points at (the push-retry exhaustion path that ends with
 * exit 0 and a green run) is pinned from the workflow side: while
 * cncf-mission-gen.yml's "Commit search state" retry loop carries no
 * success check after the loop, the runbook must keep pointing at the
 * prevention-specs spec 3 replacement rather than claiming the
 * exhaustion class is covered - and the day the PUSHED guard lands,
 * that pointer must retire (the suite's fourth case).
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const ALERT_WORKFLOW = join(
  REPO_ROOT, '.github', 'workflows', 'scheduled-workflow-failure-issue.yml')
const GEN_WORKFLOW = join(
  REPO_ROOT, '.github', 'workflows', 'cncf-mission-gen.yml')
const RUNBOOK = join(
  REPO_ROOT, 'runbooks', 'incident-response-search-state-corruption.md')
const PREVENTION_SPECS = join(
  REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure',
  'prevention-specs.md')

/** True when the alert's workflow_run watch list names the mission
 * generator (the #3728 addition whose coverage the runbook claims). */
function watchListCarriesGenerator(alertBody) {
  // The watch list is the `workflows:` block under `on.workflow_run`;
  // a plain substring read matches the sibling drift suites'
  // plain-text convention (scheduled-fleet-inventory-drift).
  return alertBody.includes('"Generate CNCF Missions"')
}

/** True when the alert gate still fires on a scheduled run's failure
 * conclusion (the arm that turns a collect-job error into a tracker). */
function failureArmLive(alertBody) {
  return alertBody.includes("conclusion == 'failure'") &&
    alertBody.includes("event == 'schedule'")
}

/** True when cncf-mission-gen.yml's "Commit search state" retry loop
 * carries the post-loop success check (the PUSHED guard, prevention
 * spec 3). Absent means exhaustion still ends exit 0 and the run
 * reads green. */
function pushGuardLanded(genBody) {
  const step = genBody.slice(genBody.indexOf('- name: Commit search state'))
  const block = step.slice(0, step.indexOf('- name: Write workflow summary'))
  return block.includes('PUSHED=') || block.includes('PUSHED')
}

describe('search-state corruption runbook Prevention vs the alert wiring', () => {
  const alert = readFileSync(ALERT_WORKFLOW, 'utf-8')
  const gen = readFileSync(GEN_WORKFLOW, 'utf-8')
  const runbook = readFileSync(RUNBOOK, 'utf-8')
  const specs = readFileSync(PREVENTION_SPECS, 'utf-8')

  const start = runbook.indexOf('## Prevention')
  it('the runbook keeps its Prevention section (the suite anchor)', () => {
    expect(start).toBeGreaterThanOrEqual(0)
  })
  const prevention = start === -1 ? '' : runbook.slice(start)

  it('while the watch list carries the generator, Prevention names the covering mechanism', () => {
    if (!(watchListCarriesGenerator(alert) && failureArmLive(alert))) return
    // The closed-state claim: the watcher is named as what covers a
    // collect-job error, so a responder finds the mechanism, not a
    // promise.
    expect(prevention).toContain('scheduled-workflow-failure-issue.yml')
    expect(prevention).toContain('"Generate CNCF Missions"')
  })

  it('while the watch list carries the generator, Prevention does not re-list the collect-job alert as an open gap', () => {
    if (!(watchListCarriesGenerator(alert) && failureArmLive(alert))) return
    // The founding defect: the gap list read "Two gaps remain" with
    // the collect-job alert as item 2 while the watcher already
    // covered its named example. While the coverage holds, the
    // open-gap count must not grow back to two and the `if:
    // failure()` item must not return as a pending remedy.
    expect(prevention).not.toMatch(/Two gaps remain/)
    expect(prevention).not.toMatch(/^\s*2\.\s+An `if: failure\(\)`/m)
  })

  it('if the generator leaves the watch list or the failure arm goes, Prevention must re-open the gap', () => {
    if (watchListCarriesGenerator(alert) && failureArmLive(alert)) return
    // The inverse direction: coverage removed means the runbook may
    // not keep claiming the watcher files the tracker.
    expect(prevention).not.toContain(
      'files the frozen `Workflow failure: Generate CNCF Missions` tracker')
  })

  it('the exhaustion pointer tracks the PUSHED guard state', () => {
    // The Prevention section points the one uncovered collect
    // failure mode (push-retry exhaustion ending exit 0) at
    // prevention-specs spec 3. The spec must still carry it, and the
    // pointer must retire the day the guard lands in the workflow.
    expect(specs).toContain('### Spec 3')
    if (pushGuardLanded(gen)) {
      // Landed: the runbook must not still teach the exhaustion class
      // as uncovered (the pointer's premise is gone).
      expect(prevention).not.toMatch(
        /produces no alert[\s\S]*?exhaustion/)
    } else {
      // Not landed: the pointer must stay, naming the spec the exact
      // replacement lives in.
      expect(prevention).toMatch(/spec 3/)
      expect(prevention).toContain('prevention-specs.md')
    }
  })
})
