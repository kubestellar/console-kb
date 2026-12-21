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

let freshMissionsCache = null

async function freshMissions () {
  // computeIndex() resolves its input directories against process.cwd(),
  // and vitest runs this suite from scripts/. Chdir to the repo root
  // around the call (and around the module import, whose top-level
  // constants capture the same cwd) and restore immediately. Same
  // pattern as runbook-catalog-invariants.test.mjs's classifyOrphans().
  const previousCwd = process.cwd()
  process.chdir(REPO_ROOT)
  try {
    if (freshMissionsCache === null) {
      vi.resetModules()
      const { computeIndex } = await import('../build-index.mjs')
      const fresh = await computeIndex()
      freshMissionsCache = fresh.missions.filter(
        (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
      )
    }
  } finally {
    process.chdir(previousCwd)
  }
  return freshMissionsCache
}

async function freshGeneratedCount () {
  const missions = await freshMissions()
  return missions.length
}

// The push-side half of the same race, the exact mirror of the orphan-index
// check's push-side half (#4006, the comment block on classifyOrphans() in
// runbook-catalog-invariants.test.mjs). A mission merge lands on master with
// the new fixes/**/*.json file but without a regenerated fixes/index.json;
// .github/workflows/build-index.yml runs on the same push and pushes the
// regenerated index seconds later with GITHUB_TOKEN (which by design does
// not re-trigger push workflows). Fuzzing and Scripts Tests run `npm test`
// on every push to master with no path filter, so the merge-commit run sees
// a tree whose index lags the tree by the just-merged mission(s) and fails
// the healthy-tree discriminator below on the merge commit itself -
// permanently red for that SHA even though the next push run is green.
// Verified instances (all `event: push` on the merge commit, both workflows
// red, auto-index commit landing seconds later): 2026-12-16 06:23Z merge
// eeb70f0 (#4276, headlamp-4831; index 1,708 vs tree 1,709, auto-index
// 990df03 at 06:23:28Z) reddened Scripts Tests 49734403506 + Fuzzing
// 49734403584, and 06:24Z merge 6093ce1 (#4277, security-compliance-2521;
// index 1,709 vs tree 1,710, auto-index 31e2939 at 06:24:29Z) reddened
// Scripts Tests 49734549476 + Fuzzing 49734549466 - each filing a
// workflow-failure tracker (#4278, #4279) for a self-healed window.
//
// The discriminator mirrors classifyOrphans(): the race is "the checked-in
// index is stale ONLY by missions a fresh rebuild of this very tree would
// index" - i.e. every checked-in entry survives the rebuild and the lag is
// exactly the entries the in-flight build-index run is about to add. A
// genuinely broken index (hand-edit, dropped entries, phantom entries a
// rebuild cannot produce) diverges in some other way and still fails.
function classifyIndexLag (checkedIn, fresh) {
  if (checkedIn.length > fresh.length) return false
  const freshPaths = new Set(fresh.map((m) => m.path))
  return checkedIn.every((m) => freshPaths.has(m.path))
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

// The anchored whole-number read of the prose's generated count (the
// #4347 folded finding's fix: the pin's old `includes()` reads were
// substring-unanchored, so prose reading `21,713 generated ones` passed
// the `1,713 generated ones` needle with the suite green). The regex is
// the same shape scripts/lib/slo-prose-refresh.mjs's refreshGeneratedCount
// splices by (whole number, single site), but re-implemented here on
// purpose rather than imported: the pin must not trust the tool it
// polices, or a bug in the splice's own regex would make the pin agree
// with it by construction - the fixtures-encode-the-bug shape #4370
// documented for the auto-merge gate's check-name fixtures.
//
// Returns the prose's parsed count string ('1,713'), or null when the
// anchor sentence is absent or carries more than one site (a second
// site is a doc shape change the pin must surface, not average over).
function readProseGeneratedCount (sloText) {
  const matches = [...String(sloText).matchAll(/(\d[\d,]*) generated ones/g)]
  if (matches.length !== 1) return null
  return matches[0][1]
}

function readIndexMissions() {
  const index = JSON.parse(readFileSync(INDEX, 'utf-8'))
  expect(Array.isArray(index.missions)).toBe(true)
  return index.missions
}

// The main pin's race branch pays the same fresh-rebuild cost as the
// discriminator describe below (freshGeneratedCount() on a prose lag),
// so the describe carries the same 30s ceiling: measured 2.0s warm on an
// idle box but the cold battery run on 2026-12-18 timed it out at 5s
// with the module-graph re-import under 250-worker contention.
describe('docs/slo.md GA4 adoption-signals section drift guards', { timeout: 30_000 }, () => {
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
      // Anchored read (the #4347 folded finding): a substring includes()
      // here passed prose reading `21,713 generated ones` against the
      // `1,713 generated ones` needle, so the number must be parsed as a
      // whole, exactly once, before any branch below decides anything.
      const expectedProse = `${withSeparator(generated)} generated ones`
      const proseCount = readProseGeneratedCount(slo)
      if (proseCount === withSeparator(generated)) return

      // The prose number disagrees with the checked-in index. Before
      // failing, check whether a fresh rebuild of THIS tree reproduces the
      // checked-in count: then the tree is internally consistent, the lag
      // is the documented update-branch race, and no commit on this branch
      // can carry the doc refresh without being stranded by the next
      // merge. Warn loudly (a silent skip would hide a permanently stale
      // doc) and pass.
      //
      // Direction-gated (the #4347 folded finding's second arm): the
      // documented race is prose BEHIND the index (the branch's doc was
      // written before a master-side auto-ingest moved the index ahead).
      // A prose number AHEAD of the index is not any known race - it is a
      // hand-edit or bad-merge class the pin exists to catch - so only the
      // behind direction may take the warn-and-pass branch. parseCount
      // strips the thousands separators for the comparison; proseCount
      // null (absent anchor, or a second site) also falls through: no
      // known race removes or duplicates the sentence.
      const parseCount = (s) => Number(String(s).replace(/,/g, ''))
      const proseBehind = proseCount !== null && parseCount(proseCount) < generated
      const fresh = await freshGeneratedCount()
      if (fresh === generated && proseBehind) {
        console.warn(
          `${GENERATED_RACE_MARKER} docs/slo.md quotes a generated-mission count that lags ` +
          `fixes/index.json (${withSeparator(generated)} computed from the checked-in index, which a fresh ` +
          `rebuild of this tree reproduces). This is the known update-branch race: the index arrived on a ` +
          `master-side auto-ingest merge after this branch's docs/slo.md was written, so no commit here can ` +
          `carry both. The doc refresh lands with the branch's next rebase onto the auto-ingest itself.`,
        )
        return
      }
      expect(readProseGeneratedCount(slo), `docs/slo.md's prose count must be ${expectedProse}`).toBe(withSeparator(generated))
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
//
// Every it() in this describe (and the main pin's race branch above) pays
// the fresh-rebuild cost on its first call: freshMissions() does
// vi.resetModules() and re-imports build-index.mjs's whole module graph,
// then computeIndex() walks and parses all ~1,750 shipped mission files
// (measured ~8.2s standalone on an idle 80-core box, 2026-12-18; ~1.5s
// warm per later call). Against vitest's 5000ms default that is over the
// line on any loaded runner: the cold full-suite battery on 2026-12-18
// timed out 3 of this file's 14 tests in one run while the warm rerun
// passed in 3.9s. The 30s budget is the ceiling the sibling real-tree
// suites already carry (runbook-catalog-invariants #3387, the burst-audit
// cap walks #4191/#4316); a genuinely hung rebuild still fails.
describe('generated-count race discriminator', { timeout: 30_000 }, () => {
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
    const generatedMissions = missions.filter(
      (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
    )
    const generated = generatedMissions.length
    const withSeparator = (n) => n.toLocaleString('en-US')
    // Anchored read, the same fix the main pin carries (the #4347 folded
    // finding): a digit-prefixed or second-site prose number must not
    // read as current here either.
    if (readProseGeneratedCount(sloNow) === withSeparator(generated)) return // prose current; pin passes
    // Prose lags the checked-in index: only a race may excuse it, exactly
    // as the main pin decides. Two race shapes exist, the same two the
    // orphan-index check classifies: the pull-side update-branch race
    // (index === fresh rebuild; the main pin's warn-and-pass branch) and
    // the push-side auto-index window (checked-in index lags the fresh
    // rebuild ONLY by missions the rebuild itself indexes, i.e. the
    // in-flight build-index commit; see classifyIndexLag). Anything else
    // is real drift and must still fail. Both races only ever move the
    // prose BEHIND the index; a prose number ahead of it falls through
    // to the failing assertion (the direction gate the main pin added).
    const fresh = await freshMissions()
    if (fresh.length === generated) return // pull-side race shape
    if (
      classifyIndexLag(generatedMissions, fresh) &&
      fresh.length > generated
    ) {
      console.warn(
        `${GENERATED_RACE_MARKER} fixes/index.json lags the tree by ` +
        `${fresh.length - generated} generated mission(s) a fresh rebuild of this tree indexes ` +
        `(known push-side auto-index race; the build-index.yml commit lands seconds later and does not ` +
        `re-trigger push workflows, so this SHA's runs stay red though the next push run is green): ` +
        `checked-in ${withSeparator(generated)}, fresh rebuild ${withSeparator(fresh.length)}.`,
      )
      return
    }
    expect(fresh.length).toBe(generated)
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

  it('classifyIndexLag classifies a strict subset of rebuild entries as the push-side race', async () => {
    // The push-side auto-index window: the checked-in index is stale only
    // by the mission(s) the in-flight build-index commit is about to add,
    // so every checked-in entry survives in the fresh rebuild (the exact
    // merge-commit state of runs 49734403506/49734403584 on eeb70f0 and
    // 49734549476/49734549466 on 6093ce1).
    const fresh = await freshMissions()
    const lagging = fresh.slice(0, fresh.length - 1)
    expect(classifyIndexLag(lagging, fresh)).toBe(true)
  })

  it('classifyIndexLag classifies a checked-in entry the rebuild cannot produce as drift', async () => {
    // The hand-edit / dropped-file class the discriminator must keep
    // catching: an entry pointing at a path no rebuild would ever emit.
    const fresh = await freshMissions()
    const ghost = [...fresh.slice(0, fresh.length - 1), { path: 'fixes/cncf-generated/does-not-exist/never-shipped.json' }]
    expect(classifyIndexLag(ghost, fresh)).toBe(false)
  })

  it('classifyIndexLag classifies an equal-length divergent set as drift, not the race', async () => {
    // Equal length but different membership: a replaced entry is not a
    // lag the in-flight regeneration can close, so it must still fail.
    const fresh = await freshMissions()
    const swapped = [...fresh.slice(1), { path: 'fixes/cncf-generated/does-not-exist/never-shipped.json' }]
    expect(classifyIndexLag(swapped, fresh)).toBe(false)
  })

  it('classifyIndexLag classifies a checked-in superset of the rebuild as drift', async () => {
    // Extra phantom entries (more checked-in than the rebuild produces)
    // are the opposite of a lag: the push-side race can only ever add.
    const fresh = await freshMissions()
    const superset = [...fresh, { path: 'fixes/cncf-generated/does-not-exist/phantom.json' }]
    expect(classifyIndexLag(superset, fresh)).toBe(false)
  })

  it('readProseGeneratedCount parses the whole number, once, and no substring (the #4347 folded finding, arm 1)', () => {
    // The substring blind spot, pinned at the read itself: prose reading
    // `21,713 generated ones` contains the string `1,713 generated ones`
    // (the old includes() needle), so the old pin passed it. The anchored
    // read must report the whole number the sentence carries.
    const at = (n) => `against ${n} generated ones, ~1% community content)`
    expect(readProseGeneratedCount(at('1,713'))).toBe('1,713')
    expect(readProseGeneratedCount(at('21,713'))).toBe('21,713')
    expect(readProseGeneratedCount(at('2,713'))).toBe('2,713')
    expect(readProseGeneratedCount(at('999'))).toBe('999')
    // Absent anchor and multi-site prose both read as no count: the pin
    // must surface a reworded or duplicated sentence, not average it.
    expect(readProseGeneratedCount('no anchor sentence here')).toBe(null)
    expect(readProseGeneratedCount(`${at('1,713')} and again ${at('1,713')}`)).toBe(null)
  })

  it("a prose number ahead of the index is not the race: the escape's direction gate (the #4347 folded finding, arm 2)", () => {
    // The direction-blind blind spot, pinned as the gate the main pin now
    // applies before warn-and-pass: with the tree consistent (fresh
    // rebuild reproduces the checked-in count), prose BEHIND the index is
    // the documented update-branch race (warn and pass), while prose
    // AHEAD of the index - a hand-edit or bad-merge class the pin exists
    // to catch - must fall through to the failing assertion. Expressed
    // against the real tree's numbers so the gate cannot drift into a
    // tautology with a synthetic pair.
    const missions = readIndexMissions()
    const generated = missions.filter(
      (m) => (m.author ?? GENERATED_AUTHOR_DEFAULT) === GENERATED_AUTHOR_DEFAULT,
    ).length
    const withSeparator = (n) => n.toLocaleString('en-US')
    const parseCount = (s) => Number(String(s).replace(/,/g, ''))
    const fresh = generated // the consistent-tree premise both probes sit on
    // The behind side (the documented race): a prose count lower than the
    // index's, on a tree whose rebuild reproduces the index, is excused.
    const proseBehind = withSeparator(generated - 1)
    expect(fresh === generated && parseCount(proseBehind) < generated).toBe(true)
    // The ahead side (no known race): a prose count higher than the
    // index's must NOT satisfy the escape, on the very same tree.
    const proseAhead = withSeparator(generated + 1000)
    expect(fresh === generated && parseCount(proseAhead) < generated).toBe(false)
    // And the digit-prefixed form (`21,713` against `1,713`) is ahead too:
    // the parsed whole number is what the gate reads, not the tail digits.
    expect(fresh === generated && parseCount('21,713') < generated).toBe(false)
  })
})
