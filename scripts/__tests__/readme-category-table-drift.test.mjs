/**
 * Drift guard for the category tables against the published catalog
 * (issue #4504; third instance of the hand-maintained-inventory class
 * after #4002/#4009's runbook table and #4045's category-table omission).
 *
 * The catalog's category contract is maintained by hand in four places
 * nothing bound together: README.md's "## Fix Categories" table,
 * CONTRIBUTING.md's category table, the physical fixes/ directory set,
 * and the categories fixes/index.json actually publishes (a mission can
 * override its directory-derived category per docs/fixer-schema.yaml).
 * They had drifted in both directions when this suite landed: three
 * table rows published zero missions (cost-optimization, observability,
 * and workloads, whose one file overrides to storage), while #4045 had
 * earlier found the tables omitting three directories holding 274
 * missions. Same class, same fix shape as the runbook table's gate
 * (scripts/__tests__/readme-runbook-table-drift.test.mjs, the #4009
 * ruling): read the catalog straight from the tree, never from a
 * hand-maintained list.
 *
 * Source of truth here is twofold, because a category is both a place
 * (fixes/<dir>/) and a published label (index category, which overrides
 * can set to a value with no directory):
 *   - the physical directory set under fixes/ (README-only directories
 *     count: they are documented destinations), and
 *   - the category set fixes/index.json publishes.
 * A table row is LIVE when either source carries its category; a row
 * naming neither is dead and fails. A category in either source with no
 * row in either table fails (the #4045 direction). Intentionally empty
 * or override-only categories are recorded with reasons in
 * scripts/category-table-expectations.json (the named-expectations shape
 * scripts/slow-shaped-test-exemptions.json established), so the gate
 * forces the decision the hand-maintained tables never had to make.
 *
 * The suite also pins CATEGORY_TO_DIR's value set (the map the landscape
 * regenerator writes into scripts/catalogs/cncf-projects.mjs): every
 * target must be a fixes/ directory, because the map's consumers would
 * write missions there. Its 'runtime' entry was the founding violation
 * (mapped onto a directory that never existed).
 *
 * Pure filesystem reads; no network, no subprocess, no build. Runs
 * inside the existing Scripts Tests job, so no workflow change.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const README_PATH = join(REPO_ROOT, 'README.md')
const CONTRIBUTING_PATH = join(REPO_ROOT, 'CONTRIBUTING.md')
const FIXES_DIR = join(REPO_ROOT, 'fixes')
const INDEX_PATH = join(REPO_ROOT, 'fixes', 'index.json')
const EXPECTATIONS_PATH = join(__dirname, '..', 'category-table-expectations.json')
const CATALOG_PATH = join(__dirname, '..', 'catalogs', 'cncf-projects.mjs')

/** Extracts the backticked `category/` tokens from README's Fix Categories section. */
function readReadmeCategoryRows(readme = readFileSync(README_PATH, 'utf8')) {
  const match = readme.match(/^## Fix Categories$/m)
  if (!match) return null
  const start = match.index + match[0].length
  const nextHeading = readme.slice(start).match(/^## /m)
  const section = nextHeading ? readme.slice(start, start + nextHeading.index) : readme.slice(start)
  const rows = []
  for (const m of section.matchAll(/`([a-z][a-z0-9-]*)\/`/g)) rows.push(m[1])
  return rows
}

/** Extracts the backticked `category/` tokens from CONTRIBUTING's category table. */
function readContributingCategoryRows(contributing = readFileSync(CONTRIBUTING_PATH, 'utf8')) {
  const rows = []
  for (const m of contributing.matchAll(/\| `([a-z][a-z0-9-]*)\/` \|/g)) rows.push(m[1])
  return rows
}

/** The physical directory set under fixes/ (index.json excluded; it is not a category). */
function listFixesDirectories() {
  return readdirSync(FIXES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/** The category set the published index actually carries. */
function listPublishedCategories() {
  const index = JSON.parse(readFileSync(INDEX_PATH, 'utf8'))
  const cats = new Set()
  for (const m of index.missions) cats.add(m.category)
  return [...cats].sort()
}

/** The named expectations, with the _doc keys stripped. */
function readExpectations() {
  const raw = JSON.parse(readFileSync(EXPECTATIONS_PATH, 'utf8'))
  const strip = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith('_')))
  return {
    emptyRows: strip(raw.readme_category_rows || {}),
    overrideCategories: strip(raw.published_override_categories || {}),
  }
}

describe('README + CONTRIBUTING category tables vs the catalog (drift guard)', { timeout: 30_000 }, () => {
  it('README has a "## Fix Categories" section to guard', () => {
    expect(readReadmeCategoryRows()).not.toBeNull()
  })

  it('CONTRIBUTING has a category table to guard', () => {
    expect(readContributingCategoryRows().length).toBeGreaterThan(0)
  })

  it('the two tables agree on their row set (README is the superset carrier)', () => {
    const readme = readReadmeCategoryRows()
    const contributing = readContributingCategoryRows()
    const missingInContributing = readme.filter((c) => !contributing.includes(c))
    expect(
      missingInContributing,
      `categories in README's table but not CONTRIBUTING's (the tables document the same catalog; keep them in the same PR): ${missingInContributing.join(', ')}`,
    ).toEqual([])
  })

  it('every table row names a category the catalog carries (directory or published), or is a recorded named-empty row', () => {
    const { emptyRows } = readExpectations()
    const dirs = listFixesDirectories()
    const published = listPublishedCategories()
    const rows = [...new Set([...readReadmeCategoryRows(), ...readContributingCategoryRows()])]
    const dead = rows.filter((c) => !dirs.includes(c) && !published.includes(c) && !(c in emptyRows))
    expect(
      dead,
      `table rows naming a category no fixes/ directory carries and no published mission uses (either add missions, remove the row, or record it in scripts/category-table-expectations.json with its reason): ${dead.join(', ')}`,
    ).toEqual([])
  })

  it('every live category (directory with content, or published) has a row in both tables', () => {
    const { overrideCategories } = readExpectations()
    const rows = new Set([...readReadmeCategoryRows(), ...readContributingCategoryRows()])
    const dirs = readdirSync(FIXES_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      // a directory is "live" when it holds at least one mission file, not just a README
      .filter((e) =>
        readdirSync(join(FIXES_DIR, e.name)).some((f) => f.endsWith('.json') || f.endsWith('.yaml') || f.endsWith('.yml')),
      )
      .map((e) => e.name)
    const published = listPublishedCategories().filter((c) => c !== 'runbook' && !(c in overrideCategories))
    const missing = [...new Set([...dirs, ...published])].filter((c) => !rows.has(c))
    expect(
      missing,
      `live categories with no row in the category tables (add a row in the same PR that adds the category; the runbook category is index-internal and recorded override categories are exempt, both by design): ${missing.join(', ')}`,
    ).toEqual([])
  })

  it('every published override category (no directory of the same name) is recorded in the expectations file', () => {
    const { overrideCategories } = readExpectations()
    const dirs = new Set(listFixesDirectories())
    const overrides = listPublishedCategories().filter((c) => c !== 'runbook' && !dirs.has(c))
    const unrecorded = overrides.filter((c) => !(c in overrideCategories))
    expect(
      unrecorded,
      `published categories with no fixes/ directory must be recorded in scripts/category-table-expectations.json's published_override_categories with their declaring mission (docs/fixer-schema.yaml's publish-category override): ${unrecorded.join(', ')}`,
    ).toEqual([])
  })

  it('every named-empty expectation still names a category a table row carries (no stale entries)', () => {
    const { emptyRows } = readExpectations()
    const rows = new Set([...readReadmeCategoryRows(), ...readContributingCategoryRows()])
    const stale = Object.keys(emptyRows).filter((c) => !rows.has(c))
    expect(
      stale,
      `named-empty expectations whose category no table row carries (remove the entry with the row): ${stale.join(', ')}`,
    ).toEqual([])
  })

  it('a named-empty category that has since gained published missions is stale (remove the entry)', () => {
    const { emptyRows } = readExpectations()
    const published = new Set(listPublishedCategories())
    const gained = Object.keys(emptyRows).filter((c) => published.has(c))
    expect(
      gained,
      `named-empty expectations whose category now publishes missions (the emptiness reason is stale; remove the entry so the row is guarded as live): ${gained.join(', ')}`,
    ).toEqual([])
  })

  it('the expectations file exists and parses (its absence fails the row checks above)', () => {
    expect(existsSync(EXPECTATIONS_PATH)).toBe(true)
  })
})

describe('CATEGORY_TO_DIR value set vs the fixes/ directory set (#4504 founding violation: runtime)', () => {
  it("every map target is a fixes/ directory the tables document (or the map's own row is recorded)", () => {
    const { emptyRows } = readExpectations()
    const src = readFileSync(CATALOG_PATH, 'utf8')
    const match = src.match(/export const CATEGORY_TO_DIR = \{([\s\S]*?)\n\}/)
    expect(match, 'scripts/catalogs/cncf-projects.mjs must keep an exportable CATEGORY_TO_DIR literal').not.toBeNull()
    const dirs = new Set(listFixesDirectories())
    const rows = new Set([...readReadmeCategoryRows(), ...readContributingCategoryRows()])
    const bad = []
    for (const m of match[1].matchAll(/'([^']+)':\s*'([^']+)'/g)) {
      const [, , target] = m
      if (!dirs.has(target) && !rows.has(target) && !(target in emptyRows)) bad.push(target)
    }
    expect(
      bad,
      `CATEGORY_TO_DIR targets that are neither a fixes/ directory, a documented table row, nor a recorded named-empty category (its consumers would write missions into an undocumented place; remap the entry in scripts/fetch-cncf-landscape.mjs's footer emission and regenerate): ${bad.join(', ')}`,
    ).toEqual([])
  })
})
