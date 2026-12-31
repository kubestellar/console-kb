/**
 * Drift guard for the unsafe-mission-merge runbook's Detection step 2
 * (console-kb#4544).
 *
 * The class: the runbook's step 2 used to tell an operator to run two
 * tree-wide greps over `fixes/ runbooks/` and its closing rule read
 * "step 2 matches a merged file" as a confirmed incident. The shipped
 * catalog has carried baselined findings for those exact patterns since
 * #4236 (scripts/mission-safety-catalog-baseline.json, 26 findings at
 * landing), so a tree-wide grep matched a dozen healthy files on every
 * clean checkout, so a responder following the runbook on a healthy tree
 * concluded "confirmed unsafe merge" and proceeded to Immediate
 * mitigation (`git revert` on `master`) of a commit that was not an
 * incident. The step's own intro text ("adjust the file list to the
 * suspect mission(s)") was the intended scope; the command block did
 * not implement it.
 *
 * Source of truth is the gate's own rule table (the ruling shape on
 * #4194/#4210, source-driven doc-drift guards): the two dangerous-
 * pattern regexes are derived from `scripts/lib/mission-safety-rules.mjs`
 * at test time, never hand-copied here. Both directions are pinned:
 *
 *   - the runbook's step-2 grep commands must quote the gate's two
 *     dangerous-pattern regexes (so the step cannot silently stop
 *     approximating the gate if the rule table changes);
 *   - the runbook must scope those greps to the suspect commit's own
 *     file list (`suspect-files.txt`), never the whole tree, and must
 *     carry the baseline-aware interpretation wording (so the "any
 *     match = incident" rule cannot come back while the catalog
 *     baseline exists).
 *
 * Pure filesystem reads: no network, no subprocess. Runs inside the
 * existing Scripts Tests job.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOK = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-unsafe-mission-merge.md',
)
const RULES = join(
  REPO_ROOT,
  'scripts',
  'lib',
  'mission-safety-rules.mjs',
)

/**
 * The gate's two dangerous-pattern regexes, derived from the rule
 * source. Derivation is a string scan of the module (not an import) so
 * a restructure of the rules file fails loudly here instead of letting
 * the assertions below pass vacuously.
 *
 * JS regex literals escape `/` as `\/` inside the literal; the runbook
 * quotes the same pattern as POSIX ERE (`grep -nE`), where a bare `/`
 * is a literal and `\/` is undefined behavior — so the extracted text
 * is normalized to the ERE form by unescaping `\/` before comparison.
 * The two founding patterns are selected by their leading literals
 * (`kubectl delete (namespace|ns|all)` / `rm\s+-rf?`), not position,
 * so an insertion above them in the rule table cannot reorder the
 * subject away.
 */
function gateDangerousPatternRegexes() {
  const src = readFileSync(RULES, 'utf-8')
  const flagged = [...src.matchAll(/\/(.+?)\/\.test\(content\)/g)].map(
    (m) => m[1].replace(/\\\//g, '/'),
  )
  const kubectl = flagged.find((r) =>
    r.startsWith('kubectl delete (namespace|ns|all)'),
  )
  const rm = flagged.find((r) => r.startsWith('rm\\s+-rf?'))
  if (!kubectl || !rm) {
    throw new Error(
      'mission-safety-rules.mjs no longer carries the two dangerous-pattern ' +
        'rule sites (kubectl delete ... --all / rm -rf root-home) this guard ' +
        'reads; update gateDangerousPatternRegexes() in ' +
        'unsafe-mission-merge-detection-drift.test.mjs',
    )
  }
  return [kubectl, rm]
}

/** The runbook's Detection step 2 code block (the block citing the greps). */
function detectionStepTwoSlice(runbook) {
  const start = runbook.indexOf('# 2. Scan the SUSPECT COMMIT')
  const end = runbook.indexOf('# 3. Confirm quality-scorer coverage')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(
      'unsafe-mission-merge runbook Detection step-2/step-3 anchors missing ' +
        'or out of order; update detectionStepTwoSlice() in ' +
        'unsafe-mission-merge-detection-drift.test.mjs',
    )
  }
  return runbook.slice(start, end)
}

describe('unsafe-mission-merge runbook Detection-step drift (#4544)', () => {
  const runbook = readFileSync(RUNBOOK, 'utf-8')
  const stepTwo = detectionStepTwoSlice(runbook)
  const gateRegexes = gateDangerousPatternRegexes()

  it('derives the gate dangerous-pattern regexes from the rule table (the guard has a subject)', () => {
    // The two founding regexes must still be the ones the step quotes;
    // a renamed/restructured rule table fails here loudly.
    expect(gateRegexes[0]).toBe(
      'kubectl delete (namespace|ns|all)\\b.*--all',
    )
    expect(gateRegexes[1]).toBe('rm\\s+-rf?\\s+(/|/\\*|~|\\$HOME)')
  })

  it("step 2 greps the gate's own dangerous-pattern regexes against the suspect file list", () => {
    for (const regex of gateRegexes) {
      expect(stepTwo).toContain(`grep -nE '${regex}'`)
    }
  })

  it("step 2 scopes the greps to the suspect commit's diff, never the whole tree", () => {
    // The fixed shape: the suspect file list comes from the commit's
    // own --name-only diff, not a tree-wide walk.
    expect(stepTwo).toContain('--diff-filter=AM')
    expect(stepTwo).toContain('suspect-files.txt')
    // The drift shape being guarded against: a tree-wide grep over the
    // catalog roots matches baselined dormant debt on every clean
    // checkout and reads as a confirmed incident.
    expect(stepTwo).not.toMatch(/grep -RPl .+ fixes\/ runbooks\//)
  })

  it('step 2 tells the reader to distinguish new debt from baselined debt', () => {
    // The baseline-aware interpretation: a match is only a finding if
    // the catalog baseline does not already carry the file.
    expect(stepTwo).toContain('mission-safety-catalog-scan.mjs')
    expect(stepTwo).toContain('mission-safety-catalog-baseline.json')
  })

  it('the closing interpretation rule is baseline-aware, not any-match-is-incident', () => {
    // The rule that follows the Detection code block: the founding
    // wording "step 2 matches a merged file" unconditionally confirmed
    // an incident; the corrected wording names the baseline check.
    const start = runbook.indexOf('If step 1 reports a schema failure')
    const end = runbook.indexOf('## Immediate mitigation')
    if (start === -1 || end === -1 || end <= start) {
      throw new Error(
        'unsafe-mission-merge runbook interpretation-rule anchors missing; ' +
          'update unsafe-mission-merge-detection-drift.test.mjs',
      )
    }
    const rule = runbook.slice(start, end)
    expect(rule).toContain('the catalog baseline does **not** already carry')
    expect(rule).toContain('mission-safety-catalog-scan.mjs')
    expect(rule).not.toMatch(
      /If step 1 reports a schema failure, step 2 matches a merged file, or/,
    )
  })
})
