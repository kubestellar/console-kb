/**
 * search-state-merge-summary-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the merge CLI's record to its wiring state and
 * its doc homes.
 *
 * `scripts/merge-search-state.mjs` emits the bounded
 * `search-state-merge-summary` record (status, base_projects,
 * batch_files, batch_parse_failures, merged_projects) so the dedup
 * ledger's merge step - the surface issue #4176's wipe incident lives
 * on - leaves a machine-readable line on every path: the healthy
 * merge, the #3568 self-heal, and the #4176 guard-tripped exit 1
 * (emit-before-exit). The mode's behavior is tested in-process in
 * `scripts/__tests__/merge-search-state-cli.test.mjs` and its lib
 * builder in `scripts/__tests__/search-state-merge.test.mjs`; this
 * suite holds the surrounding claims:
 *
 * - the workflow step that invokes the script stays wired (unlike the
 *   lint-summary/scan-summary families, whose workflow halves needed a
 *   workflows-capable lane, the merge step has invoked the script
 *   since #3197, so this record needed NO workflow edit at all - the
 *   drift a workflow rename could introduce is the step losing its
 *   `node scripts/merge-search-state.mjs` line, which would strand
 *   the record the same way);
 * - the event stays registered in the renderer's KNOWN_EVENTS (an
 *   unregistered event is silently dropped, the #3978 class the
 *   registry-drift suite guards from the emit side; this pins the
 *   render side);
 * - the slo.md entry documenting the gap family names the record;
 * - the search-state-corruption runbook's Prevention section keeps
 *   describing the merge step's observability truthfully.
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
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const WORKFLOW = join(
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
const CLI = join(REPO_ROOT, 'scripts', 'merge-search-state.mjs')
const LIB = join(REPO_ROOT, 'scripts', 'lib', 'search-state-merge.mjs')

/**
 * The twelfth-gap entry's own slice of docs/slo.md: from the entry's
 * opening anchor to the References heading that follows it. The slo.md
 * assertions read only this slice so another entry's wording cannot
 * trip them (the #4096 collision class).
 *
 * The anchor uses the entry's past tense ("existed") because the entry
 * documents a CLOSED gap - the landed record - the same present-tense
 * landed shape the eighth-through-eleventh entries carry after their
 * flips.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the scan-summary suite's slice uses.
 */
function mergeEntrySlice(slo) {
  const start = slo.indexOf('A twelfth gap of the same family existed')
  const end = slo.indexOf('## References')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'search-state-merge entry anchors missing or out of order in docs/slo.md; ' +
        'update mergeEntrySlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('search-state-merge-summary wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const entry = mergeEntrySlice(slo)
  const workflow = readFileSync(WORKFLOW, 'utf-8')
  const runbook = readFileSync(RUNBOOK, 'utf-8')
  const cli = readFileSync(CLI, 'utf-8')
  const lib = readFileSync(LIB, 'utf-8')

  it('the workflow step stays wired: cncf-mission-gen.yml invokes the merge CLI', () => {
    // The record rides the step that already runs the script - the
    // whole reason this gap needed no workflows-capable lane. A
    // workflow rename or step rewrite that drops the invocation
    // strands the record; this pin fails the suite there.
    expect(workflow).toContain('node scripts/merge-search-state.mjs')
  })

  it('the CLI keeps its emit site and the lib keeps the record builder it cites', () => {
    expect(cli).toContain("log.summary('search-state-merge-summary'")
    expect(lib).toContain('export function buildMergeSummaryRecord')
    expect(lib).toContain('export const SEARCH_STATE_MERGE_ROWS')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'search-state-merge-summary'")
    expect(renderer).toContain('SEARCH_STATE_MERGE_ROWS')
  })

  it('the slo.md gap entry names the record and the counts it carries', () => {
    expect(entry).toContain('search-state-merge-summary')
    expect(entry).toContain('scripts/merge-search-state.mjs')
    expect(entry).toContain('batch_parse_failures')
    // The landed state is claimed present-tense, anchored to the
    // record name (the #4096 collision-class rule).
    expect(entry).not.toMatch(/No workflow step invokes the[\s\S]*?scripts\/merge-search-state\.mjs/)
  })

  it('the search-state-corruption runbook keeps describing the merge step observability truthfully', () => {
    // The runbook's Prevention section says the merge's job-summary
    // warning covers corrupt-base detection; with the record landed,
    // the section must also name the structured line the healthy and
    // self-heal paths now leave, so a triage reading the runbook
    // finds the record it can grep.
    expect(runbook).toContain('search-state-merge-summary')
  })
})
