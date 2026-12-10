/**
 * alert-canary-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the alert-liveness canary: the
 * fourth alert blind spot docs/slo.md records, and the
 * "alerting workflow's own silent failure" bullet in
 * runbooks/incident-response-scheduled-workflow-failure/ (split #4145).
 *
 * Both halves have landed: the tested script half (`canary-run-count` /
 * `canary-body` in scripts/workflow-failure-notify.mjs, helpers in
 * scripts/lib/alert-canary.mjs) and, since 2026-12-07, the workflow
 * half (.github/workflows/alert-canary.yml, runbook spec 5). These
 * tests pin the LANDED state in BOTH directions, so the two halves
 * cannot drift apart silently:
 *
 *   1. detection is on the mode invocation itself - not step names or
 *      env - so any wiring shape that calls the tested mode counts as
 *      the canary, and removing the invocation flips these tests and
 *      forces the docs to follow in the same change;
 *   2. the docs must claim present-tense canary coverage only while a
 *      workflow invokes the mode, and the runbook's bullet must name
 *      the canary workflow file as the landed detector. The slo.md
 *      flip assertion reads only THIS half's own paragraph (sliced
 *      between its section anchor and the one that follows it): the
 *      freshness tier-body half carries its own copy of the same
 *      hand-off wording ('that edit needs a workflows-capable lane
 *      or a maintainer'), and a whole-file pin let a different
 *      half's unwired paragraph trip this suite's wired arm (the
 *      PR #4096 collision class);
 *   3. the runbook's spec 5 must carry the workflow YAML and the
 *      canary's defining lines, so the spec cannot silently disappear
 *      from the repository the way the origin issues' specs did
 *      (#3992's finding class: closed issues are not durable homes).
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOK_DIR = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/**
 * The canary half's own slice of docs/slo.md: from this half's
 * section anchor to the next section that follows it. The slo.md
 * flip assertion reads only this slice so that another half's
 * paragraph (which carries its own copy of the same hand-off
 * wording) cannot trip it - the PR #4096 collision class.
 *
 * Exits the test process loudly when either anchor is missing, the
 * same contract the tier-body and patrol suites' slices use: a moved
 * heading must fail the suite, not silently widen the slice.
 */
function canaryParagraph(slo) {
  const start = slo.indexOf("A fourth alert blind spot exists for the alert's own liveness:")
  const end = slo.indexOf('Separately, the section 2 "known exception"')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'canary paragraph anchors missing or out of order in docs/slo.md; ' +
        'update canaryParagraph() when the section headings move',
    )
  }
  return slo.slice(start, end)
}

/** True when any workflow file's executed body invokes the canary mode. */
function workflowsInvokeCanaryMode() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) =>
      readFileSync(join(WORKFLOWS_DIR, name), 'utf-8').includes('canary-run-count'),
    )
}

describe('alert-canary doc drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf-8')

  it('docs/slo.md records the fourth blind spot with the both-halves-landed state', () => {
    expect(slo).toContain("A fourth alert blind spot exists for the alert's own liveness:")
    expect(slo).toContain('Both halves have landed')
    expect(slo).toContain('canary-run-count')
    expect(slo).toContain('canary-body')
    expect(slo).toContain('scripts/lib/alert-canary.mjs')
    expect(slo).toContain('.github/workflows/alert-canary.yml')
    // The spec pointer stays: the workflow half's durable home is the
    // runbook, not a closed issue.
    expect(slo).toContain('section, spec 5')
  })

  it('the runbook names the canary modes and their tests as the landed half', () => {
    expect(runbook).toContain("The alerting workflow's own silent failure")
    expect(runbook).toContain('`canary-run-count` and `canary-body` modes')
    expect(runbook).toContain('scripts/lib/alert-canary.mjs')
    expect(runbook).toContain('scripts/__tests__/alert-canary.test.mjs')
    expect(runbook).toContain('scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs')
    // The canary workflow landed 2026-12-07: the bullet must name both
    // halves (tested modes + alert-canary.yml) and keep the manual
    // history check as the triage fallback, not the only detector.
    expect(runbook).toContain('.github/workflows/alert-canary.yml')
    expect(runbook).toContain('Both halves of the liveness canary for this')
    expect(runbook).not.toContain('manual history check stays the only detector')
  })

  it('the runbook carries spec 5 with its YAML, so the spec survives outside a closed issue', () => {
    expect(runbook).toContain(
      '### Spec 5: daily liveness canary for the alert workflow itself',
    )
    expect(runbook).toContain('**Landed 2026-12-07**')
    expect(runbook).toContain('```yaml')
    expect(runbook).toContain('name: Alert Workflow Canary')
    expect(runbook).toContain("cron: '30 6 * * *'")
    expect(runbook).toContain(
      'node scripts/workflow-failure-notify.mjs canary-run-count',
    )
    expect(runbook).toContain('node scripts/workflow-failure-notify.mjs canary-body')
    // The landed workflow itself must invoke the tested modes.
    const canary = readFileSync(join(WORKFLOWS_DIR, 'alert-canary.yml'), 'utf-8')
    expect(canary).toContain('canary-run-count')
    expect(canary).toContain('canary-body')
  })

  it('the docs match the wiring state: present-tense canary coverage only when a workflow invokes the mode', () => {
    const wired = workflowsInvokeCanaryMode()
    if (!wired) {
      // Not yet wired: the SLO doc must keep the not-yet wording and
      // must not claim a canary workflow exists on its own.
      expect(slo).toContain('spec 5; that edit needs a workflows-capable lane or a')
      expect(slo).not.toMatch(/alert-canary\.yml exists in this repository/)
    } else {
      // Wired: the not-yet wording must have been dropped in the same
      // change that added the wiring step. Scoped to this half's own
      // paragraph (see the header): the tier-body half's unwired
      // paragraph legitimately carries the hand-off wording.
      expect(canaryParagraph(slo)).not.toContain('that edit needs a workflows-capable lane or a')
      expect(runbook).not.toContain('manual history check stays the only detector')
    }
  })

  it('a workflow file carries the canary (flip guard, landed state)', () => {
    // The flip-guard companion to the test above: the canary landed
    // 2026-12-07, so this now asserts the wired state from the
    // filesystem side - if the invocation is removed, the conditional
    // test above flips to the not-yet branch and fails until the docs
    // follow, which is the same-change pairing this suite enforces.
    expect(workflowsInvokeCanaryMode()).toBe(true)
  })
})
