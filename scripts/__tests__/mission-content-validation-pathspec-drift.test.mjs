/**
 * mission-content-validation-pathspec-drift.test.mjs
 *
 * Drift guard for the "fifth known exception" pathspec gap claim
 * (issue #4210; the class runbook-trigger-claims-drift.test.mjs
 * (#4194) covers for its three sites, applied to the one claim that
 * suite explicitly left unpinned).
 *
 * The claim: `.github/workflows/mission-content-validation.yml`'s
 * single "Validate mission content" step selects its files with a
 * `git diff` pathspec that omits `runbooks/**` even though the
 * workflow's own `on.pull_request.paths` trigger watches it, so a
 * `runbooks/**`-only PR resolves `FILES` to an empty list and the job
 * reports green having validated nothing. Four doc surfaces assert
 * this as a live, verified-current property of that step:
 *
 *   1. `docs/slo.md` section 2's "Fifth known exception" entry
 *      ("still omits `runbooks/**` ... Confirmed via direct
 *      inspection of current `master`'s
 *      `.github/workflows/mission-content-validation.yml`");
 *   2. `docs/slo.md`'s follow-up section ("also requires editing
 *      that workflow's `git diff` pathspec to include ...");
 *   3. `runbooks/incident-response-unsafe-mission-merge.md`'s gap
 *      section ("the `git diff` pathspec omits `runbooks/**`
 *      despite the trigger watching it");
 *   4. the same runbook's Prevention paragraph ("Closing the
 *      `Mission Content Validation` gap ... requires extending the
 *      `git diff` pathspec in the 'Validate mission content' step").
 *
 * Nothing derived that property from the YAML at test time, and both
 * rot directions have live precedent:
 *
 *   - direction A (the gap closes, the docs keep saying it is open):
 *     issue #3756 caught `docs/slo.md`'s follow-up section still
 *     describing the safety-scan sibling gap as open three weeks
 *     after PR #3444 fixed it; that fix was a manual doc update with
 *     no test added, so the class stayed unpinned for this sibling.
 *   - direction B (the pathspec changes, the wording rots while the
 *     operative claim stays true): between PR #3750 (2026-10-08) and
 *     0fb1eced (2026-12-05) the step's pathspec carried
 *     `solutions/**` globs the docs' parenthetical never mentioned,
 *     for two months, reddening nothing.
 *
 * Source of truth is the workflow YAML itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, the same shape the
 * runbook-trigger-claims suite and the canary-summary wiring suites
 * take): the step's pathspec globs are parsed from
 * `.github/workflows/mission-content-validation.yml` at test time,
 * never from a hand-maintained copy. Both directions are pinned:
 *
 *   - while the pathspec omits the `runbooks/**` globs, every doc
 *     surface must keep carrying its gap wording, anchored to this
 *     entry's own subject (the workflow's file name) so a sibling
 *     entry's clause cannot satisfy or trip the assertions (the
 *     #4096 collision class the canary-summary suite documents);
 *   - once the pathspec includes them, the open-gap wording must be
 *     gone from those same slices, so the workflow fix cannot land
 *     without its doc flip in the same PR.
 *
 * Red-first is proven in-memory (the stale-claim detector shape of
 * runbook-trigger-claims-drift.test.mjs): the widened FILES line is
 * simulated as a string, the derivation is run against it, and the
 * contradiction with the docs' current wording is asserted without
 * mutating the tree.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * subprocesses, no workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'mission-content-validation.yml',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const UNSAFE_MERGE_RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-unsafe-mission-merge.md',
)

/** The runbooks/** globs the trigger watches but the step must be checked for. */
const RUNBOOKS_GLOBS = [
  'runbooks/**/*.json',
  'runbooks/**/*.yaml',
  'runbooks/**/*.yml',
]

/**
 * Extracts the "Validate mission content" step's `FILES=$(git diff
 * --name-only ...)` line from the workflow YAML.
 *
 * Exits the test process loudly when the step or its FILES line is
 * missing, the same contract the sibling drift suites' slice helpers
 * use (`canaryEntrySlice`, `patrolParagraph`): a renamed step or a
 * restructured selection command must fail here, not let the pathspec
 * derivation below pass vacuously on an empty string.
 */
function validateStepFilesLine(workflowBody) {
  const stepIndex = workflowBody.indexOf('- name: Validate mission content')
  if (stepIndex === -1) {
    throw new Error(
      'mission-content-validation.yml no longer carries the "Validate mission content" step; ' +
        'update validateStepFilesLine() when the step is renamed or split',
    )
  }
  // Bound the search to this step's run block: the next `- name:` line
  // after the step heading, or end of file for the last step.
  const nextStep = workflowBody.indexOf('- name:', stepIndex + 1)
  const stepBody = workflowBody.slice(
    stepIndex,
    nextStep === -1 ? undefined : nextStep,
  )
  const filesMatch = /FILES=\$\(git diff --name-only .*\)/.exec(stepBody)
  if (!filesMatch) {
    throw new Error(
      'the "Validate mission content" step no longer selects files with a FILES=$(git diff ...) line; ' +
        'update validateStepFilesLine() when the selection command changes shape',
    )
  }
  return filesMatch[0]
}

/**
 * The single-quoted pathspec globs inside a FILES line, as the set of
 * selection roots the step actually diffs.
 */
function pathspecGlobs(filesLine) {
  return [...filesLine.matchAll(/'([^']+)'/g)].map((m) => m[1])
}

/** True when the step's pathspec selects every runbooks/** glob the trigger watches. */
function pathspecCoversRunbooks(globs) {
  return RUNBOOKS_GLOBS.every((glob) => globs.includes(glob))
}

/**
 * The "Fifth known exception" entry's own slice of docs/slo.md: from
 * the entry's opening anchor to the section-3 heading that follows
 * it. The flip assertions read only this slice so that another
 * entry's paragraph (four sibling entries carry near-identical
 * gap/fix wording for their own workflows) cannot trip them - the
 * #4096 collision class.
 */
function fifthExceptionSlice(slo) {
  const start = slo.indexOf('**Fifth known exception**')
  const end = slo.indexOf('### 3. Time-to-detect a bad publish')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'fifth known exception anchors missing or out of order in docs/slo.md; ' +
        'update fifthExceptionSlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/**
 * The follow-up paragraph's own slice: from its opening anchor (which
 * names this entry's own subject, the workflow file) to the section-5
 * heading that follows it.
 */
function followUpSlice(slo) {
  const start = slo.indexOf(
    'The section 2 "fifth known exception" above (`mission-content-validation.yml`',
  )
  const end = slo.indexOf('Separately, the section 5 gap above')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'fifth known exception follow-up anchors missing or out of order in docs/slo.md; ' +
        'update followUpSlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/**
 * The runbook's gap section, bounded by its own heading and the
 * Symptoms heading that follows it.
 */
function runbookGapSlice(runbook) {
  const start = runbook.indexOf(
    '### Related gap: `Mission Content Validation` false-green on `runbooks/**`-only PRs',
  )
  const end = runbook.indexOf('## Symptoms')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'mission-content-validation gap anchors missing or out of order in the unsafe-mission-merge runbook; ' +
        'update runbookGapSlice() when the runbook headings move',
    )
  }
  return runbook.slice(start, end)
}

/**
 * The runbook's Prevention paragraph for this gap, bounded by its
 * opening sentence and the end of the file's Prevention section.
 */
function runbookPreventionSlice(runbook) {
  const start = runbook.indexOf(
    'Closing the `Mission Content Validation` gap (never validating',
  )
  if (start === -1) {
    throw new Error(
      'the Prevention paragraph for the Mission Content Validation gap is missing from the unsafe-mission-merge runbook; ' +
        'update runbookPreventionSlice() when the paragraph moves or is rewritten',
    )
  }
  return runbook.slice(start, start + 2000)
}

describe('mission-content-validation pathspec gap drift guards (#4210)', () => {
  const workflowBody = readFileSync(WORKFLOW, 'utf-8')
  const slo = readFileSync(SLO, 'utf-8')
  const runbook = readFileSync(UNSAFE_MERGE_RUNBOOK, 'utf-8')

  const filesLine = validateStepFilesLine(workflowBody)
  const globs = pathspecGlobs(filesLine)
  const covers = pathspecCoversRunbooks(globs)

  // The four doc surfaces this suite pins, each sliced to its own
  // subject and carrying its own open-gap needles: every surface
  // words the same gap differently (the "omits" verb lives in two of
  // them, the "requires editing/extending" verb in the other two), so
  // each surface is pinned by the phrasing it actually carries, never
  // by a bare "not fixed" a sibling entry could satisfy (the #4096
  // collision class). While the pathspec omits runbooks/**, at least
  // one needle per surface must match; once it covers them, no needle
  // may - that is the same-PR flip the #3756 rot direction demands.
  const surfaces = [
    {
      name: 'docs/slo.md section 2 fifth known exception',
      slice: fifthExceptionSlice(slo),
      // Both of this entry's own "omits" mentions are pinned as
      // required (not either-or): the entry carries two, the "left
      // that step's pathspec unchanged - it still omits" sentence and
      // the "Confirmed via direct inspection ... (one step, pathspec
      // omits ...)" verification clause, and each is the claim a
      // different reader follows. A loose either-or needle let one
      // mention drop while the other survived,reddening nothing - the
      // exact partial-rot shape direction B already produced once
      // (the two-month solutions/** staleness).
      openNeedles: [
        /still\s+omits\s+`runbooks\/\*\*`/i,
        /one\s+step,\s*pathspec\s+omits\s+`runbooks\/\*\*`\s+despite\s+the\s+trigger\s+watching\s+it/i,
      ],
      requireAll: true,
    },
    {
      name: 'docs/slo.md follow-up section',
      slice: followUpSlice(slo),
      // The docs hard-wrap mid-phrase, so every needle matches across
      // line breaks (\s+ between words, never a literal space).
      openNeedles: [
        /requires\s+editing\s+that\s+workflow's\s+`git\s+diff`\s+pathspec/i,
        /the\s+gap\s+itself\s+is\s+unchanged/i,
      ],
    },
    {
      name: 'unsafe-mission-merge runbook gap section',
      slice: runbookGapSlice(runbook),
      openNeedles: [
        /pathspec\s+omits\s+`runbooks\/\*\*`\s+despite\s+the\s+trigger\s+watching\s+it/i,
      ],
    },
    {
      name: 'unsafe-mission-merge runbook Prevention paragraph',
      slice: runbookPreventionSlice(runbook),
      openNeedles: [
        /requires\s+extending\s+the\s+`git\s+diff`\s+pathspec/i,
      ],
    },
  ]

  it('derives the step\'s pathspec from the YAML (the guard has a subject)', () => {
    // A restructured FILES line or a renamed step fails loudly in
    // validateStepFilesLine(); this pins that the derived glob set is
    // non-empty and includes the fixes/** roots the docs describe,
    // so the derivation cannot silently degrade to "no globs" and
    // make the coverage check vacuously false.
    expect(globs.length).toBeGreaterThan(0)
    expect(globs).toContain('fixes/**/*.json')
    expect(globs).toContain('fixes/**/*.yaml')
    expect(globs).toContain('fixes/**/*.yml')
  })

  it('the workflow\'s trigger still watches runbooks/** (the gap\'s premise)', () => {
    // The gap only exists while the trigger watches runbooks/** and
    // the step does not. If the trigger drops the runbooks globs the
    // gap class changes shape entirely (the workflow stops running
    // for runbooks-only PRs at all), and this suite's docs pins no
    // longer apply - fail loudly so the suite follows the YAML.
    const triggerBlock = workflowBody.slice(
      workflowBody.indexOf('on:'),
      workflowBody.indexOf('permissions:'),
    )
    for (const glob of RUNBOOKS_GLOBS) {
      expect(
        triggerBlock,
        `the trigger no longer watches ${glob} - the fifth known exception's premise changed; update this suite`,
      ).toContain(glob)
    }
  })

  for (const surface of surfaces) {
    describe(`the ${surface.name}`, () => {
      it('carries its open-gap wording while the step pathspec omits runbooks/**', () => {
        if (covers) return // the flip arm below owns the covered state
        // Surfaces that pin every mention (requireAll) fail when any
        // one drops; the rest fail only when all drop.
        const carries = surface.requireAll
          ? surface.openNeedles.every((needle) => needle.test(surface.slice))
          : surface.openNeedles.some((needle) => needle.test(surface.slice))
        expect(
          carries,
          `the ${surface.name} dropped open-gap wording while the pathspec still omits runbooks/** (the #3756 rot direction); this suite's needle list for it needs the wording it now carries`,
        ).toBe(true)
      })

      it('drops its open-gap wording once the step pathspec covers runbooks/**', () => {
        if (!covers) return // the pending arm above owns the open state
        for (const needle of surface.openNeedles) {
          expect(
            needle.test(surface.slice),
            `the ${surface.name} still carries open-gap wording after the workflow half landed - flip it in the same PR (the #3756 rot direction)`,
          ).toBe(false)
        }
        // And the landed state must be described in this entry's own
        // slice, not silently dropped.
        expect(surface.slice).toContain('mission-content-validation')
      })
    })
  }

  it('red-first: a widened pathspec contradicts the docs\' current open-gap wording (in memory, no tree mutation)', () => {
    // Simulate the workflow fix: the exact FILES line with the three
    // runbooks/** globs inserted before the 2>/dev/null redirect, the
    // one-line extension the Prevention paragraph specifies. The
    // derivation must read it as covered, and every doc surface must
    // then fail the open-gap arm above (proven here against the
    // needles directly, so the proof does not depend on the coverage
    // flag this run computed).
    const insertAt = filesLine.lastIndexOf(' 2>/dev/null')
    const widenedLine =
      filesLine.slice(0, insertAt) +
      " '" +
      RUNBOOKS_GLOBS.join("' '") +
      "'" +
      filesLine.slice(insertAt)
    const widenedGlobs = pathspecGlobs(widenedLine)
    expect(pathspecCoversRunbooks(widenedGlobs)).toBe(true)
    // The simulated line stays a plausible single FILES command: same
    // base, same redirect, strictly more globs.
    expect(widenedGlobs.length).toBe(globs.length + RUNBOOKS_GLOBS.length)
    expect(widenedLine).toContain('2>/dev/null')
    expect(widenedLine.startsWith('FILES=$(git diff --name-only')).toBe(true)
    // And the contradiction is real: with the widened line, the docs
    // as they stand carry wording the flip arm rejects. This is the
    // red-first proof the guard sees the future state and fails
    // today's docs against it, without mutating the tree.
    if (!covers) {
      for (const surface of surfaces) {
        expect(
          surface.openNeedles.some((n) => n.test(surface.slice)),
          `the ${surface.name} would not fail the flip arm after the widened pathspec lands`,
        ).toBe(true)
      }
    }
  })

  it('red-first: a narrowed doc slice contradicts the derivation (the proof sees the doc side too)', () => {
    // Simulate the doc-side rot: a fifth-exception slice that has
    // dropped its open-gap wording (direction A, the #3756 class)
    // while the pathspec still omits runbooks/**. The pending arm
    // must reject it - proven against the first surface's needles
    // directly, so the proof does not depend on this run's slices.
    const rotated = 'Fifth known exception: fixed by a future PR.'
    expect(
      surfaces[0].openNeedles.some((n) => n.test(rotated)),
    ).toBe(false)
    expect(pathspecCoversRunbooks(globs)).toBe(false)
  })
})
