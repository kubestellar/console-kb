import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_POLICY_CUTOFF_ISO } from '../lib/startup-failure-patrol.mjs'

/**
 * startup-failure-patrol-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the patrol's two silent modes
 * (clean-window-body and patrol-summary), the alert-canary doc-drift
 * shape applied to the patrol's own outcome wiring:
 *
 *   1. while no executed line of any `.github/workflows/*.yml`
 *      invokes the modes, the runbook's "Closing the loop" paragraph
 *      must keep the close condition, the human-closes rule and the
 *      not-yet-wired wording, `docs/slo.md` must keep the half-wired
 *      record naming where the spec lives (runbook Prevention spec 8),
 *      and the spec itself must stay in the runbook with its YAML
 *      blocks so a workflows-capable lane can apply it mechanically;
 *   2. once a wiring step lands (any workflow file invoking either
 *      mode), these assertions flip in the same change: the docs'
 *      not-yet-wired wording must be dropped and replaced by the
 *      landed-note shape, the same flip the alert-canary and spec-6
 *      suites enforce for their halves. The slo.md flip assertions
 *      read only THIS half's own paragraph (sliced between its
 *      section anchor and the one that follows it): the freshness
 *      tier-body half carries its own copy of the same hand-off
 *      wording, and a whole-file pin let the patrol's own wiring PR
 *      (#4096) redden the tier-body suite while this suite's wired
 *      arm also demanded the tier-body paragraph's phrase be gone -
 *   3. the modes stay defined in the script the docs cite, so the
 *      citation cannot rot (the mode strings must appear in
 *      scripts/startup-failure-patrol.mjs).
 *
 * What a regression here would hide: the burst-tracking issue waiting
 * forever for the clean-window all-clear its close condition demands
 * (no workflow step delivers it), and a patrol run whose outcome -
 * clean, burst, or dead query - leaves nothing grep-able behind.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is why
 * the spec home exists at all).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')
const SCRIPT = join(REPO_ROOT, 'scripts', 'startup-failure-patrol.mjs')

/**
 * The patrol half's own slice of docs/slo.md: from this half's
 * section anchor to the next section that follows it. The slo.md
 * flip assertions read only this slice so that another half's
 * paragraph (which carries its own copy of the same hand-off
 * wording) cannot flip them - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the tier-body suite's slice uses: a moved heading
 * must fail the suite, not silently widen the slice.
 */
function patrolParagraph(slo) {
  const start = slo.indexOf('The startup-failure patrol has the same half-wired shape')
  const end = slo.indexOf('The section 2 "fifth known exception" above')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'patrol paragraph anchors missing or out of order in docs/slo.md; ' +
        'update patrolParagraph() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file's executed body invokes the mode. */
function workflowsInvoke(modeString) {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes(modeString))
}

const CLEAN_WINDOW_MODE = 'clean-window-body'
const SUMMARY_MODE = 'patrol-summary'

it('keeps the recorded policy activation instant in the patrol runbook', () => {
  const detection = readFileSync(join(RUNBOOK_DIR, 'detection-and-response.md'), 'utf8')
  expect(detection).toContain('Policy activation cutoff')
  expect(detection).toContain('POLICY_CUTOFF')
  expect(detection).toContain(DEFAULT_POLICY_CUTOFF_ISO)
})

describe('startup-failure-patrol clean-window/summary doc drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf8')
  const script = readFileSync(SCRIPT, 'utf8')
  const cleanWindowWired = workflowsInvoke(CLEAN_WINDOW_MODE)
  const summaryWired = workflowsInvoke(SUMMARY_MODE)

  it('keeps the modes defined in the script the docs cite', () => {
    // The citation-rot guard: the runbook and slo.md point at modes by
    // name; if either mode is renamed away, every doc reference goes
    // stale silently.
    expect(script).toContain(`case '${CLEAN_WINDOW_MODE}':`)
    expect(script).toContain(`case '${SUMMARY_MODE}':`)
    expect(script).toContain("expected list-runs|patrol-body|clean-window-body|patrol-summary")
  })

  it('the runbook carries the close condition and its human-closes rule', () => {
    // The durable home for the tracker's close condition: both halves
    // named, and the closing act kept human (the patrol renders the
    // all-clear; a maintainer closes the issue with it as evidence).
    // Pins carry the literal wraps (the runbook wraps at ~76 columns).
    expect(runbook).toContain("**Closing the loop: the tracker's close condition.**")
    expect(runbook).toContain('stays open until TWO conditions')
    expect(runbook).toContain('patrol window reports a clean pass over its full lookback')
    expect(runbook).toContain('ending an incident stays a human\nact')
  })

  it('the runbook carries spec 8 with both step YAML blocks while unwired', () => {
    if (cleanWindowWired && summaryWired) return
    // The spec is the workflows lane's mechanical apply sheet: the
    // heading, both steps, and the load-bearing PATROL_STATUS note
    // must stay in the runbook until the workflow half lands.
    expect(runbook).toContain(
      '### Spec 8: `startup-failure-patrol.yml` clean-window and patrol-summary steps',
    )
    expect(runbook).toContain('- name: Comment clean window on open tracker')
    expect(runbook).toContain('- name: Write patrol outcome record')
    expect(runbook).toContain("if: steps.list.outputs.run_count == '0'")
    expect(runbook).toContain("if: always()")
    expect(runbook).toContain('startup-failure-patrol.mjs clean-window-body')
    expect(runbook).toContain('startup-failure-patrol.mjs patrol-summary')
    // The outcome-not-count rule is the spec's most losable line: a
    // future editor simplifying the PATROL_STATUS expression to read
    // the count alone is exactly the false-all-clear regression the
    // compound expression exists to prevent. The pin carries the
    // literal wrap (the runbook wraps at ~76 columns).
    expect(runbook).toContain('keys\non the list step\'s *outcome*, not its count')
    // The Scope table's patrol row must name the two modes as
    // landed-but-unwired, the same way the freshness-audit row names
    // its unwired spec-6 filing step, so a reader of the fleet
    // inventory alone cannot take the modes for delivered.
    expect(runbook).toContain('two landed-but-unwired modes (spec 8)')
    expect(runbook).toContain('`clean-window-body` (the all-clear the tracker\'s close condition waits for)')
    expect(runbook).toContain('`patrol-summary` (the run\'s structured outcome record)')
  })

  it('docs/slo.md records the half-wired state and names the spec home', () => {
    if (cleanWindowWired && summaryWired) return
    expect(slo).toContain('The startup-failure patrol has the same half-wired shape')
    expect(slo).toContain('`clean-window-body` mode')
    expect(slo).toContain('`patrol-summary` mode')
    expect(slo).toContain('is not yet invoked by any workflow')
    expect(slo).toContain('workflows-capable lane or a maintainer')
    expect(slo).toContain('spec 8')
  })

  it('the docs match the wiring state: not-yet-wired wording only while no workflow invokes the modes', () => {
    // Scoped to this half's own paragraph (see the header): the
    // freshness tier-body half carries its own copy of the same
    // hand-off wording, and a whole-file pin demanded the tier-body
    // paragraph's phrase be gone the moment the patrol's wiring
    // landed (the #4096 collision).
    const para = patrolParagraph(slo)
    if (!cleanWindowWired && !summaryWired) {
      // Not yet wired: both docs must keep the not-yet-wired wording
      // and must not claim the workflow delivers the all-clear.
      expect(runbook).toContain('is not yet\ninvoked by any workflow')
      expect(runbook).toContain('likewise landed-but-not-wired')
      expect(slo).not.toMatch(/the patrol delivers its own all-clear/)
    } else {
      // Wired: the not-yet-wired wording must have been dropped in
      // the same change that added the wiring steps.
      expect(runbook).not.toContain('is not yet\ninvoked by any workflow')
      expect(para).not.toContain('is not yet invoked by any workflow')
    }
  })

  it('the workflow wiring state is what the docs claim (flip guard)', () => {
    // The filesystem-side companion to the conditional test above:
    // while the docs say not-yet-wired, no workflow may invoke the
    // modes (a wiring step landing without the doc flip fails here);
    // once wired, this pins the landed state from the tree.
    if (!cleanWindowWired && !summaryWired) {
      expect(cleanWindowWired).toBe(false)
      expect(summaryWired).toBe(false)
    } else {
      expect(cleanWindowWired || summaryWired).toBe(true)
    }
  })

  it('the spec 8 banner in prevention-specs.md matches the wiring state (both directions)', () => {
    // Issue #4223: PR #4096 flipped the Scope table row and the
    // slo.md paragraph when the two steps landed, but missed the
    // spec's own opening banner in prevention-specs.md, which read
    // "Not yet landed" for six days while the steps ran on every
    // patrol run. Neither suite read the banner: this suite's flip
    // assertions slice detection-and-response.md and slo.md, and
    // workflow-half-tracker-drift's umbrella skips a section whose
    // banner says Landed (the stale banner kept the section out of
    // the skip, but its per-half arm only asserts the mode string).
    // This pin reads the banner itself, in both directions:
    const prevention = readFileSync(
      join(RUNBOOK_DIR, 'prevention-specs.md'),
      'utf8',
    )
    const heading =
      "### Spec 8: `startup-failure-patrol.yml` clean-window and patrol-summary steps (the patrol's two silent modes)"
    const start = prevention.indexOf(heading)
    if (start === -1) {
      throw new Error(
        'spec 8 heading missing from prevention-specs.md; update this test when the section moves',
      )
    }
    // The banner region: the heading plus the first 400 characters
    // that follow it. The opening banner paragraph is what must match
    // the wiring state; the numbered gap list and the YAML blocks
    // that follow carry history, not status, so the slice stops well
    // before them (both the stale "Not yet landed" wording and the
    // landed note sit inside the first 400 characters).
    const banner = prevention.slice(start, start + 400)
    if (!cleanWindowWired && !summaryWired) {
      // Unwired again (steps removed): the banner must say so.
      expect(banner).toContain('Not yet landed')
    } else {
      // Wired: the banner must not claim the modes are uninvoked.
      expect(banner).not.toContain('Not yet landed')
      expect(banner).not.toContain(
        'No executed line of any workflow invokes either mode yet',
      )
    }
  })

  it('the summary event stays registered in the renderer the record feeds', () => {
    // The registry-drift suite (render-ci-step-summary-registry-drift)
    // already fails on an unregistered emitter; this pins the pairing
    // from the doc side so the slo.md claim "registered in
    // render-ci-step-summary.mjs's KNOWN_EVENTS" cannot rot.
    const renderer = readFileSync(
      join(REPO_ROOT, 'scripts', 'render-ci-step-summary.mjs'),
      'utf8',
    )
    expect(renderer).toContain("'startup-failure-patrol-summary'")
    expect(slo).toContain('registered in')
  })

  // ── the run-wide action leg's wiring, pinned wired (issue #4238,
  // the tap #1028 class - the one action leg the workflow binds
  // through env.PATROL_ACTION rather than a step output): the leg is
  // live, so these pins hold it live in both directions. A workflow
  // edit that drops the summary step's binding, or drops one of the
  // four $GITHUB_ENV writes that set it (comment/issue on the burst
  // steps, clean_window/none on the clean-window step), silently
  // reverts every record's run-wide action to "unknown" - the exact
  // dead hand-off the tap sibling filed as its #1028 - and these
  // pins fail before the record half can be blamed for it.
  it('the summary step binds PATROL_ACTION from the workflow env', () => {
    const PATROL_ACTION_BOUND = true
    const wf = readFileSync(
      join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
      'utf8',
    )
    const steps = wf.split(/^ {6}- /m).slice(1)
    const summaryStep = steps.find((s) => /Write patrol outcome record/.test(s.split('\n')[0]))
    expect(summaryStep, 'the patrol workflow has a summary step').toBeDefined()
    const envHeader = /\n {8}env:\n/.exec(summaryStep)
    let binds = false
    if (envHeader !== null) {
      const envLines = summaryStep.slice(envHeader.index + envHeader[0].length).split('\n')
      for (const line of envLines) {
        if (line.trim() === '') continue
        const indent = line.length - line.trimStart().length
        if (indent <= 8) break
        if (/^ {10}PATROL_ACTION:/.test(line)) { binds = true; break }
      }
    }
    expect(binds).toBe(
      PATROL_ACTION_BOUND,
      binds
        ? 'the summary step binds PATROL_ACTION but PATROL_ACTION_BOUND is false; flip the constant in the same change (issue #4238)'
        : 'the summary step no longer binds PATROL_ACTION (issue #4238): every record\'s run-wide action silently reads unknown - restore the env line or flip PATROL_ACTION_BOUND in the same change',
    )
  })

  it('the burst arm writes PATROL_ACTION on every non-error exit path', () => {
    // The four writes the binding reads: comment/issue from the burst
    // steps (each after its gh call), clean_window/none from the
    // clean-window resolution step's two branches. The dead-query arm
    // writes nothing by design - the binding's `|| 'unknown'` arm
    // carries the record there, which is why `unknown` (not `skipped`)
    // is the word every dead-query record carries in this repository
    // (the tap sibling's #855 shape writes `skipped`; this suite pins
    // this repository's shape, and the vocabulary guard's coherence
    // rule accepts both).
    const wf = readFileSync(
      join(WORKFLOWS_DIR, 'startup-failure-patrol.yml'),
      'utf8',
    )
    const writes = [...wf.matchAll(/^ {10,}echo "PATROL_ACTION=([a-z_]+)" >> "\$GITHUB_ENV"$/gm)].map((m) => m[1])
    for (const word of ['comment', 'issue', 'clean_window', 'none']) {
      expect(writes, `expected a PATROL_ACTION=${word} write, got: ${JSON.stringify(writes)}`).toContain(word)
    }
  })

  it('the script guards the leg the wiring feeds (the vocabulary and coherence the record depends on)', () => {
    // The script half of issue #4238: the vocabulary guard and the
    // status/action coherence checks the wired binding depends on -
    // a dropped guard would let a future workflow edit (a renamed
    // action word, a crossed binding) emit a record nothing can
    // interpret, with no failing step. The vocabulary constant is
    // pinned from the lib beside its arm siblings, and the CLI's
    // guard and coherence diagnostics are pinned by name.
    const lib = readFileSync(
      join(REPO_ROOT, 'scripts', 'lib', 'startup-failure-patrol.mjs'),
      'utf8',
    )
    expect(lib).toContain("export const PATROL_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'clean_window', 'skipped', 'unknown']")
    expect(script).toContain("invalid PATROL_ACTION '${patrolAction}'")
    expect(script).toContain("PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'pass'")
    expect(script).toContain("PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'burst'")
    expect(script).toContain("PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'query_error'")
  })
})
