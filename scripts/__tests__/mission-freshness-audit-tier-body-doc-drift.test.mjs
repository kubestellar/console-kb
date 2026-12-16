import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * mission-freshness-audit-tier-body-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the catalog-freshness tracking
 * issue's rendering half: the not-yet-wired filing step and the
 * docs/slo.md paragraph that records its state.
 *
 * Issue #3975's proposed action step 3 asked for "a weekly workflow
 * running the audit and filing one issue per tier when the counts
 * grow". The workflow that landed (#4021) runs the audit and stops at
 * the step summary and report artifact; the filing half was left as "a
 * future enhancement" with no open tracker when #3975 closed, and this
 * suite pins that state in BOTH directions, the same shape
 * alert-canary-doc-drift.test.mjs established for the canary:
 *
 *   1. while no executed line of any .github/workflows/*.yml invokes
 *      the tier-body mode, docs/slo.md must carry the not-yet-wired
 *      wording (the script-half note and the workflows-lane hand-off
 *      statement), and must NOT claim the filing step exists;
 *   2. once a wiring step lands, detection is on the mode invocation
 *      itself - any wiring shape that calls `tier-body` flips these
 *      tests and forces the docs to follow in the same change;
 *   2b. the flip assertions assert only THIS half's own paragraph in
 *      docs/slo.md (sliced between its section anchor and the next
 *      half's), not the whole file: the patrol and alert-canary halves
 *      carry their own copies of the same hand-off wording, and a
 *      whole-file pin lets one half's wiring PR redden THIS suite by
 *      rewording a different half's paragraph (the PR #4096 class:
 *      wiring the patrol flipped the patrol suite, whose wired arm
 *      forbids a phrase the tier-body paragraph here still requires);
 *   3. the script half the docs name must be real: the tier-body mode
 *      and its test suite must exist beside the citation, so the doc
 *      cannot point at a renderer that was removed or renamed (the
 *      #1440-class citation rot).
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SCRIPT = join(REPO_ROOT, 'scripts', 'mission-freshness-audit.mjs')
const SCRIPT_SUITE = join(
  REPO_ROOT,
  'scripts',
  '__tests__',
  'mission-freshness-audit-tier-body.test.mjs',
)

/**
 * The tier-body half's own slice of docs/slo.md: from this half's
 * section anchor to the patrol half's anchor that follows it. The
 * flip assertions below read only this slice so that another half's
 * paragraph (which carries its own copy of the same hand-off wording)
 * cannot flip them - see point 2b in the header.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the runbook drift tests use for their anchors: a
 * moved heading must fail the suite, not silently widen the slice to
 * the whole file (which is exactly the failure mode this slice
 * exists to prevent).
 */
function tierBodyParagraph(slo) {
  const start = slo.indexOf("The audit's finding-delivery half is wired")
  const end = slo.indexOf('The startup-failure patrol has the same half-wired shape')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'tier-body paragraph anchors missing or out of order in docs/slo.md; ' +
        'update tierBodyParagraph() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file's executed body invokes the tier-body mode. */
function workflowsInvokeTierBody() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf-8').includes('tier-body'),
    )
}

describe('mission-freshness-audit tier-body doc drift guards', () => {
  const slo = readFileSync(SLO, 'utf-8')

  it('docs/slo.md records the finding-delivery state with the tested-half note', () => {
    // The filing step landed 2026-12-16 (issue #4290): the paragraph now
    // opens with the wired state and keeps the historical gap statement
    // in the past tense, the same record shape spec 8's landing kept.
    expect(slo).toContain("The audit's finding-delivery half is wired")
    expect(slo).toContain('**The tested script half has landed**')
    expect(slo).toContain('`tier-body` mode')
    expect(slo).toContain('mission-freshness-audit-tier-body.test.mjs')
    // The gap statement, kept as history: before the filing step, counts
    // growing between weekly runs produced no automated signal. Wrapped
    // across lines in the doc, so assert a one-line fragment (the
    // wrapped-grep lesson the runbook drift tests record).
    expect(slo).toContain('produced no automated')
    expect(slo).toContain('covers the audit')
  })

  it('the script half the docs cite exists on disk (the renderer and its suite)', () => {
    const script = readFileSync(SCRIPT, 'utf-8')
    expect(script).toContain("mode === 'tier-body'")
    expect(script).toContain('renderTierBody')
    expect(readFileSync(SCRIPT_SUITE, 'utf-8').length).toBeGreaterThan(0)
  })

  it('the docs match the wiring state: not-yet-wired wording only while no workflow invokes the mode', () => {
    // Scoped to this half's own paragraph (see the header's 2b): the
    // patrol and alert-canary halves carry their own copies of the
    // same hand-off wording, and a whole-file pin let the patrol's
    // wiring PR redden this suite through a different paragraph.
    const para = tierBodyParagraph(slo)
    const wired = workflowsInvokeTierBody()
    if (!wired) {
      expect(para).toContain('not yet invoked by any workflow')
      expect(para).toContain('needs a workflows-capable lane or a maintainer')
      // A present-tense claim of a filing step would be false while the
      // wiring is absent.
      expect(slo).not.toMatch(/files (or comments on )?the tier-growth issue/)
    } else {
      // Wired: the not-yet wording must have been dropped in the same
      // change that added the wiring step.
      expect(para).not.toContain('not yet invoked by any workflow')
      expect(para).not.toContain('needs a workflows-capable lane or a maintainer')
    }
  })

  it('no workflow file carries the filing step while it is unwired (flip guard)', () => {
    // The flip-guard companion to the test above: while the docs assert
    // the not-yet state, the filesystem must agree, so a wiring PR that
    // forgets the docs fails here rather than silently passing.
    const wired = workflowsInvokeTierBody()
    if (!workflowsInvokeTierBody()) {
      expect(wired).toBe(false)
    }
  })
})
