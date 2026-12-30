/**
 * patrol-watch-false-alarm-doc-drift.test.mjs
 *
 * Drift tests pinning the by-design-red exception's doc wording to
 * the patrol workflow's real exit contract, in both directions (the
 * console-marketplace #1473 shape, ported to this repository's split
 * runbook and vitest suite; the finding is console-kb issue #4355,
 * the console-kb instance of the false-twin class marketplace #1471
 * filed on that repository's own first firing (#1469/#1470 born 28
 * seconds apart) and this repository fired the same class 2026-12-19
 * (#4349/#4350 born 29 seconds apart).
 *
 * The failure monitor (`scheduled-workflow-failure-issue.yml`) watches
 * `Startup Failure Patrol` on `conclusion == 'failure'` for scheduled
 * runs, and until #4360 (the #4355 workflow half) the patrol's
 * detection-success path WAS a red run: its detector alarm steps
 * (`Check for stuck queued runs`, `Check for stuck in-progress runs`,
 * `Check for merged-without-validation runs`, `Check for
 * event-caller startup failures`) filed their class tracker and then
 * exited 1 by design ("so a detected window reds the patrol job"), so
 * every real detection also filed a false `Workflow failure: Startup
 * Failure Patrol` twin seconds later. The monitor's `workflow_run`
 * payload carries the run's conclusion, not its steps' outcomes, so
 * no gate-side discrimination was possible without changing what the
 * run itself concludes - which is what the landed fix did: the
 * alarm steps now conclude success on a detected window and the
 * record step carries the verdict (`*_status`/`*_action` legs). A
 * red patrol run once again means only "the patrol is broken".
 *
 * Both directions (the family's standard shape, from the
 * stuck-queued/merged-fork/event-caller wiring suites): while the
 * patrol workflow keeps the exit-1 alarm-step contract, the doc
 * surfaces must keep the exception wording; the moment a workflows
 * lane drops the by-design exit 1 (the finding's preferred fix,
 * landed as #4360), these same pins fail until the wording flips in
 * the same change - so neither half can silently drift from the
 * other. The flip has landed: the mirror arm below now owns the
 * wording and holds the exception OUT of the runbook while the
 * alarm steps stay green-on-detection.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes (this lane's token cannot push workflow files,
 * which is why the exception wording rather than the workflow fix is
 * what this suite pins; the workflow half landed through the
 * workflows-capable scanner lane, so this suite now pins the
 * landed green-on-detection contract from the repo side).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const PATROL_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'startup-failure-patrol.yml',
)

/**
 * The four alarm steps whose exit-1-by-design contract WAS the false
 * twin's mechanism (the stuck-inprogress step joined the family in
 * #4528, after #4355 named the original three; #4360 dropped the
 * executed `exit 1` from all four). The names are the workflow's own
 * step names, so a rename fails the guard-on-the-guard below first
 * rather than silently unpinning the doc (the same honesty arm the
 * merged-fork-unvalidated wiring suite carries for its step names).
 */
const ALARM_STEPS = [
  'Check for stuck queued runs',
  'Check for stuck in-progress runs',
  'Check for merged-without-validation runs',
  'Check for event-caller startup failures',
]

/** The step bodies' executed (non-comment, non-blank) lines: the
 * exit 1 the doc names must sit in an executed line of the step it
 * reddens, not in a comment describing it (the same executed-line
 * filter the marketplace sibling's suite established). */
function executedLines(block) {
  return block
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
}

/**
 * One alarm step's step block, from its `- name: <step>` line to the
 * next `- name:`/`- uses:` line at the same indent (the standard
 * block slicer the wiring suites use; steps are indented exactly six
 * spaces). Returns '' when the step is absent so the
 * guard-on-the-guard can fail with its own message.
 */
function stepBlock(workflowText, stepName) {
  const lines = workflowText.split('\n')
  const start = lines.findIndex(
    (line) => line.trim() === `- name: ${stepName}`,
  )
  if (start < 0) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^      (- name:|- uses:)/.test(line))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n')
}

describe('patrol-watch false-alarm doc drift', () => {
  const scope = readFileSync(
    join(RUNBOOK_DIR, 'scope-and-incident-classes.md'),
    'utf8',
  )
  const detection = readFileSync(
    join(RUNBOOK_DIR, 'detection-and-response.md'),
    'utf8',
  )
  const patrolWorkflow = readFileSync(PATROL_WORKFLOW, 'utf8')

  // The by-design exit contract is live when every alarm step still
  // carries an executed `exit 1` after its filing branch. This is the
  // state the doc's exception wording is anchored to; the finding's
  // workflow fix flips it, and the doc arms below flip with it.
  const exitContractLive = ALARM_STEPS.every((step) => {
    const block = stepBlock(patrolWorkflow, step)
    return (
      block.length > 0 &&
      executedLines(block).some((line) => line.trim() === 'exit 1')
    )
  })

  it('the patrol workflow still carries the three alarm steps this doc names', () => {
    // The guard on the guard: the exit-contract derivation reads the
    // steps by name; a step that no longer exists must fail here
    // loudly (renamed, merged or split) rather than making the
    // exit-contract arm below vacuously green.
    for (const step of ALARM_STEPS) {
      expect(
        stepBlock(patrolWorkflow, step).length > 0,
        `startup-failure-patrol.yml no longer carries the step "${step}" this suite keys on; update ALARM_STEPS in the same change (a renamed alarm step must keep its by-design exit contract or flip the doc arms below with it)`,
      ).toBe(true)
    }
  })

  it("the scope doc's Fixed paragraph states the by-design-red exception while the exit contract stands", () => {
    if (!exitContractLive) return // the workflow fix landed; the flipped arm below owns the wording
    // The Fixed paragraph is the surface that states the monitor
    // watches every workflow in the table; without the exception it
    // reads as "a red patrol is always a broken patrol", which the
    // three alarm steps make false on every detected window.
    expect(scope).toContain(
      'A red run is therefore no longer visible only via the Actions tab',
    )
    // \s+ forms: the exception is wrapped prose (the marketplace
    // sibling's one-line table row needed no tolerance, this
    // repository's Fixed paragraph does).
    expect(scope).toMatch(
      /cannot\s+tell\s+a\s+detected\s+window\s+from\s+a\s+broken\s+patrol/,
      "the scope doc's Fixed paragraph states the alert files on `conclusion == 'failure'` but does not name the by-design-red exception: a triager landing on a false `Workflow failure: Startup Failure Patrol` twin has no in-repo explanation while the patrol workflow keeps its exit-1 alarm steps",
    )
    expect(scope).toMatch(
      /`exit\s+1`\s+by\s+design/,
      "the exception must keep naming the alarm steps' exit-1-by-design contract - the mechanism is the sentence's load-bearing why",
    )
    expect(scope).toMatch(
      /issues\/4355/,
      'the exception must cite issue #4355 (the finding that carries the workflow-side fix and the live evidence)',
    )
    expect(scope).toMatch(
      /startup-failure-patrol-summary/,
      "the exception must point the triager at the run's own outcome record: `status: pass` with a detected window leg is the patrol succeeding, and that is the tell that separates a false twin from a broken patrol",
    )
  })

  it("the detection part's primary-signal paragraph states the same exception", () => {
    if (!exitContractLive) return
    // The Detection section's opening sentence hands the auto-filed
    // issue to the responder as the primary signal; the exception
    // belongs at that hand-off, before the manual check below sends
    // the responder to the run history.
    const para = detection.split('## Detection', 2)[1]?.split('##', 1)[0] ?? ''
    expect(
      para.length > 0,
      'the detection part must keep its Detection section: the primary-signal paragraph and its by-design-red exception live there',
    ).toBe(true)
    expect(para).toMatch(
      /except\s+on\s+the\s+patrol's\s+detection\s+path/,
      "the Detection section's primary-signal paragraph must name the patrol's detection-path exception: without it the section's first instruction sends a triager of a false twin hunting a workflow failure that never happened",
    )
    expect(para).toMatch(
      /startup-failure-patrol-summary/,
      'the exception must point at the outcome record in the Detection section too - that is where a responder is told how to read the signal',
    )
  })

  it('a landed exit-contract flip takes the exception wording with it', () => {
    // The mirror arm: once a workflows lane drops the by-design exit
    // 1 (the finding's preferred fix), no doc surface may still tell
    // a triager that a detected window reds the patrol - the sentence
    // would describe a mechanism the workflow no longer carries, and
    // the false twin it warns about can no longer fire. The arms
    // above no-op in that state; this one owns the flip.
    if (exitContractLive) return
    for (const [label, text] of [
      ['scope-and-incident-classes.md', scope],
      ['detection-and-response.md', detection],
    ]) {
      expect(
        text,
        `${label} still carries the by-design-red exception wording but startup-failure-patrol.yml no longer exits 1 on its alarm steps (the workflow fix landed): flip the exception wording in the same change so the docs describe the workflow's real exit contract`,
      ).not.toMatch(
        /cannot\s+tell\s+a\s+detected\s+window\s+from\s+a\s+broken\s+patrol|except\s+on\s+the\s+patrol's\s+detection\s+path/,
      )
    }
  })

  it("the doc exception cannot outlive the alarm steps it names", () => {
    // The direct honesty arm (the merged-fork suite's shape): the
    // three step names the scope doc's exception carries must be the
    // workflow's real step names, so a rename that misses the doc
    // reddens here rather than leaving the exception pointing at
    // steps that no longer exist. The detection part names the
    // mechanism in prose without the step list; only the scope
    // paragraph carries the step names.
    if (!exitContractLive) return
    for (const step of ALARM_STEPS) {
      expect(
        scope.includes(`\`${step}\``),
        `scope-and-incident-classes.md's by-design-red exception must keep naming the alarm step "${step}" it documents; a step rename must update the doc in the same change`,
      ).toBe(true)
    }
  })
})
