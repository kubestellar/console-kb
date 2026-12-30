/**
 * search-state-corruption-collect-alert-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the runbook's Prevention-section claim that a
 * `collect` job failure in cncf-mission-gen.yml already pages - the
 * closed former gap 2 of issue #4538 - to the workflow wiring that
 * makes it true.
 *
 * The runbook for the search-state corruption incident
 * (runbooks/incident-response-search-state-corruption.md) listed, from
 * #4176's landing until #4538, an open gap: "an `if: failure()` alert
 * on the `collect` job itself, for failure modes the guard doesn't
 * cover (e.g. the job erroring out before it reaches the merge
 * step)". That gap had been closed since #3728 (2026-10-08), two
 * months before the section was last rewritten: the
 * `workflow_run` watcher scheduled-workflow-failure-issue.yml fires on
 * any scheduled run of "Generate CNCF Missions" whose conclusion is
 * failure, and a `collect` failure fails the run because no step or
 * job in cncf-mission-gen.yml carries `continue-on-error` (the
 * job's own `if: always()` only makes it run when earlier jobs fail;
 * it does not swallow its own errors).
 *
 * A triage reading the runbook during an incident must not be sent to
 * hand-check the Actions tab for a failure class that already pages,
 * nor to edit cncf-mission-gen.yml to add a redundant in-run alert
 * step. This suite holds the runbook to the wiring state:
 *
 * - the watcher's `workflow_run` watch list keeps carrying
 *   "Generate CNCF Missions" and its scheduled-failure arm;
 * - cncf-mission-gen.yml keeps failing (not continuing) on a
 *   `collect` error - no `continue-on-error` rides the file;
 * - the runbook's Prevention section keeps naming the covering
 *   mechanism and no longer lists the in-run alert as an open gap.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WATCHER = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'scheduled-workflow-failure-issue.yml',
)
const GENERATOR = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'cncf-mission-gen.yml',
)
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-search-state-corruption.md',
)

describe('search-state-corruption collect-alert wiring doc drift', () => {
  const watcher = readFileSync(WATCHER, 'utf-8')
  const generator = readFileSync(GENERATOR, 'utf-8')
  const runbook = readFileSync(RUNBOOK, 'utf-8')

  it('the watcher keeps watching Generate CNCF Missions on the workflow_run path', () => {
    // The whole reason the former gap 2 is closed: the watch-list
    // entry plus the scheduled-failure arm fires on any red
    // scheduled run of the generator. Dropping the entry re-arms the
    // gap the runbook now describes as closed.
    const watchListStart = watcher.indexOf('workflows:')
    const watchListEnd = watcher.indexOf('types:')
    expect(watchListStart).toBeGreaterThan(-1)
    expect(watchListEnd).toBeGreaterThan(watchListStart)
    const watchList = watcher.slice(watchListStart, watchListEnd)
    expect(watchList).toContain('- "Generate CNCF Missions"')
    // The scheduled-failure arm: conclusion failure AND event
    // schedule (the watcher's own job `if:`).
    expect(watcher).toContain("github.event.workflow_run.conclusion == 'failure'")
    expect(watcher).toContain("github.event.workflow_run.event == 'schedule'")
  })

  it('cncf-mission-gen.yml keeps failing the run on a collect error', () => {
    // No continue-on-error anywhere: a `collect` job failure reddens
    // the run, which is what the watcher keys on. An added
    // continue-on-error would keep the run green while swallowing
    // the failure - re-arming the exact silent class the runbook
    // says pages.
    expect(generator).not.toContain('continue-on-error')
  })

  it("the runbook's Prevention section keeps describing the closed gap truthfully", () => {
    const start = runbook.indexOf('## Prevention')
    if (start === -1) {
      throw new Error(
        'runbook incident-response-search-state-corruption.md lost its Prevention heading; ' +
          'update this suite when the section moves',
      )
    }
    const prevention = runbook.slice(start)
    // The closed gap is described as closed, with the covering
    // mechanism named (the #4096 collision-class rule: a landed
    // state is claimed present-tense, anchored to what lands it).
    expect(prevention).toContain('#3728')
    expect(prevention).toContain('scheduled-workflow-failure-issue.yml')
    expect(prevention).toContain('Generate CNCF Missions')
    // And the open-gap list narrows to the one genuinely open gap:
    // it must not claim two gaps remain nor that closing both
    // requires workflow edits.
    expect(prevention).not.toContain('Two gaps remain')
    expect(prevention).not.toContain(
      'both require editing `.github/workflows/*.yml`',
    )
  })
})
