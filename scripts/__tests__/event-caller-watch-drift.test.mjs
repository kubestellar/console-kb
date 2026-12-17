/**
 * event-caller-watch-drift.test.mjs
 *
 * Drift tests pinning the event-caller watch table to the workflows
 * it names, in both directions (issue #4311, the
 * scheduled-fleet-inventory-drift convention, #4024).
 *
 * The `event-caller-failure-count` mode counts the window's
 * `startup_failure` runs whose workflow name is in
 * EVENT_CALLER_WATCH_TABLE - the five event-triggered
 * reusable-caller workflows (add-help-wanted, assignment-helper,
 * copilot-dco, feedback, label-helper) that no other detector can
 * see fail at startup. The table is the mode's whole coverage
 * envelope: a table entry for a workflow that no longer exists
 * counts zero runs forever (a dead detector), a workflow renamed in
 * the table's `name` field stops matching the runs API's names (the
 * same silent-blindness shape), and a workflow file that carries a
 * different `name:` than the table records selects nothing while
 * looking configured.
 *
 * Without pins the table could silently rot in either direction
 * with no failing test - the exact gap the liveness suite
 * (scheduled-workflow-liveness-doc-drift.test.mjs) closed for the
 * scheduled set. The pins here are source-driven in both directions:
 *
 *   1. every table entry names a workflow file that exists under
 *      .github/workflows/ and whose own `name:` line carries the
 *      table's name verbatim - a deleted or renamed workflow leaves
 *      a stale entry;
 *   2. the table carries exactly the five members, no more and no
 *      fewer (a sixth event-triggered reusable caller must join the
 *      table in the same change that adds it, and an entry dropped
 *      from the table silently un-watches its workflow - both
 *      directions fail here);
 *   3. the jq projection the mode passes to `gh api` derives from
 *      the same table: every table name appears in
 *      EVENT_CALLER_FAILURE_JQ and every name in the projection is
 *      a table name, so the pair cannot drift apart.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EVENT_CALLER_WATCH_TABLE,
  EVENT_CALLER_FAILURE_JQ,
} from '../lib/startup-failure-patrol.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKFLOWS_DIR = join(__dirname, '..', '..', '.github', 'workflows')

/** The `name:` value a workflow file declares, or null when absent. */
function workflowName(file) {
  const text = readFileSync(join(WORKFLOWS_DIR, file), 'utf8')
  const match = text.match(/^name:\s*(.+)$/m)
  return match ? match[1].trim() : null
}

describe('event-caller watch table drift (issue #4311)', () => {
  it('every table entry names a workflow file that exists and declares the same name', () => {
    for (const entry of EVENT_CALLER_WATCH_TABLE) {
      const declared = workflowName(entry.file)
      expect(
        declared,
        `${entry.file} is missing from .github/workflows/ or declares no name: - the watch table carries a stale entry and the mode counts zero runs for it forever`,
      ).toBe(entry.name)
    }
  })

  it('the table carries exactly the five event-triggered reusable callers', () => {
    // Both directions of the membership pin: an entry dropped from
    // the table silently un-watches its workflow (the class returns
    // to blindness for that caller), and an extra entry (a sixth
    // caller, or a workflow that is not an event-triggered
    // reusable caller) widens the alarm surface beyond the class
    // the mode was built for.
    expect(EVENT_CALLER_WATCH_TABLE.map((e) => e.file).sort()).toEqual([
      'add-help-wanted.yml',
      'assignment-helper.yml',
      'copilot-dco.yml',
      'feedback.yml',
      'label-helper.yml',
    ])
    // and no duplicate can hide inside a longer table
    expect(new Set(EVENT_CALLER_WATCH_TABLE.map((e) => e.file)).size).toBe(
      EVENT_CALLER_WATCH_TABLE.length,
    )
  })

  it('the jq projection derives from the watch table, in both directions', () => {
    // Forward: every table name appears in the projection the mode
    // passes to gh api (a table edit that forgets the projection
    // stops matching the new workflow's runs). Reverse: every
    // double-quoted string in the projection's IN(...) list is a
    // table name (a name left in the projection after a table edit
    // keeps counting a workflow the table no longer watches).
    for (const entry of EVENT_CALLER_WATCH_TABLE) {
      expect(EVENT_CALLER_FAILURE_JQ).toContain(JSON.stringify(entry.name))
    }
    const inList = /IN\(([^)]*)\)/.exec(EVENT_CALLER_FAILURE_JQ)
    expect(inList, 'the projection carries an IN(...) membership list').not.toBeNull()
    const projectedNames = inList[1]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => JSON.parse(s))
      .sort()
    expect(projectedNames).toEqual(
      EVENT_CALLER_WATCH_TABLE.map((e) => e.name).sort(),
    )
  })
})
