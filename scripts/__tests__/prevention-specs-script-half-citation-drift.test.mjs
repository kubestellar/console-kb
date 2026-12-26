/**
 * prevention-specs-script-half-citation-drift.test.mjs
 *
 * Drift guard pinning the runbook's script-half landing citations to
 * the PR that actually delivered each script half (issue #4480's
 * class: one mass search-replace corrupted six of them at once).
 *
 * The finding (verified live 2026-12-26 on master 8df0f614): commit
 * dcfea121 (PR #4469, the spec 22 workflow half) rewrote every
 * instance of the sentence opener "The tested script half exists on
 * `master`:" into "The tested script half is on `master` (PR
 * #4467):" - at seven sites. Only spec 22's script half landed by PR
 * #4467; the other six citations became false, and three of the six
 * specs (7, 20, 21) now contradict their own banner or adjacent
 * sentence, which still names the true PR. No gate noticed: the 27
 * suites that read prevention-specs.md pin banners, YAML blocks and
 * wiring state, but none pins the landing provenance.
 *
 * This suite closes that loop with a derivation, not a literal
 * mirror: for every script-half sentence ("The tested script half is
 * on `master` (PR #N):" followed by the script path on the next
 * line) it requires N to equal the delivery PR recorded for that
 * script in the EXPECTED_SCRIPT_HALF_PRS table below, and it
 * cross-checks the table itself against the runbook's own
 * internally-consistent anchors so the table cannot rot silently
 * either:
 *
 *   - where a spec's banner or adjacent line names the script-half
 *     PR in prose (specs 7, 20, 21, 22), the table entry must agree
 *     with that in-file number;
 *   - every script in the table must still be cited by its spec's
 *     own body (the spec cannot point at a script it no longer
 *     names);
 *   - every spec that carries a script-half sentence must have a
 *     table entry, so a new spec of the same shape cannot land
 *     ungoverned (the enumeration guard shape the spec-count and
 *     workflow-half-tracker suites established).
 *
 * The delivery PRs are verified against merge history: 4056
 * (b6e975d4, issue #4055), 4247 (ed58211e, issue #4246), 4283
 * (8b10cb03, issue #4282), 4323 (4a6748c1, issue #4296), 4366
 * (efb93176, issue #4363), 4442 (7ef97856, issue #4432), 4467
 * (89eef96c, issue #4466). A future mass edit that rewrites these
 * sentences again fails here with the true number named.
 *
 * Pure filesystem reads; no network, no GitHub API calls, no
 * subprocess (the same constraints the accepted drift-gate
 * precedents #4168, #4248, #4260 and #4315 carry).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SPECS = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)

/**
 * The script-half delivery PR for every spec that carries a
 * "The tested script half is on `master` (PR #N):" sentence, keyed
 * by spec number. Each entry: the script path the sentence's next
 * line names, the PR that delivered it, and - where the runbook
 * itself names the same PR in prose elsewhere in the spec section -
 * the in-file anchor that independently corroborates it.
 */
const EXPECTED_SCRIPT_HALF_PRS = {
  7: {
    script: 'scripts/check-issue-labels.mjs',
    pr: 4056,
    // The spec's own next line names it: "(PR #4056, issue #4055)".
    inFileAnchor: /`scripts\/check-issue-labels\.mjs` \(PR #4056, issue #4055\)/,
  },
  15: {
    script: 'scripts/lint-summary.mjs',
    pr: 4247,
    // Verified against merge e720ea7a (commit ed58211e, issue #4246).
    inFileAnchor: null,
  },
  17: {
    script: 'scripts/scan-summary.mjs',
    pr: 4283,
    // Verified against merge c4df099c (commit 8b10cb03, issue #4282).
    inFileAnchor: null,
  },
  19: {
    script: 'scripts/alert-issue-summary.mjs',
    pr: 4323,
    // Verified against merge 91294d3f (commit 4a6748c1, issue #4296);
    // the spec's heading names the folded finding #4296.
    inFileAnchor: /from #4296's folded finding/,
  },
  20: {
    script: 'scripts/slo-prose-refresh.mjs',
    pr: 4366,
    // The spec's own banner names it: "the script half by PR #4366".
    inFileAnchor: /the script half by PR #4366/,
  },
  21: {
    script: 'scripts/inline-drift-summary.mjs',
    pr: 4442,
    // The spec's own banner names it: "the script half by PR #4442".
    inFileAnchor: /the script half by PR #4442/,
  },
  22: {
    script: 'scripts/pr-verifier-summary.mjs',
    pr: 4467,
    // The spec's own banner names it: "the script half by PR #4467".
    inFileAnchor: /the script half by PR #4467/,
  },
}

/** The sentence shape every script-half citation carries. */
const SCRIPT_HALF_SENTENCE =
  /The tested script half is on `master` \(PR #(\d+)\):\n`([^`]+)`/g

/** The full section text of one spec, from its heading to the next. */
function specSection(specs, number) {
  const start = specs.indexOf(`### Spec ${number}:`)
  if (start === -1) return null
  const next = specs.indexOf('### Spec ', start + 1)
  return next === -1 ? specs.slice(start) : specs.slice(start, next)
}

/** Every (specNumber, citedPr, scriptPath) triple in the runbook. */
function scriptHalfSentences(specs) {
  const out = []
  for (const match of specs.matchAll(SCRIPT_HALF_SENTENCE)) {
    const [, pr, script] = match
    const before = specs.slice(0, match.index)
    const heading = [...before.matchAll(/^### Spec (\d+):/gm)].pop()
    if (!heading) {
      throw new Error(
        'a script-half sentence sits outside any "### Spec N:" section; ' +
          'update scriptHalfSentences() when the sentence shape moves',
      )
    }
    out.push({ spec: Number(heading[1]), citedPr: Number(pr), script })
  }
  return out
}

describe('prevention-specs script-half citation drift', () => {
  const specs = readFileSync(SPECS, 'utf-8')
  const sentences = scriptHalfSentences(specs)

  it('the runbook still carries the sentence shape this suite guards', () => {
    // A rename of the sentence opener would make every assertion
    // below vacuous, so the shape itself is pinned: at least one
    // script-half sentence must exist and be attributed.
    expect(sentences.length).toBeGreaterThan(0)
  })

  it('every script-half sentence cites the PR that delivered the script it names', () => {
    for (const { spec, citedPr, script } of sentences) {
      const expected = EXPECTED_SCRIPT_HALF_PRS[spec]
      expect(
        expected,
        `spec ${spec} carries a script-half sentence for ${script} but has ` +
          'no EXPECTED_SCRIPT_HALF_PRS entry; add one in the same PR that ' +
          'lands the spec (the enumeration guard shape)',
      ).toBeDefined()
      expect(
        script,
        `spec ${spec}'s script-half sentence names ${script}, expected ` +
          `${expected.script}; the sentence and the table disagree`,
      ).toBe(expected.script)
      expect(
        citedPr,
        `spec ${spec}'s script-half sentence cites PR #${citedPr} for ` +
          `${script}, but the script half landed by PR #${expected.pr} ` +
          '(verified against merge history; see the table in this suite)',
      ).toBe(expected.pr)
    }
  })

  it('every spec with a table entry carries its script-half sentence (no stale entries)', () => {
    for (const number of Object.keys(EXPECTED_SCRIPT_HALF_PRS).map(Number)) {
      const sentence = sentences.find((s) => s.spec === number)
      expect(
        sentence,
        `EXPECTED_SCRIPT_HALF_PRS carries spec ${number} but the runbook ` +
          'has no script-half sentence for it; remove the entry when the ' +
          'sentence is reworded away',
      ).toBeDefined()
    }
  })

  it('the table agrees with the runbook own in-file PR anchors', () => {
    // Where a spec names its script-half PR in prose elsewhere in
    // its section, the table must agree: this is the
    // internally-derived cross-check that caught the original
    // corruption (specs 7, 20, 21 contradicted themselves).
    for (const [numberStr, entry] of Object.entries(EXPECTED_SCRIPT_HALF_PRS)) {
      if (!entry.inFileAnchor) continue
      const section = specSection(specs, Number(numberStr))
      expect(section, `spec ${numberStr}'s section is missing`).not.toBeNull()
      expect(
        section,
        `spec ${numberStr}'s section no longer carries the in-file PR ` +
          `anchor that corroborates PR #${entry.pr}; the table and the ` +
          'runbook have drifted apart in opposite directions',
      ).toMatch(entry.inFileAnchor)
    }
  })

  it('the script each table entry names still exists in the tree (the citation cannot rot)', () => {
    // The script path in the table is repository-relative; a moved or
    // deleted script means the spec cites a path that no longer
    // exists (the doc-cited-paths class, enforced here for the
    // table's own entries).
    for (const entry of Object.values(EXPECTED_SCRIPT_HALF_PRS)) {
      const script = readFileSync(join(REPO_ROOT, entry.script), 'utf-8')
      expect(script.length).toBeGreaterThan(0)
    }
  })
})
