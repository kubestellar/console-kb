/**
 * cncf-projects-regeneration-enrichment-drift.test.mjs
 *
 * Drift test pinning the curation gap between what
 * scripts/fetch-cncf-landscape.mjs's regeneration pipeline emits and
 * what the tracked scripts/catalogs/cncf-projects.mjs actually carries.
 *
 * The catalogs/README.md provenance row for cncf-projects.mjs says
 * "Regenerated. Do not hand-edit - rerun the fetch script instead."
 * But the tracked catalog carries hand-maintained enrichment the
 * renderer never emits:
 *
 *   - `sources:` blocks (31 entries at test-authoring time): the
 *     per-project knowledge-source targeting that
 *     sources/stackoverflow.mjs (`project.sources?.stackoverflow?.tags`)
 *     and sources/reddit.mjs (`project.sources?.reddit?.subreddits`)
 *     consume on every generation run;
 *   - `parentProject:` fields (12 entries): the sub-project grouping
 *     the catalog invariants suites pin
 *     (cncf-projects-invariants.test.mjs, catalog-invariants.test.mjs).
 *
 * None of that survives a regeneration: runCli's pipeline renders
 * exactly name/repo/maturity/category per entry and overwrites the
 * whole file, so following the README's own instruction ("rerun the
 * fetch script") silently wipes ~40 entries' curation - the daily
 * generators then fall back to `[project.name]` tags and default
 * subreddits, and the parentProject invariants suites fail on the
 * next run against a regenerated catalog.
 *
 * This suite does NOT fix the pipeline (that is the tracked issue's
 * deliverable). It locks the current curation census in place so the
 * gap is a named, counted fact rather than an invisible cliff:
 *
 *   1. the enrichment census (entries carrying sources, entries
 *      carrying parentProject) can only shrink deliberately - each
 *      drop is a curation loss this suite names;
 *   2. the renderer still emits none of it - the moment
 *      renderCncfProjectsModule learns to carry sources or
 *      parentProject through a regeneration, the corresponding census
 *      assertion below must be flipped in the same PR (the same shape
 *      the wiring doc-drift suites use for pending workflow halves);
 *   3. the README's "do not hand-edit" instruction keeps naming the
 *      fetch script as the regeneration path, so a future reader who
 *      follows it lands on this suite when the wipe happens.
 *
 * Pure module imports + string reads: no network, no spawn, no
 * writes. The catalog import is the same shape every
 * catalog-invariants suite uses.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CNCF_PROJECTS } from '../catalogs/cncf-projects.mjs'
import {
  parseLandscapeItems,
  toCncfProjects,
  renderCncfProjectsModule,
} from '../fetch-cncf-landscape.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const CATALOG_PATH = join(REPO_ROOT, 'scripts', 'catalogs', 'cncf-projects.mjs')
const CATALOGS_README = join(REPO_ROOT, 'scripts', 'catalogs', 'README.md')

/**
 * The recorded curation census (the recorded-broken-state convention
 * the wiring doc-drift suites use). Each number is the count of
 * tracked-catalog entries carrying that enrichment at test-authoring
 * time. A regeneration that wipes curation drops a count below its
 * floor and this suite reddens with the entry list; a deliberate
 * curation removal updates the floor in the same PR.
 */
const RECORDED_SOURCES_CENSUS = 31
const RECORDED_PARENT_PROJECT_CENSUS = 12

describe('cncf-projects regeneration enrichment drift', () => {
  const catalogSource = readFileSync(CATALOG_PATH, 'utf8')

  it('the tracked catalog carries the recorded sources-block census (a wipe drops below it)', () => {
    const withSources = CNCF_PROJECTS.filter(p => p.sources && Object.keys(p.sources).length > 0)
    expect(
      withSources.map(p => p.name).sort(),
      'the tracked catalog lost sources: blocks (a regeneration wipe, or a deliberate curation removal that must update RECORDED_SOURCES_CENSUS in the same PR)',
    ).toHaveLength(RECORDED_SOURCES_CENSUS)
  })

  it('the tracked catalog carries the recorded parentProject census (a wipe drops below it)', () => {
    const withParent = CNCF_PROJECTS.filter(p => typeof p.parentProject === 'string')
    expect(
      withParent.map(p => p.name).sort(),
      'the tracked catalog lost parentProject: fields (a regeneration wipe, or a deliberate curation removal that must update RECORDED_PARENT_PROJECT_CENSUS in the same PR)',
    ).toHaveLength(RECORDED_PARENT_PROJECT_CENSUS)
  })

  it('the renderer emits none of the enrichment (both census assertions flip in the same PR that teaches it to carry them)', () => {
    // A fixture landscape with an entry carrying would-be enrichment
    // is impossible (the landscape yaml has no such fields), so the
    // honest shape is: render a fixture list and pin that neither
    // field can appear in the output the pipeline writes.
    const items = parseLandscapeItems([
      '        - item:',
      '          name: Prometheus',
      '          repo_url: https://github.com/prometheus/prometheus',
      '          project: graduated',
      '        - item:',
      '          name: Argo Workflows',
      '          repo_url: https://github.com/argoproj/argo-workflows',
      '          project: graduated',
    ].join('\n'))
    const unique = toCncfProjects(items)
    const rendered = renderCncfProjectsModule(unique, '2026-12-27T00:00:00.000Z')

    expect(rendered).toContain('export const CNCF_PROJECTS = [')
    // While the pipeline wipes enrichment, its output carries neither
    // key - the exact cliff this suite counts. Flip these two pins in
    // the same PR that makes a regeneration preserve (or re-derive)
    // curation.
    expect(rendered).not.toContain('sources:')
    expect(rendered).not.toContain('parentProject:')
  })

  it('the tracked catalog source itself carries enrichment the renderer shape has no token for', () => {
    // The tracked file is plain source: its enrichment survives as
    // literal text the renderer never writes. This pins the shape at
    // the text level so a renderer change that starts emitting a
    // same-named key cannot silently collide with hand curation.
    expect(catalogSource).toMatch(/sources:\s*\{/)
    expect(catalogSource).toMatch(/parentProject:\s*['"]/)
  })

  it('the catalogs README still names the fetch script as the regeneration path (the instruction that lands a reader on this suite)', () => {
    const readme = readFileSync(CATALOGS_README, 'utf8')
    expect(readme).toContain('fetch-cncf-landscape.mjs')
    expect(readme).toContain('Do not hand-edit')
  })
})
