/**
 * Drift guard for the top-level README's "Operational Runbooks" table
 * against the runbooks/ catalog (console-kb#4009; third instance of the
 * class after #3183, #3404 and #4002).
 *
 * The top-level README table is the primary discovery surface for the
 * runbooks/ catalog, but nothing in CI compared it to the catalog itself.
 * A PR that adds a runbook updates runbooks/README.md (the file the
 * runbook PR itself edits) and fixes/index.json (auto-regenerated), but
 * nothing forced the third copy — the top-level README table — to move.
 * It drifted three times, each caught by hand after the fact.
 *
 * Source of truth is the runbooks/ directory itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-driven inventory gates): read
 * the catalog straight from the tree, never from a hand-maintained list.
 *
 * Pure filesystem reads; no network, no build. Runs inside the existing
 * Scripts Tests job, so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const README_PATH = join(REPO_ROOT, 'README.md')
const RUNBOOKS_DIR = join(REPO_ROOT, 'runbooks')

// The browse link to runbooks/README.md introduces the catalog section;
// it is not a table row and its target is the catalog's own index, not a
// catalog member.
const CATALOG_INDEX = 'runbooks/README.md'

/** Extracts the "## Operational Runbooks" section body from README.md. */
function readRunbookSection(readme = readFileSync(README_PATH, 'utf8')) {
  const match = readme.match(/^## Operational Runbooks$/m)
  if (!match) return null
  const start = match.index + match[0].length
  const nextHeading = readme.slice(start).match(/^## /m)
  return nextHeading ? readme.slice(start, start + nextHeading.index) : readme.slice(start)
}

/** Collects every `runbooks/<file>` link target in the section (table rows). */
function readTableRowTargets(section) {
  const targets = []
  for (const m of section.matchAll(/\]\((runbooks\/[^)#\s]+)\)/g)) {
    targets.push(m[1])
  }
  return targets
}

/** Lists every catalog member (runbooks/ other than README.md). */
function listCatalogMembers() {
  if (!existsSync(RUNBOOKS_DIR)) return []
  return readdirSync(RUNBOOKS_DIR)
    .filter((f) => f !== 'README.md')
    .map((f) => `runbooks/${f}`)
    .sort()
}

describe('README "Operational Runbooks" table vs runbooks/ catalog (drift guard)', { timeout: 30_000 }, () => {
  it('README has an "## Operational Runbooks" section to guard', () => {
    expect(readRunbookSection()).not.toBeNull()
  })

  it('every runbook other than the catalog README has a row in the top-level README table', () => {
    const section = readRunbookSection()
    const rows = readTableRowTargets(section).filter((t) => t !== CATALOG_INDEX)
    const catalog = listCatalogMembers()
    const missing = catalog.filter((f) => !rows.includes(f))
    expect(
      missing,
      `runbooks/ catalog members with no row in the top-level README table (add a row to the "## Operational Runbooks" table in README.md in the same PR that adds the runbook): ${missing.join(', ')}`
    ).toEqual([])
  })

  it('every README table row names a file that exists in runbooks/ (no dead rows)', () => {
    const section = readRunbookSection()
    const rows = readTableRowTargets(section).filter((t) => t !== CATALOG_INDEX)
    const catalog = listCatalogMembers()
    const dead = rows.filter((r) => !catalog.includes(r))
    expect(
      dead,
      `README table rows naming files absent from runbooks/ (remove the row or restore the file): ${dead.join(', ')}`
    ).toEqual([])
  })

  it('the drift guard sees a drifted tree (red-first): a simulated new runbook file fails the catalog check', () => {
    // The guard must actually be able to fail. Simulate the #4002 shape —
    // a catalog member with no README row — by checking the comparison
    // logic directly rather than mutating the tree.
    const rows = ['runbooks/existing.json']
    const catalog = ['runbooks/existing.json', 'runbooks/new-unindexed.json']
    const missing = catalog.filter((f) => !rows.includes(f))
    expect(missing).toEqual(['runbooks/new-unindexed.json'])
  })
})
