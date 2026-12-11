/**
 * cncf-batch-state-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the per-batch search-state artifact wiring of
 * `.github/workflows/cncf-mission-gen.yml` to the runbook spec that
 * documents it (issue kubestellar/console-kb#4176's workflow half).
 *
 * The 14 generate jobs of the daily CNCF mission run each load the
 * committed `search-state.json` (the dedup ledger) and save it back
 * with their batch's new IDs; until this wiring landed, every
 * `report-batch-<N>` artifact packed that file under the same flat
 * `search-state.json` name, and `download-artifact@merge-multiple`
 * extracted all of them concurrently onto ONE path - a torn
 * interleaved write whose parse failure the merge self-healed into
 * an empty ledger committed to master (48 wipe events in the
 * ledger's history; 2026-12-11: 60 projects / 571 processedIds -> 0
 * in commit 47ed64f5). The script half (PR #4177) made a torn read
 * fail loudly instead of erasing; the workflow half this suite
 * pins removes the collision itself: the "Stage batch-numbered
 * search state" step (#4178) copies each batch's state to
 * `search-state-<N>.json` before upload, and the upload path packs
 * the hyphenated `search-state-*.json` glob - the one glob that
 * excludes the flat `search-state.json` the `cp` leaves behind -
 * so every artifact carries a distinct path and
 * `scripts/merge-search-state.mjs`'s existing `search-state-<N>.json`
 * glob finally has per-batch files to deep-merge.
 *
 * This is the homebrew-tap #901 family shape (the
 * `canary-summary-wiring-doc-drift` suite's sibling): the wiring
 * claim was held by nothing, so the runbook's prevention section
 * could silently rot in either direction - a landed staging step
 * still described as pending, or present-tense collision prose
 * while the flat-filename upload is back - with no failing test.
 *
 * Both directions are pinned:
 *
 * - while `cncf-mission-gen.yml` stages the batch-numbered state and
 *   uploads `search-state-*.json`, the runbook's search-state
 *   corruption prevention section must not still claim the collision
 *   is live (the "48 wipe" root cause is fixed at the source);
 * - if the flat `search-state.json` upload path ever returns to the
 *   artifact upload (or the staging step is dropped), the runbook
 *   must go back to describing the collision as an open gap, not
 *   keep claiming it fixed.
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'cncf-mission-gen.yml')
const RUNBOOK = join(REPO_ROOT, 'runbooks', 'incident-response-search-state-corruption.md')
const MERGE_SCRIPT = join(REPO_ROOT, 'scripts', 'merge-search-state.mjs')

/** True when the workflow stages and uploads the batch-numbered state. */
function workflowStagesBatchState(body) {
  // The staged step name is the one #4178 landed ("Stage batch-numbered
  // search state"); the original "Stage batch search state" name on this
  // branch's first push was reconciled onto it in the rebase.
  const hasStagingStep =
    body.includes('Stage batch-numbered search state') &&
    body.includes('search-state-${{ matrix.batch }}.json')
  // The upload path list must name the hyphenated batch-numbered glob.
  // The hyphenless `search-state*.json` still matches the flat
  // `search-state.json` the staging step's `cp` leaves in the working
  // directory (a `*` matches the empty string), so it re-arms the exact
  // 14-writer collision the staging step exists to prevent - only the
  // hyphen excludes the flat file.
  const uploadStep = body.slice(body.indexOf('- name: Upload artifacts'))
  const uploadBlock = uploadStep.slice(0, uploadStep.indexOf('collect:'))
  const uploadsNumbered = /^ {12}search-state-\*\.json$/m.test(uploadBlock)
  const uploadsHyphenless = /^ {12}search-state\*\.json$/m.test(uploadBlock)
  const uploadsFlat = /^ {12}search-state\.json$/m.test(uploadBlock)
  return hasStagingStep && uploadsNumbered && !uploadsFlat && !uploadsHyphenless
}

describe('cncf-mission-gen per-batch search-state wiring', () => {
  const workflow = readFileSync(WORKFLOW, 'utf-8')
  const runbook = readFileSync(RUNBOOK, 'utf-8')
  const merge = readFileSync(MERGE_SCRIPT, 'utf-8')
  const staged = workflowStagesBatchState(workflow)

  it('the merge glob the wiring targets stays defined in the merge script (the citation cannot rot)', () => {
    // The staging step exists precisely to feed this glob; if it is
    // renamed away the workflow comment and this suite both rot.
    expect(merge).toContain("readdirSync('.').filter((f) => /^search-state-\\d+\\.json$/.test(f))")
  })

  it('while the staging wiring is live, the upload step never packs the flat collision filename', () => {
    if (!staged) return // the unwired arm below owns the pending state
    const uploadStep = workflow.slice(workflow.indexOf('- name: Upload artifacts'))
    const uploadBlock = uploadStep.slice(0, uploadStep.indexOf('collect:'))
    expect(uploadBlock).not.toMatch(/^ {12}search-state\.json$/m)
  })

  it('the runbook prevention section describes the collision fix consistent with the wiring state', () => {
    const start = runbook.indexOf('## Prevention')
    if (start === -1) {
      throw new Error(
        'runbook incident-response-search-state-corruption.md lost its Prevention heading; ' +
          'update this suite when the section moves',
      )
    }
    const prevention = runbook.slice(start)
    if (staged) {
      // Wired: the prevention section names the landed per-batch
      // staging (the collision's root-cause fix), not only the
      // fail-loud guard that contains the damage.
      expect(prevention).toContain('Stage batch-numbered search state')
      expect(prevention).toContain('search-state-<N>.json')
      // The hyphenated glob is the detail that carries the fix; the
      // runbook must keep explaining why the hyphenless one re-arms
      // the collision, so a future glob edit cannot silently undo it.
      expect(prevention).toContain('search-state-*.json')
    } else {
      // Unwired: the runbook must present the collision as an open
      // gap, never claim the staging landed while the flat filename
      // still rides every artifact.
      expect(prevention).not.toContain('Stage batch-numbered search state')
    }
  })
})
