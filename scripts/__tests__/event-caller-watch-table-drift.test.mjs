/**
 * event-caller-watch-table-drift.test.mjs
 *
 * Drift tests pinning the event-caller-failure-count mode's
 * EVENT_CALLER_WATCH_TABLE to the repository's actual workflow
 * state, in both directions (issue #4311, the five event-triggered
 * reusable-caller workflows no startup-failure detector can see).
 *
 * The watch table is the mode's membership set: the count's --jq
 * projection filters the window's startup_failure runs by workflow
 * `name`, so a table entry whose workflow file no longer exists
 * counts nothing (a stale entry, harmless but misleading), and an
 * event-triggered reusable-caller workflow the table omits is as
 * invisible as it was before the mode landed (the exact gap #4311
 * files: feedback.yml sat in continuous startup_failure 3.4 days in
 * Aug 2026 because nothing enumerated it). Neither direction fails
 * any behavior test on its own - the projection is a string built
 * from the table, and no other suite compares it to the filesystem.
 *
 * Both directions are pinned:
 *
 * - every table entry's `file` must exist under
 *   `.github/workflows/` and its workflow `name:` must equal the
 *   entry's `name` (the projection filters on the name the Actions
 *   API reports, which is the workflow file's top-level `name:`,
 *   not the file name - a rename that leaves the file name alone
 *   silently stops the entry from counting);
 * - every `.github/workflows/*.yml` that fires on one of the three
 *   event triggers the class covers (`issues`, `issue_comment`,
 *   `pull_request`), delegates its job body to a
 *   `kubestellar/infra` reusable (the stale-pin shape that produced
 *   both recorded incident classes, #3068/#3071 and #3336), AND is
 *   not already covered by a startup-failure detector (the alert's
 *   `workflow_run.workflows` watch list in
 *   scheduled-workflow-failure-issue.yml, which arms for the
 *   `pull_request_target` callers, and the `schedule:` trigger the
 *   staleness table keys on) must be in the table: a sixth caller
 *   landing un-enumerated fails here.
 *
 * The reusable-delegation test is deliberately structural (triggers
 * + a uses: kubestellar/infra line + not-on-another-watch-list),
 * not behavioural: the point is to force a human decision (add the
 * new caller or argue it out of the class) at the moment a new
 * event-triggered infra caller lands, the same forcing function
 * SCHEDULED_WATCH_TABLE's drift suite applies to scheduled
 * workflows. A caller that joins the alert's watch list (the
 * pull_request_target shape) or gains a `schedule:` (the staleness
 * shape) leaves the class by gaining a detector, and the test
 * follows it out.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EVENT_CALLER_WATCH_TABLE,
  EVENT_CALLER_WATCH_NAMES,
} from '../lib/startup-failure-patrol.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKFLOWS_DIR = join(__dirname, '..', '..', '.github', 'workflows')
const ALERT_WORKFLOW = join(
  __dirname,
  '..',
  '..',
  '.github',
  'workflows',
  'scheduled-workflow-failure-issue.yml',
)

function readWorkflow(name) {
  return readFileSync(join(WORKFLOWS_DIR, name), 'utf8')
}

/** The workflow's top-level `name:` value, or null when absent. */
function workflowName(text) {
  const match = text.match(/^name:\s*(.+)$/m)
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : null
}

/** Whether the workflow carries one of the three class triggers. */
function hasClassTrigger(text) {
  return (
    /^ {2}issues:/m.test(text) ||
    /^ {2}issue_comment:/m.test(text) ||
    /^ {2}pull_request:/m.test(text)
  )
}

/** Whether the workflow runs on a schedule (the staleness table's key). */
function hasSchedule(text) {
  return /^ {2}schedule:/m.test(text)
}

/** Whether the workflow delegates to a kubestellar/infra reusable. */
function usesInfraReusable(text) {
  return /uses:\s*kubestellar\/infra\//.test(text)
}

/** The alert workflow's workflow_run watch list (the covered set). */
function alertWatchList() {
  const text = readFileSync(ALERT_WORKFLOW, 'utf8')
  const workflows = text.split(/^  workflow_run:\s*$/m)[1] ?? ''
  const stop = workflows.indexOf('types:')
  const block = stop === -1 ? workflows : workflows.slice(0, stop)
  const names = []
  for (const line of block.split('\n')) {
    const match = line.match(/^ {6}-\s*(.+)$/)
    if (match) names.push(match[1].trim().replace(/^["']|["']$/g, ''))
  }
  if (names.length === 0) {
    throw new Error(
      'the alert workflow_run watch list was not found; update alertWatchList() when scheduled-workflow-failure-issue.yml moves',
    )
  }
  return names
}

describe('event-caller watch table drift (issue #4311)', () => {
  it('the names array is derived from the table (the projection cannot drift from its membership set)', () => {
    expect(EVENT_CALLER_WATCH_NAMES).toEqual(EVENT_CALLER_WATCH_TABLE.map((e) => e.name))
  })

  it('every table entry names a real workflow file whose top-level name matches', () => {
    for (const entry of EVENT_CALLER_WATCH_TABLE) {
      const path = join(WORKFLOWS_DIR, entry.file)
      let text
      try {
        text = readFileSync(path, 'utf8')
      } catch {
        expect.unreachable(
          `EVENT_CALLER_WATCH_TABLE entry '${entry.file}' has no workflow file under .github/workflows/ - a deleted workflow leaves a stale entry; remove it in the same change`,
        )
      }
      expect(
        workflowName(text),
        `${entry.file}: the workflow's top-level name: must equal the table entry's name '${entry.name}' (the --jq projection filters on the name the Actions API reports)`,
      ).toBe(entry.name)
    }
  })

  it('every unlisted event-triggered infra-delegating workflow is in the table (a sixth caller cannot land un-enumerated)', () => {
    const files = readdirSync(WORKFLOWS_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .sort()
    const covered = alertWatchList()
    for (const name of files) {
      const text = readWorkflow(name)
      if (!hasClassTrigger(text) || !usesInfraReusable(text)) continue
      const wfName = workflowName(text)
      if (hasSchedule(text)) continue // the staleness table's class
      if (wfName && covered.includes(wfName)) continue // the alert's workflow_run arm covers it
      expect(
        EVENT_CALLER_WATCH_TABLE.some((e) => e.file === name),
        `${name} fires on an issues/issue_comment/pull_request trigger, delegates to a kubestellar/infra reusable, and no other startup-failure detector covers it - the event-caller class #4311 covers; add it to EVENT_CALLER_WATCH_TABLE in scripts/lib/startup-failure-patrol.mjs or record why it is out of class`,
      ).toBe(true)
    }
  })

  it('no table entry duplicates the alert watch list or a schedule trigger (a covered workflow needs no second detector)', () => {
    const covered = alertWatchList()
    for (const entry of EVENT_CALLER_WATCH_TABLE) {
      const text = readWorkflow(entry.file)
      expect(
        covered.includes(entry.name),
        `${entry.file} (${entry.name}) is already on the alert's workflow_run watch list - the event-caller mode would duplicate a detector that exists; remove it from EVENT_CALLER_WATCH_TABLE`,
      ).toBe(false)
      expect(
        hasSchedule(text),
        `${entry.file} runs on a schedule - the staleness table's class covers it; remove it from EVENT_CALLER_WATCH_TABLE`,
      ).toBe(false)
    }
  })
})
