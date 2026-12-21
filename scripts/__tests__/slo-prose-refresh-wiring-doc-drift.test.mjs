/**
 * slo-prose-refresh-wiring-doc-drift.test.mjs
 *
 * Drift tests pinning the generated-count prose refresh's wiring
 * claim to `.github/workflows/build-index.yml`'s actual state (issue
 * #4363).
 *
 * `scripts/slo-prose-refresh.mjs` rewrites the ONE
 * `<N> generated ones` number in `docs/slo.md` from the index the
 * same automation re-commits, so the prose can never lag the index
 * past one auto-commit. The splice is behavior-tested in
 * `scripts/__tests__/slo-prose-refresh.test.mjs` (in-process, per
 * the CLI entry coverage floor); the workflow half invoking it lives
 * under `.github/workflows/build-index.yml` (one
 * `node scripts/slo-prose-refresh.mjs` line inside the
 * `Commit and push index` step's retry loop, after every
 * `node scripts/build-index.mjs` rebuild, plus `docs/slo.md` added
 * to that step's `git add` - Prevention spec 20 carried the exact
 * YAML before it landed), landed 2026-12-20 by a workflows-capable
 * lane, and the adoption-signals paragraph in docs/slo.md documents
 * the refresh as automation-owned.
 *
 * Both directions are pinned, the same shape every wiring doc-drift
 * suite in this family carries:
 *
 * - while no executed line of the workflow invokes the script, the
 *   docs/slo.md adoption-signals paragraph must keep describing the
 *   generated count as refreshed by automation in a way that names
 *   the refresh's pending state, and Prevention spec 20 must carry
 *   the step YAML;
 * - once a step invokes `slo-prose-refresh.mjs`, the same PR flips
 *   the recorded-broken-state constant, flips the spec's banner, and
 *   updates the adoption-signals paragraph's automation wording to
 *   the landed voice; either half landing alone fails this suite.
 *
 * The pin is anchored to the paragraph's own subject on BOTH
 * sides of the flip (the #4096 collision class): docs/slo.md carries
 * several near-identical "waiting for a workflows-capable lane"
 * clauses whose own steps stay genuinely unwired, and an un-anchored
 * assertion scanning the whole document fails the suite on a doc
 * that is right when a sibling entry's clause trips it.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SPEC = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'prevention-specs.md',
)
const BUILD_INDEX_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'build-index.yml')
const PLATFORM_GEN_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'platform-install-gen.yml',
)
const CNCF_INSTALL_GEN_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'cncf-install-gen.yml',
)
const SCRIPT = join(REPO_ROOT, 'scripts', 'slo-prose-refresh.mjs')

/**
 * Records the wiring state this suite pins: `false` while no workflow
 * step invokes scripts/slo-prose-refresh.mjs (the
 * recorded-broken-state convention). The same PR that lands the step
 * flips this constant to `true` AND flips the spec's banner; either
 * half landing alone fails this suite.
 */
export const REFRESH_STEP_INVOKE = true

/**
 * Records the third index-committing workflow's state (the #4347
 * folded finding, 2026-12-21): `true` since the invocation landed
 * 2026-12-21 in `cncf-install-gen.yml`'s auto-review job's "Create
 * PR" step (`node scripts/slo-prose-refresh.mjs` before the staging,
 * `docs/slo.md` added to the `git add` line) by a workflows-capable
 * lane. The workflow rebuilds and directly commits a regenerated
 * `fixes/index.json` (its collect job's "Review: Rebuild index"
 * step; its auto-review job's "Create PR" staging) exactly like the
 * two workflows above, so its state stays pinned rather than
 * invisible: the landed state this constant records keeps the
 * workflow's invocation, the spec's third-workflow note, and the
 * docs/slo.md third-workflow paragraph in the landed voice together
 * (a revert of any one without the others fails this suite).
 */
export const CNCF_INSTALL_GEN_REFRESH_INVOKE = true

/**
 * The adoption-signals paragraph's own slice of docs/slo.md: from the
 * paragraph's opening anchor (the automation sentence that names
 * build-index.yml) to the next heading. The wording assertions read
 * only this slice so that another entry's paragraph (which carries
 * its own copy of the same hand-off wording) cannot trip them - the
 * PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the alert-issue-summary suite's slice uses: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function adoptionSignalsSlice(slo) {
  const start = slo.indexOf('The generated count is refreshed by automation')
  const end = slo.indexOf('## SLIs and SLOs')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'adoption-signals automation paragraph anchors missing or out of order in ' +
        'docs/slo.md; update adoptionSignalsSlice() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

describe('slo-prose-refresh wiring doc drift', () => {
  const slo = readFileSync(SLO, 'utf-8')
  const paragraph = adoptionSignalsSlice(slo)
  const spec = readFileSync(SPEC, 'utf-8')
  const workflow = readFileSync(BUILD_INDEX_WORKFLOW, 'utf-8')
  const platformGen = readFileSync(PLATFORM_GEN_WORKFLOW, 'utf-8')
  const cncfInstallGen = readFileSync(CNCF_INSTALL_GEN_WORKFLOW, 'utf-8')
  const script = readFileSync(SCRIPT, 'utf-8')
  const wired = workflow.includes('node scripts/slo-prose-refresh.mjs')
  const cncfInstallGenWired = cncfInstallGen.includes(
    'node scripts/slo-prose-refresh.mjs',
  )

  it('the script the docs cite stays defined (the citation cannot rot)', () => {
    expect(script).toContain('runCli')
    expect(script).toContain('slo-prose-refresh-summary')
  })

  it('the record stays registered in the renderer the docs name', () => {
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf-8',
    )
    expect(renderer).toContain("'slo-prose-refresh-summary'")
  })

  it('records the wiring state it pins (the constant and the tree agree)', () => {
    // The recorded-broken-state constant must name the tree's real
    // state: while it says false, no workflow may invoke the script;
    // the flip PR changes both in one change.
    expect(wired).toBe(REFRESH_STEP_INVOKE)
  })

  it('while the workflow half is unwired, the adoption-signals paragraph names the refresh script and its pending state', () => {
    if (wired) return // the flip arm below owns the wired state
    // The paragraph must name the refresh tool itself, so a reader
    // hitting the lag knows the closing half exists and where.
    expect(paragraph).toContain('slo-prose-refresh')
    expect(paragraph).toContain('Prevention spec 20')
    // The pending wording, anchored to THIS paragraph's own subject:
    // the script name, not a bare "waiting" a sibling entry could
    // satisfy (the #4096 collision class).
    expect(paragraph).toMatch(
      /No executed line of any workflow invokes[\s\S]*?slo-prose-refresh/,
    )
  })

  it('once a workflow step invokes slo-prose-refresh.mjs, the pending wording must be gone', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(paragraph).not.toMatch(
      /No executed line of any workflow invokes[\s\S]*?slo-prose-refresh/,
    )
    // And the landed state is claimed present-tense, anchored to the
    // script name.
    expect(paragraph).toContain('slo-prose-refresh')
    expect(paragraph).not.toMatch(
      /Prevention spec 20 in the[\s\S]*?waiting for a workflows-capable lane/,
    )
  })

  it('Prevention spec 20 carries the step YAML while the workflow half is unwired', () => {
    // The durable spec home: the exact step text a workflows-capable
    // lane applies. While the line is unwired the spec must carry it
    // with the Unlanded banner; the flip arm owns the landed voice.
    expect(spec).toContain(
      '### Spec 20: `build-index.yml` slo.md prose refresh',
    )
    expect(spec).toContain('node scripts/slo-prose-refresh.mjs')
    expect(spec).toContain('git add fixes/index.json docs/slo.md')
    if (!wired) {
      expect(spec).toContain('**Unlanded**')
    } else {
      expect(spec).toContain('**Landed')
    }
  })

  it('the spec places the refresh INSIDE the retry loop, after the rebuild (the rejected-push path recomputes)', () => {
    // A rejected push resets to latest master and rebuilds the index
    // there; a refresh line placed before the loop (or after it)
    // would commit a prose number computed from the pre-reset tree.
    // The structural pin: in the spec's YAML block, the refresh line
    // appears after the `while :; do` and before the `git commit`.
    const yamlStart = spec.indexOf(
      '### Spec 20: `build-index.yml` slo.md prose refresh',
    )
    const spec20 = spec.slice(yamlStart)
    const loopIdx = spec20.indexOf('while :; do')
    const refreshIdx = spec20.indexOf('node scripts/slo-prose-refresh.mjs')
    const commitIdx = spec20.indexOf('git commit -s -m')
    expect(loopIdx).toBeGreaterThan(-1)
    expect(refreshIdx).toBeGreaterThan(-1)
    expect(commitIdx).toBeGreaterThan(-1)
    expect(
      loopIdx,
      'the refresh must sit inside the retry loop (after `while :; do`)',
    ).toBeLessThan(refreshIdx)
    expect(
      refreshIdx,
      'the refresh must run before the commit it feeds',
    ).toBeLessThan(commitIdx)
  })

  it('while the workflow half is unwired, neither auto-index workflow carries the invocation (the grep-for-it diagnostic stays true)', () => {
    if (wired) return // the flip arm below owns the wired state
    expect(workflow).not.toContain('node scripts/slo-prose-refresh.mjs')
    expect(platformGen).not.toContain('node scripts/slo-prose-refresh.mjs')
  })

  it('once wired, build-index.yml invokes the script inside the commit step and stages docs/slo.md with the index', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(workflow).toContain('node scripts/slo-prose-refresh.mjs')
    expect(workflow).toContain('git add fixes/index.json docs/slo.md')
  })

  it('once wired, platform-install-gen.yml invokes the script after its index rebuild and stages docs/slo.md in its Create PR step', () => {
    if (!wired) return // the pending arm above owns the unwired state
    expect(platformGen).toContain('node scripts/slo-prose-refresh.mjs')
    expect(platformGen).toContain('git add fixes/platform-install/ fixes/index.json docs/slo.md')
  })

  it('the build-index workflow stays the check the spec describes (no silent rename)', () => {
    // The workflow file the spec is for must still exist and still
    // carry its commit step; a renamed step means the spec describes
    // a check this repository no longer runs.
    expect(workflow).toContain('name: Build Mission Index')
    expect(workflow).toContain('Commit and push index')
  })

  it('the SPLIT_HALVES enumeration carries the spec-20 half (the derivation guard the runbook inventory rule names)', () => {
    const tracker = readFileSync(
      join(
        REPO_ROOT,
        'scripts',
        '__tests__',
        'workflow-half-tracker-drift.test.mjs',
      ),
      'utf-8',
    )
    expect(tracker).toContain('node scripts/slo-prose-refresh.mjs')
    expect(tracker).toContain('build-index.yml` slo.md prose refresh')
  })

  it('records the third index-committing workflow\'s state (the constant and the tree agree, the #4347 folded finding)', () => {
    // cncf-install-gen.yml rebuilds and directly commits a
    // regenerated fixes/index.json like the two workflows above (its
    // collect job's "Review: Rebuild index" step; its auto-review
    // job's "Create PR" staging), so its refresh wiring state must be
    // recorded, not invisible: while this constant says false, the
    // workflow must carry no invocation, and the docs/spec arms below
    // must carry the uncovered state. The change that lands the
    // invocation flips all four in one change.
    expect(cncfInstallGenWired).toBe(CNCF_INSTALL_GEN_REFRESH_INVOKE)
  })

  it('while the third workflow is unwired, it still runs the index rebuild the invocation would follow (the site the fix lands at cannot rot)', () => {
    // The site a workflows-capable lane inserts the refresh at is the
    // Create PR step whose staging names fixes/index.json; a renamed
    // or restaged step means the folded finding's replacement text is
    // describing a step this workflow no longer runs.
    expect(cncfInstallGen).toContain('name: Generate CNCF Install Missions')
    expect(cncfInstallGen).toContain('Review: Rebuild index')
    expect(cncfInstallGen).toContain('Create PR')
    expect(cncfInstallGen).toContain('git add fixes/cncf-install/ fixes/index.json')
  })

  it('while the third workflow is unwired, docs/slo.md names its uncovered state and no "every auto-ingest" claim stands', () => {
    if (cncfInstallGenWired) return // the landed arm below owns the wired state
    // The adoption-signals paragraph must scope the refresh claim to
    // the workflows that carry it, and the third workflow's uncovered
    // state must be recorded with its own paragraph so a reader
    // auditing spec 20's coverage can tell the gap is known.
    expect(paragraph).not.toContain('runs on every auto-ingest\nand the window')
    expect(slo).toContain('Third index-committing workflow, not covered by the refresh')
    expect(slo).toContain('cncf-install-gen.yml')
  })

  it('once the third workflow is wired, the docs flip with it (either half alone fails)', () => {
    if (!cncfInstallGenWired) return // the pending arm above owns the unwired state
    expect(slo).not.toContain(
      'Third index-committing workflow, not covered by the refresh',
    )
    expect(cncfInstallGen).toContain('node scripts/slo-prose-refresh.mjs')
    expect(cncfInstallGen).toContain(
      'git add fixes/cncf-install/ fixes/index.json docs/slo.md',
    )
  })

  it('the spec\'s third-workflow note exists and names the workflow in both states (the durable spec home)', () => {
    expect(spec).toContain('Third index-committing workflow, recorded state')
    expect(spec).toContain('cncf-install-gen.yml')
    if (cncfInstallGenWired) {
      // The landed voice: the note must stop asserting the workflow
      // carries no invocation.
      expect(spec).not.toContain('and it carries\nno `slo-prose-refresh` invocation')
    } else {
      expect(spec).toContain('no `slo-prose-refresh` invocation')
    }
  })
})
