import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * prevention-specs-script-half-citation-drift.test.mjs
 *
 * Drift guard for the runbook's script-half landing provenance (issue
 * #4480, the hand-maintained-copy class).
 *
 * PR #4469 (commit `dcfea12`, merged 2026-12-26) edited
 * prevention-specs.md with a mechanical search-replace: every
 * `The tested script half exists on \`master\`:` opener became `The
 * tested script half is on \`master\` (PR #4467):` at seven sites.
 * Only spec 22's script half actually landed by PR #4467; the other
 * six citations were false from the moment they shipped, and three
 * of those specs contradicted themselves in the same section (7, 20
 * and 21 name the true PR in their own banner or adjacent line).
 * The 27 suites that read prevention-specs.md pin banner wording,
 * YAML blocks and wiring state, but none pinned the landing
 * provenance, so the corruption shipped green.
 *
 * What this suite pins (pure filesystem reads, no network):
 *
 *   1. Every `The tested script half is on \`master\` (PR #N):`
 *      sentence names the PR that actually landed the script named
 *      on the next line. The expected number is derived per spec
 *      from the section's OWN internally-consistent anchor (the
 *      banner's `the script half by PR #N` line, or the adjacent
 *      script parenthetical), never from a second hand-maintained
 *      copy of the same number: where the runbook itself states the
 *      provenance twice, the two statements must agree, which is
 *      exactly the property the mass search-replace broke.
 *   2. For the specs whose own section carries no second statement
 *      (15, 17, 19 - landed before the banner convention carried the
 *      number), the true number is held once here, as the
 *      recorded-true-state constant convention (#25697's shape): the
 *      spec body's own `scripts/<name>.mjs` line is the anchor the
 *      citation must stay keyed to.
 *
 * A future mass search-replace, or a hand slip while adding spec 23,
 * fails this suite: the sentence pattern must keep naming the PR
 * that landed the script the very next line cites.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)

/**
 * The script-half sentence pattern this suite guards. The opener
 * `The tested script half exists on \`master\`:` predates the
 * citation convention; the `(PR #N)` suffix landed with the spec-22
 * edit that corrupted six of the seven sites (issue #4480), so the
 * pattern WITH the citation is the guarded present state.
 */
const SCRIPT_HALF_RE =
  /^.*The tested script half is on `master` \(PR #(\d+)\):.*$/gm

/**
 * The specs whose section carries a second, internally-consistent
 * statement of the same provenance (the derivation anchors): the
 * banner's `the script half by PR #N` line, or the adjacent script
 * parenthetical `(PR #N, ...)`. For these, the expected number is
 * DERIVED from the section text at run time, so this table cannot
 * itself rot the way a hand-maintained copy did.
 *
 * - spec 7: the next line's own parenthetical
 *   `scripts/check-issue-labels.mjs` (PR #4056, issue #4055).
 * - spec 20: the banner line `**Landed 2026-12-20** (the script half
 *   by PR #4366, ...`.
 * - spec 21: the banner line `**Landed 2026-12-24** (both halves:
 *   the script half by PR #4442, ...`.
 * - spec 22: the banner line `**Landed** (both halves: the script
 *   half by PR #4467, ...` (the one correct citation the corrupting
 *   edit left).
 */
const DERIVED_ANCHORS = [
  {
    spec: 7,
    // The parenthetical on the script line that immediately follows
    // the script-half sentence.
    anchor: /`scripts\/check-issue-labels\.mjs` \(PR #(\d+), issue #4055\)/,
  },
  {
    spec: 20,
    anchor: /\*\*Landed 2026-12-20\*\* \(the script half by PR #(\d+),/,
  },
  {
    spec: 21,
    anchor: /\*\*Landed 2026-12-24\*\* \(both halves: the script half by PR #(\d+),/,
  },
  {
    spec: 22,
    anchor: /\*\*Landed\*\* \(both halves: the script half by PR #(\d+),/,
  },
]

/**
 * The specs whose own section carries no second statement of the
 * provenance: the true number is held here once, as the recorded
 * true state (the #25697 constant convention). Each entry also names
 * the script the citation must stay keyed to, so a future edit that
 * moves a script-half sentence to a different spec's section fails
 * the keying assertion rather than silently re-numbering.
 *
 * Verified against merge history 2026-12-26 (issue #4480's table):
 *   - spec 15's lint-summary script half: PR #4247 (merged
 *     2026-12-15, issue #4246).
 *   - spec 17's scan-summary script half: PR #4283 (merged
 *     2026-12-16, issue #4282).
 *   - spec 19's alert-issue-summary script half: PR #4323 (merged
 *     2026-12-18, issue #4296's folded finding).
 */
const RECORDED_SCRIPT_HALF_PRS = [
  { spec: 15, script: 'scripts/lint-summary.mjs', pr: 4247 },
  { spec: 17, script: 'scripts/scan-summary.mjs', pr: 4283 },
  { spec: 19, script: 'scripts/alert-issue-summary.mjs', pr: 4323 },
]

/** Splits the spec file into per-`### Spec N:` sections. */
function specSections(spec) {
  const sections = new Map()
  const headingRe = /^### Spec (\d+):/gm
  let match
  const starts = []
  while ((match = headingRe.exec(spec)) !== null) {
    starts.push({ number: Number(match[1]), index: match.index })
  }
  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1].index : spec.length
    sections.set(starts[i].number, spec.slice(starts[i].index, end))
  }
  return sections
}

/** All script-half citations: spec number, cited PR, the script named next line. */
function scriptHalfCitations(spec) {
  const sections = specSections(spec)
  const citations = []
  for (const [number, body] of sections) {
    const sentence = body.match(
      /The tested script half is on `master` \(PR #(\d+)\):/,
    )
    if (!sentence) continue
    const script = body.match(/`(scripts\/[a-z-]+\.mjs)`/)
    citations.push({
      spec: number,
      citedPr: Number(sentence[1]),
      script: script ? script[1] : null,
      body,
    })
  }
  return citations
}

describe('prevention-specs script-half citation drift', () => {
  const spec = readFileSync(SPEC, 'utf-8')
  const citations = scriptHalfCitations(spec)
  const sections = specSections(spec)

  it('every spec section that names a script half carries the citation sentence', () => {
    // The seven guarded specs (7, 15, 17, 19, 20, 21, 22). A spec that
    // loses its citation sentence entirely - the pre-#4469 opener
    // shape - must fail loudly here, not silently drop out of scope.
    const guardedSpecs = citations.map((c) => c.spec).sort((a, b) => a - b)
    expect(guardedSpecs).toEqual([7, 15, 17, 19, 20, 21, 22])
  })

  it('each citation stays keyed to the script its own section names', () => {
    // The citation's meaning is "this PR landed THIS script": a
    // future edit that reorders sections or moves a script-half
    // sentence into another spec's section changes the keyed script
    // and must fail, because the recorded numbers below are keyed to
    // the script each spec documents.
    const keying = {
      7: 'scripts/check-issue-labels.mjs',
      15: 'scripts/lint-summary.mjs',
      17: 'scripts/scan-summary.mjs',
      19: 'scripts/alert-issue-summary.mjs',
      20: 'scripts/slo-prose-refresh.mjs',
      21: 'scripts/inline-drift-summary.mjs',
      22: 'scripts/pr-verifier-summary.mjs',
    }
    for (const citation of citations) {
      expect(citation.script).toBe(keying[citation.spec])
    }
  })

  for (const { spec: specNumber, anchor } of DERIVED_ANCHORS) {
    it(`spec ${specNumber}'s citation agrees with the section's own provenance statement`, () => {
      // The internally-consistent anchor: where the section states
      // the landing PR twice (banner or adjacent parenthetical), the
      // two statements must agree - the exact property the #4469
      // mass search-replace broke on specs 7, 20 and 21.
      const body = sections.get(specNumber)
      expect(body).toBeDefined()
      const anchorMatch = body.match(anchor)
      expect(anchorMatch).not.toBeNull()
      const citation = citations.find((c) => c.spec === specNumber)
      expect(citation).toBeDefined()
      expect(citation.citedPr).toBe(Number(anchorMatch[1]))
    })
  }

  for (const { spec: specNumber, script, pr } of RECORDED_SCRIPT_HALF_PRS) {
    it(`spec ${specNumber}'s citation names the PR that landed ${script} (#${pr})`, () => {
      // Specs 15, 17 and 19 predate the banner convention that
      // carries the number, so their sections state the provenance
      // exactly once. The true number is recorded here once (the
      // recorded-true-state convention) with the merge-history
      // evidence in the table above; a citation that disagrees - the
      // mass search-replace shape - fails.
      const citation = citations.find((c) => c.spec === specNumber)
      expect(citation).toBeDefined()
      expect(citation.citedPr).toBe(pr)
    })
  }
})
