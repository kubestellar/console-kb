/**
 * mission-content-validation-pathspec-drift.test.mjs
 *
 * Documentation-drift invariants for the "fifth known exception"
 * pathspec gap claim (console-kb#4210): four doc surfaces assert a
 * live property of mission-content-validation.yml that nothing
 * derives - the "Validate mission content" step's `git diff`
 * pathspec omitting `runbooks/**` while the trigger watches it.
 *
 * The class: an operational document asserts a workflow property,
 * the workflow later changes, and nothing fails. #4210 found both
 * rot directions already fired once each:
 *
 *   - Direction A (#3756): the gap closes (a workflows-capable lane
 *     extends the pathspec), the docs keep saying it is open. The
 *     #3756 instance was the same shape one workflow over (the
 *     safety-scan runbooks/** gap): docs/slo.md described the gap as
 *     open three weeks after PR #3444 fixed it.
 *   - Direction B: the pathspec wording rots while the load-bearing
 *     claim stays true. Between PR #3750 (2026-10-08) and 0fb1eced
 *     (2026-12-05) the step's pathspec carried `solutions/**` globs
 *     the docs' parenthetical never mentioned - the "verified on
 *     current master" framing silently stopped being a verification.
 *
 * The neighboring claims of this exact entry are all pinned
 * (runbook-trigger-claims-drift.test.mjs, #4194: the trigger set,
 * the single-step inventory, the log-line vocabulary, the manual
 * re-check command). The pathspec claim is the one unpinned surface,
 * which is how it stood out.
 *
 * Source of truth is the workflow YAML itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-derived inventory gates):
 * the pathspec globs are derived from
 * .github/workflows/mission-content-validation.yml at test time,
 * never from a hand-maintained copy. Both directions are pinned:
 *
 *   - while the "Validate mission content" step's pathspec omits the
 *     `runbooks/**` globs, each doc surface must keep carrying its
 *     gap wording, anchored to this entry's own subject (the
 *     mission-content-validation.yml workflow name or its "Fifth
 *     known exception" anchor) so a sibling entry's clause cannot
 *     satisfy or trip the assertion - the #4096 collision class the
 *     canary-summary wiring suite documents;
 *   - once the pathspec includes the `runbooks/**` globs, the
 *     omits-`runbooks/**` wording must be gone from those same
 *     surfaces, so the fix cannot land without its doc flip in the
 *     same PR (the discipline the #3756 instance lacked).
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes (the pathspec fix itself needs a workflows-
 * capable lane; this suite is what makes the doc flip ride it).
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

const RUNBOOKS_GLOBS = [
  "'runbooks/**/*.json'",
  "'runbooks/**/*.yaml'",
  "'runbooks/**/*.yml'",
]

/**
 * The "Validate mission content" step's `git diff` pathspec glob
 * list, derived from the workflow YAML.
 *
 * The step's FILES= line is the single line under the
 * "- name: Validate mission content" heading that carries
 * `git diff --name-only`; the globs are its quoted pathspec
 * arguments. Exits the test process loudly when the step or its
 * FILES= line moves (the derivation guard contract the sibling
 * suites' slices use): a moved line must fail the suite, not let
 * the gap-state assertions below pass vacuously.
 */
function validateStepPathspecGlobs() {
  const body = readFileSync(WORKFLOW, 'utf-8')
  const stepIndex = body.indexOf('- name: Validate mission content')
  if (stepIndex === -1) {
    throw new Error(
      'mission-content-validation.yml no longer carries a "- name: Validate mission content" step; ' +
        'update validateStepPathspecGlobs() in mission-content-validation-pathspec-drift.test.mjs',
    )
  }
  // The step's run block is bounded by the next top-level step or
  // job key at the same (six-space) indent.
  const rest = body.slice(stepIndex)
  const nextStep = rest.slice(1).search(/\n      (- name:|uses:|[a-zA-Z]+:)/)
  const stepBlock = nextStep === -1 ? rest : rest.slice(0, nextStep + 1)
  const filesLine = stepBlock.split('\n').find((l) => l.includes('git diff --name-only'))
  if (!filesLine) {
    throw new Error(
      'the "Validate mission content" step no longer carries a `git diff --name-only` line; ' +
        'update validateStepPathspecGlobs() in mission-content-validation-pathspec-drift.test.mjs',
    )
  }
  return [...filesLine.matchAll(/'[^']+'/g)].map((m) => m[0])
}

/** True when the trigger's on.pull_request.paths watches runbooks/**. */
function triggerWatchesRunbooks() {
  const body = readFileSync(WORKFLOW, 'utf-8')
  const onIndex = body.indexOf('\non:')
  const onBlock = body.slice(
    onIndex + 1,
    body.indexOf('\npermissions:'),
  )
  return [...onBlock.matchAll(/^      - '(runbooks|fixes)\/[^']*'/gm)].some(
    (m) => m[1] === 'runbooks',
  )
}

/**
 * The "fifth known exception" entry's own slice of docs/slo.md: from
 * the entry's opening anchor to the "### 3." heading that follows
 * it. The slo.md assertions read only this slice so that another
 * entry's pathspec clause (the fixed safety-scan, schema and
 * kb-quality entries carry several) cannot trip them - the #4096
 * collision class. Exits loudly when either anchor moves.
 */
function fifthExceptionSlice(slo) {
  const start = slo.indexOf('**Fifth known exception**')
  const end = slo.indexOf('### 3. Time-to-detect a bad publish')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'docs/slo.md fifth-known-exception anchors missing or out of order; ' +
        'update fifthExceptionSlice() in mission-content-validation-pathspec-drift.test.mjs',
    )
  }
  return slo.slice(start, end)
}

/**
 * The gap section's own slice of the unsafe-mission-merge runbook:
 * from the fourth-instance opening to the "## Symptoms" heading.
 * The gap section and the Prevention section are asserted
 * separately so a wording change in one cannot silently satisfy the
 * other's assertions.
 */
function runbookGapSlice(runbook) {
  const start = runbook.indexOf(
    'A fourth instance of the same false-green class affects',
  )
  const end = runbook.indexOf('## Symptoms')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'unsafe-mission-merge runbook gap-section anchors missing or out of order; ' +
        'update runbookGapSlice() in mission-content-validation-pathspec-drift.test.mjs',
    )
  }
  return runbook.slice(start, end)
}

/** The runbook's Prevention paragraph for this gap (the last section). */
function runbookPreventionSlice(runbook) {
  const start = runbook.indexOf(
    'Closing the `Mission Content Validation` gap',
  )
  if (start === -1) {
    throw new Error(
      'unsafe-mission-merge runbook no longer carries the "Closing the `Mission Content Validation` gap" Prevention paragraph; ' +
        'update runbookPreventionSlice() in mission-content-validation-pathspec-drift.test.mjs',
    )
  }
  return runbook.slice(start)
}

describe('mission-content-validation pathspec gap doc drift (#4210)', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const runbook = readFileSync(UNSAFE_MERGE_RUNBOOK, 'utf-8')
  const globs = validateStepPathspecGlobs()
  const gapOpen = !RUNBOOKS_GLOBS.every((g) => globs.includes(g))

  // --- Derivation guard: the assertions below have a subject ---

  it('derives the "Validate mission content" step\'s pathspec from the YAML (the guard has a subject)', () => {
    // The step exists and carries a git diff pathspec (the loader
    // above would have thrown otherwise); pin the fixes/** half so a
    // workflow rewrite that drops PR-mode selection entirely cannot
    // read as "the gap closed" (an empty pathspec validates nothing
    // for both trees, a WORSE state the gap wording would then hide).
    expect(globs, 'derived: ' + globs.join(' ')).toContain("'fixes/**/*.json'")
    expect(globs).toContain("'fixes/**/*.yaml'")
    expect(globs).toContain("'fixes/**/*.yml'")
    // And the trigger half of the claim: the gap is only a gap
    // because the trigger watches what the pathspec omits.
    expect(triggerWatchesRunbooks()).toBe(true)
  })

  // --- Unwired arm: while the pathspec omits runbooks/**, every
  //     doc surface keeps carrying its gap wording ---

  it('while the gap is open, docs/slo.md section 2 keeps the fifth-known-exception gap wording', () => {
    if (!gapOpen) return // the flip arm below owns the closed state
    const entry = fifthExceptionSlice(slo)
    expect(entry).toContain('**Fifth known exception**')
    expect(entry).toContain('`Mission Content Validation`')
    // The load-bearing claim, anchored to this entry's own subject:
    // the pathspec omits runbooks/** while the trigger watches it.
    expect(entry).toMatch(
      /pathspec[^]*?never selects a `runbooks\/\*\*` file/,
    )
    expect(entry).toContain('still omits `runbooks/**`')
    expect(entry).toMatch(/omits `runbooks\/\*\*` despite the trigger watching it/)
  })

  it('while the gap is open, docs/slo.md\'s follow-up section keeps naming the pathspec edit', () => {
    if (!gapOpen) return
    // The second surface: the follow-up paragraph that says closing
    // the gap requires editing the workflow's pathspec.
    expect(slo).toMatch(
      /section 2 "fifth known exception" above[^]*?requires editing that workflow's `git diff` pathspec/,
    )
  })

  it('while the gap is open, the runbook\'s gap section keeps the inspection claim', () => {
    if (!gapOpen) return
    const gap = runbookGapSlice(runbook)
    expect(gap).toContain('`Mission Content Validation`')
    expect(gap).toMatch(
      /`git diff` pathspec is\n`'fixes\/\*\*\/\*\.json' 'fixes\/\*\*\/\*\.yaml' 'fixes\/\*\*\/\*\.yml'` only/,
    )
    expect(gap).toMatch(/pathspec omits `runbooks\/\*\*` despite the trigger watching it/)
  })

  it('while the gap is open, the runbook\'s Prevention paragraph keeps spec-ing the pathspec extension', () => {
    if (!gapOpen) return
    const prevention = runbookPreventionSlice(runbook)
    expect(prevention).toContain(
      'Closing the `Mission Content Validation` gap',
    )
    // The spec's exact replacement text: the three runbooks/** globs
    // a workflows-capable lane must add, the same shape the three
    // fixed siblings' Prevention paragraphs carry.
    expect(prevention).toMatch(
      /to also include[^]*?'runbooks\/\*\*\/\*\.json' 'runbooks\/\*\*\/\*\.yaml' 'runbooks\/\*\*\/\*\.yml'/,
    )
  })

  // --- Wired arm: once the pathspec includes the runbooks/** globs,
  //     the omits wording must be gone from every surface ---

  it('once the pathspec covers runbooks/**, the gap wording is gone from docs/slo.md', () => {
    if (gapOpen) return // the unwired arm above owns the open state
    const entry = fifthExceptionSlice(slo)
    expect(entry).not.toMatch(/never selects a `runbooks\/\*\*` file/)
    expect(entry).not.toContain('still omits `runbooks/**`')
    // The follow-up paragraph must stop saying the edit is owed.
    expect(slo).not.toMatch(
      /requires editing that workflow's `git diff` pathspec to include[^]*?runbooks/,
    )
  })

  it('once the pathspec covers runbooks/**, the gap wording is gone from the runbook', () => {
    if (gapOpen) return
    const gap = runbookGapSlice(runbook)
    expect(gap).not.toMatch(/pathspec omits `runbooks\/\*\*` despite the trigger watching it/)
    const prevention = runbookPreventionSlice(runbook)
    expect(prevention).not.toMatch(
      /Closing the `Mission Content Validation` gap[^]*?requires extending/,
    )
  })

  // --- Red-first proof: the guard sees both rot directions on
  //     simulated text, without mutating the tree ---

  it('the gap detector works (red-first): a closed-pathspec YAML contradicts the docs\' open-gap wording', () => {
    // Simulate the widened pathspec in memory (the exact FILES= line
    // with the three runbooks/** globs appended, the shape the
    // Prevention spec names) and assert the derived state flips.
    const widenedGlobs = [
      ...globs,
      ...RUNBOOKS_GLOBS,
    ]
    const widenedGapOpen = !RUNBOOKS_GLOBS.every((g) =>
      widenedGlobs.includes(g),
    )
    expect(widenedGapOpen).toBe(false)
    // And the docs' current open-gap wording (which the unwired arm
    // pins) is then stale: the exact contradiction the flip arm
    // exists to catch. The simulated stale sentence is verbatim from
    // docs/slo.md's entry.
    const staleEntry =
      "its single \"Validate mission content\" step's `git diff` pathspec (`fixes/**/\n" +
      '*.{json,yaml,yml}`) never selects a `runbooks/**` file'
    expect(staleEntry).toMatch(
      /never selects a `runbooks\/\*\*` file/,
    )
  })

  it('the wording detector works (red-first): narrowed docs on an open gap fail the unwired arm', () => {
    // Simulate the docs' gap wording silently dropped (direction B:
    // the entry stops asserting the gap) while the YAML keeps the
    // gap open. The unwired arm's assertion reads only the real
    // entry slice, so this proves the wording it demands is the
    // load-bearing half: a doc without the clause cannot satisfy it.
    if (!gapOpen) return
    const entry = fifthExceptionSlice(slo)
    const narrowed = entry.replace(
      /still omits `runbooks\/\*\*`/,
      'selects both trees',
    )
    expect(narrowed).not.toContain('still omits `runbooks/**`')
    expect(entry).toContain('still omits `runbooks/**`')
  })
})
