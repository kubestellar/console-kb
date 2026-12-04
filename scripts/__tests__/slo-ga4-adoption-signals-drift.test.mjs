/**
 * Documentation-drift invariants for docs/slo.md's "User-facing adoption
 * signals (GA4, via kubestellar/console)" section.
 *
 * That section makes four verifiable claims, and each can silently rot:
 *
 *   1. The ksc_fixer_* GA4 events it tables exist in the console repo's
 *      emitter module. The emitter is in another repository, so this test
 *      cannot read it; what it CAN pin is that this repo names the events
 *      consistently with the set the console's MissionContentViewer wiring
 *      actually fires (viewed, imported, import_error, link_copied, search,
 *      search_done). If the console renames or removes an event, the
 *      companion constant here and the slo.md table must be updated in the
 *      same change — this test forces someone to notice.
 *   2. The emitter file path it links
 *      (web/src/lib/analytics-events/missions.ts) is the one the console
 *      uses; the constant below mirrors it so a rename there shows up as
 *      a review prompt, not a stale link.
 *   3. The community-vs-generated author split it quotes is computed from
 *      THIS repository's fixes/index.json, which is on disk: the counts in
 *      slo.md must match a fresh computation. The split drifts as missions
 *      are merged, so this test recomputes it every run.
 *   4. The section exists at all (a deletion of the section is a regression
 *      of the finding in #3973).
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const INDEX = join(REPO_ROOT, 'fixes', 'index.json')

// GA4 events the console emits for KB fixer consumption. Mirrored from
// kubestellar/console's web/src/lib/analytics-events/missions.ts. Keep in
// sync with that module's send('ksc_fixer_...') call set for the fixer
// lifecycle: search, search_done, browsed, viewed, imported, import_error,
// link_copied, github_link.
const CONSOLE_FIXER_EVENTS = [
  'ksc_fixer_search',
  'ksc_fixer_search_done',
  'ksc_fixer_browsed',
  'ksc_fixer_viewed',
  'ksc_fixer_imported',
  'ksc_fixer_import_error',
  'ksc_fixer_link_copied',
  'ksc_fixer_github_link',
]

// The console-side module path slo.md links for the emitter reference.
const EMITTER_MODULE = 'web/src/lib/analytics-events/missions.ts'

// The generated-mission count in fixes/index.json is refreshed by automation
// after every mission ingest (build-index.yml re-commits the index on push;
// platform-install-gen.yml regenerates it 4x daily), so the generated half of
// the split is only consistent with docs/slo.md prose inside a pull_request,
// where both files come from the same tree and a human can refresh the doc in
// the same change. Community count and author set still pin on every event:
// only human PRs can move them (automation authors every mission it ingests
// as 'KubeStellar Bot'). Mirrors shouldEnforceOrphanIndexCheck() in
// runbook-catalog-invariants.test.mjs (#3980).
function shouldPinGeneratedCount (githubEventName) {
  return githubEventName !== 'push' && githubEventName !== 'schedule'
}

// build-index.mjs's default author for files without one; the generated
// missions all carry it. Mirrors the default in scripts/build-index.mjs.
const GENERATED_AUTHOR_DEFAULT = 'KubeStellar Bot'

function readIndexMissions() {
  const index = JSON.parse(readFileSync(INDEX, 'utf-8'))
  expect(Array.isArray(index.missions)).toBe(true)
  return index.missions
}

describe('docs/slo.md GA4 adoption-signals section drift guards', () => {
  const slo = readFileSync(SLO, 'utf-8')

  it('keeps the user-facing adoption-signals section (#3973)', () => {
    expect(slo).toContain('## User-facing adoption signals (GA4, via kubestellar/console)')
    // The framing the section exists to correct: slo.md must no longer
    // claim CI health is the closest user-facing signal without the
    // GA4 qualifier introduced by the section.
    expect(slo).toContain('CI health is the closest signal queryable from *inside* this repository')
  })

  it('links the console emitter module by its real path', () => {
    expect(slo).toContain(EMITTER_MODULE)
  })

  it('tables the fixer lifecycle events with their parameters', () => {
    for (const event of [
      'ksc_fixer_viewed',
      'ksc_fixer_imported',
      'ksc_fixer_import_error',
      'ksc_fixer_link_copied',
      'ksc_fixer_search',
      'ksc_fixer_search_done',
    ]) {
      expect(slo).toContain(`\`${event}\``)
    }
    // Parameters named in the table must include the error detail fields
    // the import-error event carries.
    expect(slo).toContain('`error_count`')
    expect(slo).toContain('`first_error`')
  })

  it('names only events the console fixer set actually defines', () => {
    // Every ksc_fixer_ event slo.md mentions must be in the mirrored set.
    const mentioned = slo.match(/ksc_fixer_\w+/g) ?? []
    for (const event of new Set(mentioned)) {
      expect(CONSOLE_FIXER_EVENTS).toContain(event)
    }
  })

  it('quotes the community-vs-generated author split computed from fixes/index.json', () => {
    const missions = readIndexMissions()
    const generated = missions.filter(
      (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
    ).length
    const community = missions.length - generated
    const communityAuthors = new Set(
      missions
        .filter((m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) !== GENERATED_AUTHOR_DEFAULT)
        .map((m) => m.author),
    )

    // slo.md quotes the split as two numbers and an author count, with
    // thousands separators on the generated count. If the index changed
    // since the doc was written, this fails and the doc's counts need a
    // refresh.
    const withSeparator = (n) => n.toLocaleString('en-US')
    expect(slo).toContain(`${community} community-authored missions from ${communityAuthors.size} authors`)
    if (shouldPinGeneratedCount(process.env.GITHUB_EVENT_NAME)) {
      expect(slo).toContain(`${withSeparator(generated)} generated ones`)
    }
  })

  it('keeps the owner-only GA4 access caveat (no repo credential can query it)', () => {
    expect(slo).toContain('**Access is owner-only.**')
    expect(slo).toContain('CI health remains the only adoption')
  })
})
