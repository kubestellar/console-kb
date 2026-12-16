import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SCHEDULED_WATCH_TABLE,
  EXEMPT_WORKFLOW_FILE,
} from '../lib/scheduled-set-staleness.mjs'

/**
 * scheduled-workflow-liveness-doc-drift.test.mjs
 *
 * The never-runs coverage gate for the scheduled workflow set (issue
 * #4256, the console-kb port of kubestellar-mcp#1636's gate whose PR
 * #1660 landed the shape there). A scheduled workflow that silently
 * stops running (GitHub's 60-day scheduled-workflow inactivity
 * auto-disable, a `schedule:` block dropped or renamed in a refactor,
 * a manual disable in the Actions UI) produces zero `workflow_run`
 * events and zero signal, and its last green run sits in the Actions
 * log forever. Before this suite, the coverage was #4135's leg for
 * ONE workflow (startup-failure-patrol.yml) plus the watching-the-
 * watcher exemption; the other ten had no detector at all.
 *
 * The pins are source-driven in both directions (the
 * scheduled-fleet-inventory-drift convention, #4024):
 *
 *   1. every workflow file with a `schedule:` block is covered by the
 *      SCHEDULED_WATCH_TABLE (the canary's staleness step reads it) or
 *      is the documented exemption (alert-canary.yml itself) - a
 *      scheduled workflow missing from the table is the exact
 *      silent-stop exposure #4256 filed;
 *   2. every table entry names a workflow that exists and triggers on
 *      schedule - a table entry for a workflow with no cron counts
 *      zero runs forever and alarms daily (a stale detector), and one
 *      for a renamed or removed workflow is a dead name;
 *   3. the workflow half is wired: alert-canary.yml invokes the
 *      scheduled-staleness mode (the script half alone is not
 *      coverage - the #4135 lesson that filed the gap between script
 *      and wiring);
 *   4. the runbook's Detection section carries the never-runs
 *      coverage map naming the whole scheduled set (both directions);
 *   5. the exemption half stays true: alert-canary.yml itself is not
 *      in the table, and the runbook map documents the exemption -
 *      once the ruling is reversed (a future maintainer wires a
 *      watcher's watcher), the map and this pin must flip together.
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const CANARY = join(WORKFLOWS_DIR, 'alert-canary.yml')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'detection-and-response.md',
)

function scheduledWorkflows() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.endsWith('.yml'))
    .filter((f) => /^  schedule:/m.test(readFileSync(join(WORKFLOWS_DIR, f), 'utf8')))
    .sort()
}

function isScheduled(file) {
  const path = join(WORKFLOWS_DIR, file)
  return (
    readdirSync(WORKFLOWS_DIR).includes(file) &&
    /^  schedule:/m.test(readFileSync(path, 'utf8'))
  )
}

describe('scheduled-workflow-liveness coverage map (issue #4256)', () => {
  it('every scheduled workflow is in the watch table or is the documented exemption', () => {
    const scheduled = scheduledWorkflows()
    expect(scheduled.length, 'the repository must still have scheduled workflows').toBeGreaterThan(0)
    const table = SCHEDULED_WATCH_TABLE.map((e) => e.file)
    const uncovered = scheduled.filter(
      (f) => f !== EXEMPT_WORKFLOW_FILE && !table.includes(f),
    )
    expect(uncovered, `scheduled workflows with no never-runs watch: ${uncovered.join(', ')} - add the workflow to SCHEDULED_WATCH_TABLE in scripts/lib/scheduled-set-staleness.mjs and the runbook's coverage map in the same PR that adds the schedule: trigger`).toEqual([])
  })

  it('every watch-table entry names an existing, still-scheduled workflow', () => {
    const stale = SCHEDULED_WATCH_TABLE.filter((e) => !isScheduled(e.file))
    expect(stale.map((e) => e.file), `watch-table entries naming non-existent or non-scheduled workflows: ${stale.map((e) => e.file).join(', ')} - a table entry for a renamed, removed or descheduled workflow alarms daily on zero runs forever; fix the table and this pin in the same PR`).toEqual([])
  })

  it('the watch table has no duplicate entries', () => {
    const files = SCHEDULED_WATCH_TABLE.map((e) => e.file)
    expect(new Set(files).size, 'duplicate entries query the same workflow twice per canary run').toBe(files.length)
  })

  it('alert-canary.yml wires the staleness step (the workflow half is coverage, not just the script)', () => {
    const canary = readFileSync(CANARY, 'utf8')
    expect(canary, 'the canary must invoke the scheduled-staleness mode - a table nothing reads is a guard that guards nothing').toContain('scheduled-staleness')
    expect(canary, 'the alarm branch must render through the tested body mode').toContain('scheduled-staleness-body')
    expect(canary, 'the outcome record must bind the staleness leg so a green run leaves the window grep-able').toContain('SCHEDULED_STALENESS')
  })

  it('the staleness step capture does not swallow the mode\'s dead-query exit (issue #4263 defect 2)', () => {
    const canary = readFileSync(CANARY, 'utf8')
    // The capture line pipes the mode through tee; a `|| true` on
    // that pipeline neutralizes the mode's exit 1 on a dead query,
    // the grep chain's `|| echo 0` then re-invents late_count=0, and
    // the step takes the clean-window arm for a window that was
    // never measured - the false all-clear the step's own design
    // comment says must never happen. The mode's exit status must
    // be captured past the tee (PIPESTATUS[0]) and a non-zero status
    // must exit 1 before any count is derived.
    expect(canary, 'the staleness capture must not end in `|| true` - the mode\'s dead-query exit 1 is the step\'s only failure signal (issue #4263 defect 2)').not.toContain('scheduled-staleness | tee /dev/stderr || true')
    expect(canary, 'the staleness capture must carry the mode\'s exit status past the tee so a dead query reds the step').toContain('PIPESTATUS[0]')
    expect(canary, 'a failed staleness query must exit 1 rather than read an unmeasured window as clean').toMatch(/scheduled-staleness query failed \(mode exit \$STATUS\)/)
  })

  it("the runbook's Detection section carries the never-runs coverage map naming every scheduled workflow", () => {
    const runbook = readFileSync(RUNBOOK, 'utf8')
    const scheduled = scheduledWorkflows()
    const missing = scheduled.filter((f) => !runbook.includes(f))
    expect(missing, `scheduled workflows missing from the runbook's never-runs coverage map: ${missing.join(', ')} - the map is what an on-call responder starts from; add the workflow (and its coverage form) in the same PR that adds the schedule: trigger`).toEqual([])
  })

  it('the exemption half stays true: the canary is not in its own table and the map documents the exemption', () => {
    const files = SCHEDULED_WATCH_TABLE.map((e) => e.file)
    expect(files, 'alert-canary.yml must not watch itself - the watching-the-watcher exemption; either remove the entry or reverse the ruling, flip the map and this pin together').not.toContain(EXEMPT_WORKFLOW_FILE)
    const runbook = readFileSync(RUNBOOK, 'utf8')
    expect(runbook, 'the runbook map must record why the one exempt workflow is exempt').toContain('watching the watcher')
  })
})
