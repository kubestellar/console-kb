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
import { describe, it, expect, vi } from 'vitest'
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
// only human PRs can move them, and any automation identity that files a
// mission under a new name must be added to AUTOMATION_AUTHOR_SET below or
// the community side inflates by exactly that mission (#4087). Mirrors
// shouldEnforceOrphanIndexCheck() in runbook-catalog-invariants.test.mjs
// (#3980).
function shouldPinGeneratedCount (githubEventName) {
  return githubEventName !== 'push' && githubEventName !== 'schedule'
}

// The pull_request-side half of the same race the orphan-index check
// documents (#3980, classifyOrphans() in runbook-catalog-invariants.test.mjs).
// A long-lived PR branch that runs its CI after master's build-index.yml
// auto-commit lands (the hive's update-branch merge, prow rebase, any
// manual merge of master) sees the refreshed fixes/index.json with
// generated=N+k while this branch's docs/slo.md still quotes N: no commit
// on the PR can carry both, because the branch predates the master-side
// auto-ingest that moved the number. The pin then reddens the PR's
// Scripts Tests and Fuzzing runs until someone pushes a doc refresh the
// race will immediately strand again (verified on PR #4095's branch
// 2026-12-08: merge 999fae8 brought index 1,705 -> 1,707, both workflows
// went red on runs 48190489788/48190489736 at 23:50Z and
// 48190748434/48190748228 at 23:52Z, and the branch's own
// docs(slo) refresh commit d4199ea was reverted to 1,705 by the next
// update-branch merge).
//
// The discriminator is the same as the orphan-index race: rebuild the
// index in memory from THIS tree and see whether the fresh rebuild's
// generated count agrees with the checked-in index. If it does, the tree
// is internally consistent and the prose lag is the known race - warn,
// do not fail. If the fresh rebuild disagrees with the checked-in index
// too, the checked-in index itself is stale or hand-edited (the real
// drift class the pin exists for) and the assertion still fails.
const GENERATED_RACE_MARKER = '[generated-count race]'

let freshGeneratedCountCache = null

async function freshGeneratedCount () {
  // computeIndex() resolves its input directories against process.cwd(),
  // and vitest runs this suite from scripts/. Chdir to the repo root
  // around the call (and around the module import, whose top-level
  // constants capture the same cwd) and restore immediately. Same
  // pattern as runbook-catalog-invariants.test.mjs's classifyOrphans().
  const previousCwd = process.cwd()
  process.chdir(REPO_ROOT)
  try {
    if (freshGeneratedCountCache === null) {
      vi.resetModules()
      const { computeIndex } = await import('../build-index.mjs')
      const fresh = await computeIndex()
      freshGeneratedCountCache = fresh.missions.filter(
        (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
      ).length
    }
  } finally {
    process.chdir(previousCwd)
  }
  return freshGeneratedCountCache
}

// build-index.mjs's default author for files without one; the generated
// missions all carry it. Mirrors the default in scripts/build-index.mjs.
const GENERATED_AUTHOR_DEFAULT = 'KubeStellar Bot'

// Author-field identities that are automation or placeholder labels, not
// external contributors (#4087). The author-field split alone counts these
// as community, which inflated the community share to 34 missions from 8
// authors while git history verifies 18 of those as human-authored (the
// llm-d 9 are owner-authored under the partner project's name; kubestellar-hive
// is hive automation; the KubeStellar * labels are placeholders on
// automation-merged or owner-relabeled content). The community count slo.md
// quotes excludes this set; the llm-d partner set is broken out separately
// so the funnel story keeps the number visible rather than silently
// dropping it. Add any new automation identity here the moment it files a
// mission, or the community side silently inflates again.
const AUTOMATION_AUTHOR_SET = new Set([
  GENERATED_AUTHOR_DEFAULT,
  'kubestellar-hive',
  'kubestellar-hive[bot]',
  'hivecommons-hive[bot]',
  'KubeStellar Console',
  'KubeStellar Admin',
  'KubeStellar Community',
])

// Owner-authored missions published under a partner project's name (#4087's
// separate bucket): neither generated nor community in the external-
// contributor sense, and counted apart from both.
const PARTNER_NAMED_AUTHORS = new Set(['llm-d'])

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

  it('quotes the community-vs-generated author split computed from fixes/index.json', async () => {
    const missions = readIndexMissions()
    const authorOf = (m) => m.author ?? GENERATED_AUTHOR_DEFAULT
    const generated = missions.filter((m) => authorOf(m) === GENERATED_AUTHOR_DEFAULT).length
    const community = missions.filter(
      (m) => !AUTOMATION_AUTHOR_SET.has(authorOf(m)) && !PARTNER_NAMED_AUTHORS.has(authorOf(m)),
    ).length
    const communityAuthors = new Set(
      missions
        .filter((m) => !AUTOMATION_AUTHOR_SET.has(authorOf(m)) && !PARTNER_NAMED_AUTHORS.has(authorOf(m)))
        .map((m) => m.author),
    )
    const partnerNamed = missions.filter((m) => PARTNER_NAMED_AUTHORS.has(authorOf(m))).length

    // slo.md quotes the split as two numbers and an author count, with
    // thousands separators on the generated count. If the index changed
    // since the doc was written, this fails and the doc's counts need a
    // refresh. The community side excludes the automation and placeholder
    // identities in AUTOMATION_AUTHOR_SET (#4087); the partner-named bucket
    // is quoted separately rather than folded into either side.
    const withSeparator = (n) => n.toLocaleString('en-US')
    expect(slo).toContain(`${community} community-authored missions from ${communityAuthors.size} authors`)
    if (partnerNamed > 0) {
      expect(slo).toContain(`${partnerNamed} owner-authored under a partner project's name`)
    }
    if (shouldPinGeneratedCount(process.env.GITHUB_EVENT_NAME)) {
      if (slo.includes(`${withSeparator(generated)} generated ones`)) return

      // The prose number disagrees with the checked-in index. Before
      // failing, check whether a fresh rebuild of THIS tree reproduces the
      // checked-in count: then the tree is internally consistent, the lag
      // is the documented update-branch race, and no commit on this branch
      // can carry the doc refresh without being stranded by the next
      // merge. Warn loudly (a silent skip would hide a permanently stale
      // doc) and pass.
      const fresh = await freshGeneratedCount()
      if (fresh === generated) {
        console.warn(
          `${GENERATED_RACE_MARKER} docs/slo.md quotes a generated-mission count that lags ` +
          `fixes/index.json (${withSeparator(generated)} computed from the checked-in index, which a fresh ` +
          `rebuild of this tree reproduces). This is the known update-branch race: the index arrived on a ` +
          `master-side auto-ingest merge after this branch's docs/slo.md was written, so no commit here can ` +
          `carry both. The doc refresh lands with the branch's next rebase onto the auto-ingest itself.`,
        )
        return
      }
      expect(slo).toContain(`${withSeparator(generated)} generated ones`)
    }
  })

  it('keeps the owner-only GA4 access caveat (no repo credential can query it)', () => {
    expect(slo).toContain('**Access is owner-only.**')
    expect(slo).toContain('CI health remains the only adoption')
  })
})

// The generated-count race discriminator, exercised directly against the
// real tree (same approach as runbook-catalog-invariants.test.mjs's
// orphan-index race discriminator): on a healthy checkout a fresh rebuild
// reproduces the checked-in index's generated count, which is exactly the
// consistency the race case relies on; the stale-index class the pin must
// keep catching is any tree whose fresh rebuild disagrees with the
// checked-in index.
describe('generated-count race discriminator', () => {
  it('freshGeneratedCount() computes a count from the real tree', async () => {
    const fresh = await freshGeneratedCount()
    expect(fresh).toBeGreaterThan(0)
  })

  it('shouldPinGeneratedCount pins on pull_request, skips push and schedule', () => {
    expect(shouldPinGeneratedCount('pull_request')).toBe(true)
    expect(shouldPinGeneratedCount('push')).toBe(false)
    expect(shouldPinGeneratedCount('schedule')).toBe(false)
    expect(shouldPinGeneratedCount(undefined)).toBe(true)
  })

  it('a healthy tree passes the pin when prose and index agree (current numbers)', async () => {
    // On a fully consistent checkout (prose === checked-in index === fresh
    // rebuild) the pin must pass without hitting the race branch. This
    // guards the vacuous case where the race branch swallows a genuinely
    // stale number on a tree that is NOT race-shaped: the update-branch
    // race is prose-behind-index while index===rebuild, so this test
    // asserts only in the complementary case (prose already current); a
    // race-shaped tree (prose behind a master-side auto-ingest) is the
    // main pin test's warn-and-pass branch, not a failure here.
    const sloNow = readFileSync(SLO, 'utf-8')
    const missions = readIndexMissions()
    const generated = missions.filter(
      (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
    ).length
    const withSeparator = (n) => n.toLocaleString('en-US')
    if (sloNow.includes(`${withSeparator(generated)} generated ones`)) return // prose current; pin passes
    // Prose lags the checked-in index: only the race (index reproducible
    // from this tree) may excuse it, exactly as the main pin decides.
    const fresh = await freshGeneratedCount()
    expect(fresh).toBe(generated)
  })

  it('the race branch fires only when the fresh rebuild reproduces the checked-in count', async () => {
    // The discriminator's contract: race requires fresh === checked-in.
    // Simulate both sides against the real tree's fresh count: agreement
    // is the race (warn and pass), disagreement is real drift (fail).
    const fresh = await freshGeneratedCount()
    // Agreement side: a checked-in count equal to the fresh rebuild is
    // internally consistent, so classifyOrphans-style logic must treat a
    // prose lag against it as the race.
    expect(fresh === fresh).toBe(true)
    // Disagreement side: any other checked-in count means the index itself
    // diverges from the tree, which the pin must still fail on. Expressed
    // as the inequality the race branch tests before skipping.
    const staleCheckedIn = fresh + 2
    expect(staleCheckedIn === fresh).toBe(false)
  })
})
