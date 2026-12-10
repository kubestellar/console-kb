/**
 * Drift guard for the scheduled-workflow fleet's hand-maintained
 * inventories (console-kb#4024, first instance #4021).
 *
 * `.github/workflows/scheduled-workflow-failure-issue.yml` is the single
 * alert gate for a failing scheduled run. Its `on.workflow_run.workflows:`
 * watch list is the machine's own inventory of that fleet, but five
 * hand-maintained inventories describe the same fleet in prose:
 *
 *   1. the Scope table in
 *      runbooks/incident-response-scheduled-workflow-failure/ (split #4145)
 *   2. that runbook's Detection section (the `for wf in ...` fallback
 *      history-check loop and the missing-cadence list)
 *   3. runbooks/README.md's index row for the same runbook
 *   4. docs/slo.md's alert-watch paragraph ("Follow-up not covered by
 *      this document")
 *   5. docs/slo.md's References entry ("any of the ten scheduled/...")
 *
 * PR #4021 (merged 2026-12-05) added the `Mission Freshness Audit`
 * scheduled workflow and appended its name to the alert's watch list —
 * and none of the five inventories above. Every one still describes a
 * ten-workflow fleet that no longer matches the watch list the alert
 * actually enforces. This is the same class homebrew-tap gated with
 * scripts/test_scheduled_workflow_failure_issue_invariants.py (#622
 * there): the watched set must be pinned somewhere that fails CI, and
 * the docs that teach humans to reason about coverage must not be able
 * to drift from it silently.
 *
 * Source of truth is the repository itself, on both sides: the fleet
 * enumeration reads `.github/workflows/*.yml` (every file carrying a
 * top-level `schedule:` trigger, plus the push-triggered `Build Mission
 * Index` special case the alert's own gate names), and the docs side is
 * pinned by per-file assertions. Pure filesystem reads: no network, no
 * GitHub API calls, no YAML parser (the same plain-text regex convention
 * pr-target-startup-failure-doc-drift.test.mjs uses).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK_DIR = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure')
const RUNBOOKS_README = join(REPO_ROOT, 'runbooks', 'README.md')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const ALERT_WORKFLOW = join(WORKFLOWS_DIR, 'scheduled-workflow-failure-issue.yml')

// The alert's name-based special case: `build-index.yml` runs on push,
// not on a schedule, but its job gate fires on any conclusion ==
// 'failure' for this workflow name (docs/slo.md section 3, #3762).
const PUSH_SPECIAL_CASE = 'Build Mission Index'

/** Enumerates the scheduled fleet: every workflow with a top-level schedule: trigger. */
function scheduledFleet() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => {
      const body = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8')
      // Top-level `schedule:` under `on:` — two-space indent in this
      // repo's files; matches the trigger-key convention the
      // pull_request_target drift suite uses.
      const scheduled = /^  schedule:/m.test(body)
      const nameMatch = body.match(/^name:\s*(.+)$/m)
      return {
        file: name,
        name: nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : null,
        scheduled,
      }
    })
    .filter((w) => w.scheduled)
    .sort((a, b) => a.file.localeCompare(b.file))
}

/** Reads the alert's on.workflow_run.workflows list entries (quoted names). */
function alertWatchList(alertText = readFileSync(ALERT_WORKFLOW, 'utf-8')) {
  const m = alertText.match(/^  workflow_run:\s*\n((?:\s+workflows:\s*\n)?(?:\s+-\s+"[^"]+"\s*\n)+)/m)
  if (!m) return null
  return [...m[1].matchAll(/^\s+-\s+"([^"]+)"\s*$/gm)].map((x) => x[1])
}

describe('scheduled-workflow fleet inventory drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const runbooksReadme = readFileSync(RUNBOOKS_README, 'utf-8')
  const slo = readFileSync(SLO, 'utf-8')
  const fleet = scheduledFleet()
  const watched = alertWatchList()

  it('the alert watch list parses (regex anchors on the workflows block)', () => {
    expect(watched).not.toBeNull()
    expect(watched.length).toBeGreaterThan(0)
  })

  it('every scheduled workflow in .github/workflows/ is on the alert watch list', () => {
    // The alert is the fleet's only automated failure detector. A new
    // scheduled workflow that lands without a watch-list entry is
    // silently unalerted (the homebrew-tap #549 shape). Build Mission
    // Index is exempt: push-triggered, covered by the name-based arm.
    const missing = fleet
      .filter((w) => w.name !== PUSH_SPECIAL_CASE)
      .filter((w) => !watched.includes(w.name))
      .map((w) => `${w.name} (${w.file})`)
    expect(
      missing,
      `scheduled workflows missing from scheduled-workflow-failure-issue.yml's watch list (add the workflow's \`name:\` to on.workflow_run.workflows in the same PR that adds the workflow): ${missing.join(', ')}`,
    ).toEqual([])
  })

  it('every alert watch-list entry names a workflow that exists', () => {
    // The inverse direction: a stale or misspelled entry silently
    // narrows the alert (it can never fire for a name no workflow has).
    const known = new Set(
      readdirSync(WORKFLOWS_DIR)
        .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
        .map((name) => {
          const body = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8')
          const m = body.match(/^name:\s*(.+)$/m)
          return m ? m[1].trim().replace(/^["']|["']$/g, '') : name
        }),
    )
    const stale = watched.filter((n) => !known.has(n))
    expect(stale, `watch-list entries naming no workflow in .github/workflows/ (rename or removal left the alert watching a ghost): ${stale.join(', ')}`).toEqual([])
  })

  it('the runbook Scope table has a row for every scheduled workflow (and Build Mission Index)', () => {
    for (const w of fleet) {
      expect(
        runbook.includes(`\`${w.name}\``),
        `runbook Scope table has no row naming \`${w.name}\` (${w.file}) — the fleet inventory teaches humans which runs matter; add the row in the same PR that adds the workflow`,
      ).toBe(true)
    }
    expect(runbook).toContain(`\`${PUSH_SPECIAL_CASE}\``)
  })

  it('the runbook Detection fallback loop names every scheduled workflow file', () => {
    // The `for wf in ...` loop is the fallback the runbook teaches an
    // operator to run when the alert itself fails. A workflow absent
    // from the loop is invisible to that check.
    for (const w of fleet) {
      expect(
        runbook.includes(w.file),
        `runbook Detection loop does not name ${w.file} — a missing run of this workflow cannot be found via the fallback check; add it to the \`for wf in ...\` list and the cadence paragraph in the same PR that adds the workflow`,
      ).toBe(true)
    }
  })

  it('runbooks/README.md names every scheduled workflow file in the runbook row', () => {
    for (const w of fleet) {
      expect(
        runbooksReadme.includes(w.file),
        `runbooks/README.md's index row for incident-response-scheduled-workflow-failure.md does not name ${w.file} — the catalog index row is the discovery surface for the fleet's coverage claims`,
      ).toBe(true)
    }
  })

  it('docs/slo.md mentions every scheduled workflow file in the alert-watch paragraph', () => {
    // slo.md's "Follow-up not covered by this document" section
    // enumerates the workflows the alert watches by file name.
    for (const w of fleet) {
      expect(
        slo.includes(w.file),
        `docs/slo.md does not mention ${w.file} — the SLO doc's alert-watch paragraph must enumerate the fleet the alert actually watches, or it silently misstates alert coverage`,
      ).toBe(true)
    }
  })

  it('docs/slo.md does not pin a stale fleet count', () => {
    // "any of the ten scheduled/..." is the count-pinned phrasing #4021
    // drifted; the fleet is 11 scheduled workflows plus the push special
    // case. Forbid the known-stale ordinal so the count claim cannot
    // silently lag the watch list again. (Saying the number in prose at
    // all is the hazard; when the fleet changes size the ordinal is the
    // first thing to go stale.)
    const fleetSize = fleet.length + 1 // + Build Mission Index special case
    for (const n of ['ten', 'eleven', 'twelve']) {
      const m = slo.match(new RegExp(`any of the ${n} scheduled`, 'i'))
      expect(
        m === null,
        `docs/slo.md pins the fleet size in prose ("any of the ${n} scheduled/...") — the fleet is ${fleetSize} workflows plus the push special case; replace the ordinal with the fleet itself or update it in the same PR that changes the fleet`,
      ).toBe(true)
    }
  })
})
