/**
 * runbook-spec-count-drift.test.mjs
 *
 * Drift guard pinning the incident-response runbook index's spec-count
 * claim to the prevention-specs.md inventory it describes.
 *
 * The finding (verified live 2026-12-12 on master 1890f6d5): the split
 * runbook's index
 * (runbooks/incident-response-scheduled-workflow-failure/README.md)
 * carries a "specs 1-11" range in its prevention-specs.md row, while
 * prevention-specs.md itself carries 12 specs - spec 12 (the canary
 * outcome-record step) landed 2026-12-11 through the #4173/#4183
 * chain without the index row moving, and nothing in CI compares the
 * two. The row had been correct for exactly one day: it was bumped
 * 1-10 -> 1-11 by the spec-11 PR (#4156/#4157), proving the bump is a
 * manual step each spec PR must remember.
 *
 * This is the same hand-maintained-copy class the top-level README's
 * runbook table drifted three times on (#4009's founding instance,
 * readme-runbook-table-drift.test.mjs), and the fix is the same
 * ruling shape (kubestellar-mcp#1400): derive the inventory from the
 * source of truth at test time instead of pinning a number. The
 * source of truth is prevention-specs.md's own `### Spec N:` headings,
 * so a spec 13 landing (open PR #4181) makes the derived count 13 and
 * the README row must say 1-13 in the same PR - or this suite reds.
 *
 * Both directions are pinned:
 *
 *   - a row whose upper bound is LOWER than the highest spec number
 *     (the live drift: 1-11 over 12 specs) fails, so a spec can never
 *     land without its index row moving;
 *   - a row whose upper bound is HIGHER than the highest spec number
 *     fails too, so a retired or renumbered spec cannot leave the
 *     index claiming coverage that does not exist.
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
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const INDEX = join(RUNBOOK_DIR, 'README.md')
const SPECS = join(RUNBOOK_DIR, 'prevention-specs.md')

/**
 * The highest spec number prevention-specs.md carries, derived from
 * its own `### Spec N:` headings. Exits the test process loudly when
 * no spec heading exists at all: an empty inventory would otherwise
 * make every derived assertion vacuously satisfiable.
 * @returns {number}
 */
function highestSpecNumber() {
  const specs = readFileSync(SPECS, 'utf8')
  const numbers = [...specs.matchAll(/^### Spec (\d+):/gm)].map((m) =>
    Number(m[1]),
  )
  if (numbers.length === 0) {
    throw new Error(
      'no "### Spec N:" headings found in prevention-specs.md; ' +
        'update highestSpecNumber() when the spec inventory moves',
    )
  }
  return Math.max(...numbers)
}

/** The index row's "specs 1-N" upper bound, or null when absent. */
function indexRowSpecCount() {
  const index = readFileSync(INDEX, 'utf8')
  const row = index
    .split('\n')
    .find((line) => line.includes('](./prevention-specs.md)'))
  if (row === undefined) {
    throw new Error(
      'the prevention-specs.md row is missing from the runbook index ' +
        '(runbooks/incident-response-scheduled-workflow-failure/README.md); ' +
        'update indexRowSpecCount() when the index table moves',
    )
  }
  const match = row.match(/specs 1-(\d+)/)
  return match === null ? null : Number(match[1])
}

describe('runbook index spec-count drift guards', () => {
  const highest = highestSpecNumber()
  const claimed = indexRowSpecCount()

  it('the index row carries a "specs 1-N" claim at all', () => {
    // A future rewrite of the row that drops the range (e.g. to a bare
    // "the prevention specs") must be a deliberate change that also
    // updates this suite, not a silent loss of the only count the
    // index carries.
    expect(claimed).not.toBeNull()
  })

  it('the index row counts every spec prevention-specs.md carries (the live drift: 1-11 over 12)', () => {
    // A spec landing without its index bump reads here as claimed <
    // highest: the row understates the inventory it points at. The
    // founding instance: spec 12 landed 2026-12-11 while the row still
    // said 1-11.
    expect(
      claimed,
      `prevention-specs.md carries ${highest} specs but the index row ` +
        `counts fewer; bump the "specs 1-N" range in ` +
        `runbooks/incident-response-scheduled-workflow-failure/README.md`,
    ).toBeGreaterThanOrEqual(highest)
  })

  it('the index row claims no spec prevention-specs.md lacks', () => {
    // The other direction: a retired or renumbered spec must not leave
    // the row claiming coverage that does not exist.
    expect(
      claimed,
      `the index row counts ${claimed} specs but prevention-specs.md ` +
        `carries only ${highest}; the row overstates the inventory`,
    ).toBeLessThanOrEqual(highest)
  })

  it('the specs are numbered contiguously from 1 (a gap means the range is not a range)', () => {
    // The row's "1-N" shape only describes the inventory when the
    // numbers really run 1..N: a renumbering that leaves a gap (say 1-9
    // and 11-12 after retiring 10) makes the row wrong in a way the
    // max-based assertions above cannot see.
    const specs = readFileSync(SPECS, 'utf8')
    const numbers = [...specs.matchAll(/^### Spec (\d+):/gm)]
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b)
    expect(numbers).toEqual(
      Array.from({ length: numbers.length }, (_, i) => i + 1),
    )
  })
})
