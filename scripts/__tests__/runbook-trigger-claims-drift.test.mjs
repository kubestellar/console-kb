/**
 * runbook-trigger-claims-drift.test.mjs
 *
 * Documentation-drift invariants for prose claims about workflow trigger
 * sets and step inventories (console-kb#4194; the third finding class the
 * repository's doc-drift suites do not cover).
 *
 * The class: an operational document asserts a workflow's trigger shape
 * or step inventory, the workflow later gains/loses a trigger or step,
 * and nothing fails. #4194 found three live sites:
 *
 *   1. runbooks/incident-response-index-publish-failure.md claimed
 *      mission-safety-scan.yml and validate-schema.yml "both of which
 *      only run `on: pull_request`" - but validate-schema.yml has
 *      carried push/schedule/workflow_dispatch triggers since 2026-03-12
 *      (#880), before the runbook was written (2026-09-02, #3139). The
 *      claim was wrong on landing day, and the runbook's detection
 *      guidance under-used the push run's full-tree sweep.
 *   2. runbooks/incident-response-unsafe-mission-merge.md described
 *      mission-content-validation.yml's "two validation steps" and quoted
 *      "No install missions changed" / "No solution files changed" log
 *      lines - but PR #3658 (2026-10-03, a month after the text was
 *      written) consolidated the workflow to a single step whose script
 *      prints a different vocabulary, so a responder following the
 *      symptom text looks for log output that can never appear.
 *   3. docs/slo.md section 2 repeated the "these checks run
 *      `on: pull_request` only" claim for the safety scan + schema
 *      validation pair.
 *
 * Source of truth is the workflow YAML itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-driven inventory gates): the
 * trigger sets and step inventories are derived from
 * .github/workflows/*.yml at test time, never from a hand-maintained
 * copy. Both directions are pinned:
 *
 *   - the docs must not re-assert a trigger shape the YAML contradicts
 *     (the "only run `on: pull_request`" class for a workflow whose
 *     `on:` block carries more events, and the stale step/log-line
 *     vocabulary for mission-content-validation.yml);
 *   - the corrected docs must keep carrying the accurate inventory, so
 *     the prose cannot silently drop the push-run guidance and return to
 *     the wrong premise.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes. Runs inside the existing Scripts Tests job.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const INDEX_PUBLISH_RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-index-publish-failure.md',
)
const UNSAFE_MERGE_RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-unsafe-mission-merge.md',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/**
 * Reads a workflow file's top-level `on:` trigger event names.
 *
 * Convention note (same plain-text regex convention
 * scheduled-fleet-inventory-drift.test.mjs uses): the repo's workflow
 * files indent trigger keys with exactly two spaces under a line-initial
 * `on:`; `permissions:` follows the `on:` block in every file this
 * suite reads, which bounds the scan.
 */
function workflowTriggerEvents(file) {
  const body = readFileSync(join(WORKFLOWS_DIR, file), 'utf-8')
  const onIndex = body.indexOf('\non:')
  if (onIndex === -1 && !body.startsWith('on:')) return []
  const start = onIndex === -1 ? 0 : onIndex + 1
  const onBlock = body.slice(start, body.indexOf('\npermissions:'))
  return [...onBlock.matchAll(/^  ([a-z_]+):/gm)].map((m) => m[1])
}

/** Lists a workflow's step names (top-level job step `- name:` lines). */
function workflowStepNames(file) {
  const body = readFileSync(join(WORKFLOWS_DIR, file), 'utf-8')
  return [...body.matchAll(/^      - name: (.+)$/gm)].map((m) => m[1].trim())
}

describe('runbook trigger-claim drift guards (#4194)', () => {
  const indexPublish = readFileSync(INDEX_PUBLISH_RUNBOOK, 'utf-8')
  const unsafeMerge = readFileSync(UNSAFE_MERGE_RUNBOOK, 'utf-8')
  const slo = readFileSync(SLO, 'utf-8')

  // --- Derived inventories (source of truth: the workflow YAML) ---

  it('derives the three workflows\' trigger sets from the YAML (the guard has a subject)', () => {
    // A renamed workflow file or a restructured `on:` block must fail
    // here loudly, not let the claim assertions below pass vacuously.
    expect(workflowTriggerEvents('validate-schema.yml')).toEqual(
      expect.arrayContaining(['pull_request', 'push', 'schedule', 'workflow_dispatch']),
    )
    expect(workflowTriggerEvents('mission-safety-scan.yml')).toEqual(['pull_request'])
    expect(workflowTriggerEvents('mission-content-validation.yml')).toEqual(['pull_request'])
  })

  // --- Site 1: index-publish-failure runbook vs validate-schema.yml ---

  it('the index-publish runbook does not call validate-schema.yml pull_request-only', () => {
    // The #4194 stale claim, verbatim: "both of which only run
    // `on: pull_request`". While validate-schema.yml carries
    // push/schedule/dispatch triggers, this sentence asserts a trigger
    // shape the YAML contradicts.
    expect(indexPublish).not.toContain('only run `on: pull_request`')
    // And the accurate direction: the runbook must keep naming the
    // push/schedule/dispatch inventory and the post-merge backstop, so
    // the correction cannot be silently reverted to the wrong premise.
    expect(indexPublish).toContain('no gate from `mission-safety-scan.yml` (which only runs `on: pull_request`)')
    expect(indexPublish).toContain('post-merge backstop')
    // The detection guidance must keep the sweep step that uses the gate.
    expect(indexPublish).toContain('node scripts/validate-schema.mjs --all')
  })

  it('the runbook\'s safety-scan claim matches the YAML (genuinely pull_request-only)', () => {
    // mission-safety-scan.yml runs only on pull_request today; the
    // runbook keeps that accurate half. If the workflow ever gains a
    // schedule or push trigger, this pins the doc to follow.
    const events = workflowTriggerEvents('mission-safety-scan.yml')
    if (events.length === 1 && events[0] === 'pull_request') {
      expect(indexPublish).toContain(
        '`mission-safety-scan.yml` (which only runs `on: pull_request`)',
      )
    } else {
      // The workflow gained a trigger: the runbook's parenthetical is
      // now stale the other way. Fail so the doc follows the YAML.
      expect(
        indexPublish,
        'mission-safety-scan.yml now triggers on: ' + events.join(', ') +
          ' - update the runbook parenthetical in the same change',
      ).not.toContain('`mission-safety-scan.yml` (which only runs `on: pull_request`)')
    }
  })

  it('the runbook\'s validate-schema push/schedule/dispatch claim matches the YAML', () => {
    const events = workflowTriggerEvents('validate-schema.yml')
    for (const ev of ['push', 'schedule', 'workflow_dispatch']) {
      expect(
        events,
        `validate-schema.yml no longer carries the ${ev} trigger - the index-publish runbook's Scope paragraph and Detection step 3 cite it`,
      ).toContain(ev)
    }
  })

  // --- Site 2: unsafe-mission-merge runbook vs mission-content-validation.yml ---

  it('the unsafe-mission-merge runbook describes the workflow\'s real step inventory', () => {
    // The pre-#4194 text described "two validation steps" and a
    // "Validate mission quality" step that #3658 deleted. Derived from
    // the YAML: the workflow must keep exactly one validation step, and
    // the runbook must not name the deleted one.
    const steps = workflowStepNames('mission-content-validation.yml')
    const validationSteps = steps.filter((s) => /^Validate mission/.test(s))
    expect(
      validationSteps,
      'mission-content-validation.yml changed shape - the unsafe-mission-merge runbook\'s gap section describes its single validation step: ' + steps.join('; '),
    ).toEqual(['Validate mission content'])
    expect(unsafeMerge).not.toContain('"Validate mission quality" step')
    expect(unsafeMerge).not.toContain('two validation steps')
    expect(unsafeMerge).not.toContain('both the "Validate mission quality" and "Validate')
  })

  it('the runbook\'s quoted log vocabulary is the script\'s real vocabulary', () => {
    // The pre-#4194 symptom text told a responder to look for
    // "No install missions changed" / "No solution files changed" -
    // strings that appear nowhere in the workflow or the script it
    // runs, so the instruction can never be satisfied.
    expect(unsafeMerge).not.toContain('No install missions')
    expect(unsafeMerge).not.toContain('No solution files changed')
    // The corrected symptom names the real empty-run shape: the
    // summary JSON line's filesValidated field and the pass line.
    expect(unsafeMerge).toContain('"filesValidated":0')
    expect(unsafeMerge).toContain('Content validation passed')
  })

  it('the runbook keeps the manual check command the gap section promises', () => {
    // The correction's value-add: since #3658 the heuristics live in
    // the script, so a responder can re-check a merged runbooks/**
    // file by hand. This pins that the command stays documented.
    expect(unsafeMerge).toContain('node scripts/mission-content-validation.mjs')
    expect(unsafeMerge).toContain('#3658')
  })

  // --- Site 3: docs/slo.md section 2 ---

  it('docs/slo.md section 2 states the pair\'s real trigger split', () => {
    // The pre-#4194 text: "these checks run `on: pull_request` only" -
    // true for the safety scan, false for validate-schema.yml.
    expect(slo).not.toContain('these checks run `on: pull_request` only')
    // The corrected line names both halves of the split.
    expect(slo).toContain('`Mission Safety Scan` runs `on: pull_request` only')
    expect(slo).toContain('`Validate Mission Schema` also runs on qualifying `push`es to `master`')
  })

  // --- Red-first proof: the guard sees the pre-fix text ---

  it('the stale-claim detector works (red-first): the #4194 strings fail these assertions on the pre-fix docs', () => {
    // Simulate the pre-fix documents so the guard's teeth are proven
    // without mutating the tree. Each string is the verbatim stale
    // claim from the finding; the assertions the corrected docs pass
    // must reject these.
    const staleIndexPublish =
      'no gate from `mission-safety-scan.yml` or the PR path of\n' +
      '`validate-schema.yml` (both of which only run `on: pull_request`).'
    expect(staleIndexPublish).toContain('only run `on: pull_request`')
    expect(workflowTriggerEvents('validate-schema.yml')).toEqual(
      expect.arrayContaining(['push', 'schedule', 'workflow_dispatch']),
    )
    // The contradiction the guard exists to catch: the stale claim
    // asserts exactly one trigger while the YAML carries four.
    const claimed = ['pull_request']
    const actual = workflowTriggerEvents('validate-schema.yml')
    expect(claimed.every((c) => actual.includes(c))).toBe(true)
    expect(actual.length).toBeGreaterThan(claimed.length)

    const staleSymptom =
      'the job\'s log shows "No install missions\n' +
      'changed" and "No solution files changed" on both validation steps'
    expect(staleSymptom).toContain('No install missions')
    expect(workflowStepNames('mission-content-validation.yml')).toEqual(
      expect.not.arrayContaining(['Validate mission quality']),
    )
  })
})
