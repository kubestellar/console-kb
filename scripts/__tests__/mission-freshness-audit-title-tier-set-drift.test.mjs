import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * mission-freshness-audit-title-tier-set-drift.test.mjs
 *
 * Drift guard holding the filing step's issue-title tier set to the
 * renderer's action-tier vocabulary, across the spec's three homes:
 * the runbook spec-6 YAML block (the durable spec a workflows-capable
 * lane applies from), the live workflow step (what actually runs
 * Monday 07:30 UTC), and `renderTierBody`'s TIER_COLUMNS (what the
 * body renders a table per tier for).
 *
 * The defect this suite was filed against: the title line as it runs
 * names only three of the five action tiers (`stale-chart`,
 * `stale-app`, `unknown`), omitting `broken` and
 * `behind-prerelease`. The omission is invisible while both omitted
 * tiers hold zero rows - `auditCatalog` builds `counts` only from
 * the tiers that occur, so `// 0` folds an absent tier to a zero -
 * but the first week either recurs, the tracker files a title that
 * reads those tiers as zero while its own body carries their N-row
 * tables, and a triager scanning the issue list reads "all zero" on
 * a growing worklist.
 *
 * Both recurrence vectors are live, not hypothetical:
 *
 *   - `broken`: a merged mission whose pinned chart version does not
 *     resolve against its chart index lands there (the merge-time
 *     content validation probes the repo URL for reachability, never
 *     the pin against the index - scripts/mission-content-
 *     validation.mjs's probe loop);
 *   - `behind-prerelease`: a mission pinned below a prerelease latest
 *     (the catalog carries one mission at a prerelease-latest pin
 *     today: install-tremor.json at v0.13.0-rc.33, currently
 *     classified `current`; any upstream release above it moves the
 *     row to `behind-prerelease`).
 *
 * The arms:
 *
 *   1. the runbook YAML block's TITLE line names EXACTLY the
 *      renderer's action-tier set (the spec is the corrected form a
 *      workflows-capable lane applies from - it must be complete
 *      now, not after the recurrence);
 *   2. the runbook's exactness sentence names the same set the
 *      runbook block carries (the sentence that claimed exactness
 *      while the title named a subset is the state this suite
 *      exists to prevent from returning);
 *   3. the live workflow's TITLE line: while it still carries the
 *      narrower three-tier set, the runbook must carry the
 *      pending-widening banner (the pending/applied convention
 *      mission-freshness-audit-spec6-yaml-drift.test.mjs
 *      established); once the widening lands, the workflow line and
 *      the runbook block must agree tier-for-tier (byte identity is
 *      pinned by the spec6-yaml-drift suite; this suite pins the
 *      tier SET equality so a future sixth action tier added to the
 *      renderer fails here the day it lands, naming the tier the
 *      title is missing);
 *   4. every tier the title names keeps its `// 0` default (an
 *      absent tier is a zero, never a `jq -r` null - the
 *      pre-correction `broken=null` defect this guard class exists
 *      for);
 *   5. the dedup prefix `Catalog freshness:` survives any rewording.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOW = join(
  REPO_ROOT, '.github', 'workflows', 'mission-freshness-audit.yml',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'mission-freshness-audit.mjs')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)

/** Every "TITLE="Catalog freshness:..." line in a text, with its source. */
function catalogTitleLines(text) {
  const lines = text.split('\n').filter((l) => l.includes('TITLE="Catalog freshness:'))
  if (lines.length === 0) {
    throw new Error(
      'no TITLE="Catalog freshness:..." line found; the filing step must keep ' +
        'a title built from the report counts',
    )
  }
  return lines
}

/** The tier names a TITLE line reads counts for, in line order. */
function titleTiers(line) {
  const tiers = []
  for (const m of line.matchAll(/\.counts(?:\.(\w+)|\["([\w-]+)"\])\s*\/\/\s*0/g)) {
    tiers.push(m[1] || m[2])
  }
  if (tiers.length === 0) {
    throw new Error(
      'the TITLE line reads no `.counts.<tier> // 0` expression; the title must ' +
        'name every action tier with a // 0 default so an absent tier is a zero, ' +
        'never a jq null',
    )
  }
  return tiers
}

/** The renderer's action-tier vocabulary, derived from TIER_COLUMNS in the script source. */
function rendererActionTiers(script) {
  const i = script.indexOf('const TIER_COLUMNS')
  if (i === -1) {
    throw new Error(
      'mission-freshness-audit.mjs no longer defines TIER_COLUMNS; update this ' +
        "suite's derivation when the renderer's action-tier vocabulary moves",
    )
  }
  const block = script.slice(i, script.indexOf('};', i))
  const tiers = [...block.matchAll(/^\s*(?:'([a-z-]+)'|([a-z][\w-]*)):\s*\[/gm)]
    .map((m) => m[1] || m[2])
  if (tiers.length === 0) {
    throw new Error('TIER_COLUMNS parsed to an empty tier set; fix the derivation')
  }
  // `current` is not an action tier: the renderer explicitly renders it
  // no detail table (the healthy majority), and the title has never
  // named it.
  return tiers.filter((t) => t !== 'current')
}

/** Sorted-set equality message helper: names the asymmetric difference. */
function diff(a, b) {
  const missing = b.filter((t) => !a.includes(t))
  const extra = a.filter((t) => !b.includes(t))
  return { missing, extra }
}

describe('mission-freshness-audit title tier-set drift guards', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')
  const script = readFileSync(SCRIPT, 'utf8')
  const runbook = readFileSync(RUNBOOK, 'utf8')
  const spec6 = runbook.slice(runbook.indexOf('### Spec 6:'))

  const workflowLine = catalogTitleLines(workflow)[0]
  const runbookLine = catalogTitleLines(spec6)[0]
  const workflowTiers = titleTiers(workflowLine)
  const runbookTiers = titleTiers(runbookLine)
  const action = rendererActionTiers(script)

  it('the runbook spec-6 TITLE line names exactly the renderer action-tier set', () => {
    // The spec block is the corrected form a workflows-capable lane
    // applies from: it must be complete NOW, not after the recurrence.
    const { missing, extra } = diff(runbookTiers, action)
    expect(
      missing,
      'the runbook spec-6 TITLE line omits action tier(s) the renderer tables ' +
        'carry; the spec is the applying lane\'s source and must name them all',
    ).toEqual([])
    expect(
      extra,
      'the runbook spec-6 TITLE line names tier(s) the renderer renders no table for',
    ).toEqual([])
  })

  it("the runbook exactness sentence names the runbook TITLE line's tier set", () => {
    // The sentence reads "The title names exactly the action tiers the
    // renderer's body tables can carry (`a`, `b`, ...)": the
    // parenthetical must match the runbook block's tier set, or the
    // spec records a false claim (the state this suite was filed
    // against - the sentence claimed exactness over a three-tier list).
    const m = spec6.match(
      /The title names exactly the action tiers[^]*?\((`[a-z-]+`(?:,\s*`[a-z-]+`)*)\)/,
    )
    expect(m, 'the spec-6 exactness sentence is missing from the runbook').not.toBeNull()
    const named = m[1].split(/,\s*/).map((s) => s.replace(/`/g, '').trim())
    expect(
      named,
      'the spec-6 exactness sentence names a different tier set than the runbook ' +
        'TITLE line carries',
    ).toEqual(runbookTiers.slice().sort())
  })

  it('the live workflow TITLE line and the runbook block agree on the tier set', () => {
    // Pending/applied convention: while the live step still carries the
    // narrower pre-widening line, the runbook must carry the
    // pending-widening banner naming the gap; once a workflows-capable
    // lane applies the block, the two tier sets must be equal (this is
    // the set-level companion to the spec6-yaml-drift suite's
    // byte-identity pin).
    const { missing } = diff(workflowTiers, runbookTiers)
    if (missing.length > 0) {
      // Pending: the banner must record it, naming the widening.
      expect(
        spec6,
        'the live workflow TITLE line omits tier(s) the runbook block carries (' +
          missing.join(', ') +
          ') but the runbook carries no tier-set-widening PENDING banner - the ' +
          'pending state must be recorded, not silent',
      ).toContain('Tier-set widening PENDING')
      expect(spec6).toContain('omitting `broken` and')
    } else {
      // Applied: no pending banner may remain once the sets agree.
      expect(
        spec6,
        'the live workflow TITLE line carries the widened tier set but the ' +
          'runbook still carries the tier-set-widening PENDING banner - flip the ' +
          'banner in the same change that applies the widening',
      ).not.toContain('Tier-set widening PENDING')
    }
  })

  it('every TITLE line keeps the // 0 default on every tier it names', () => {
    // auditCatalog builds counts only from occurring tiers; without the
    // // 0 default an absent tier renders the literal string null (the
    // pre-correction broken=null defect).
    for (const [name, line] of [['workflow', workflowLine], ['runbook', runbookLine]]) {
      for (const t of titleTiers(line)) {
        const expr = line.match(new RegExp(`\\.counts(?:\\.${t}|\\["${t}"\\])\\s*//\\s*0`))
        expect(expr, `${name} TITLE line: tier ${t} lost its // 0 default`).not.toBeNull()
      }
    }
  })

  it('every TITLE line keeps the tracker dedup prefix', () => {
    // The dedup select matches titles starting "Catalog freshness:";
    // a reworded title that keeps the counts but drops the prefix
    // breaks dedup silently (a healthy query over a renamed title
    // files a second tracker).
    expect(workflowLine).toContain('TITLE="Catalog freshness: ')
    expect(runbookLine).toContain('TITLE="Catalog freshness: ')
  })
})
