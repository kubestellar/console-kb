/**
 * Ratchet for inverted `grep -v` tests in runbook `validation` fields
 * (console-kb#4548), extended to the bare no-op shape (console-kb#4553).
 *
 * runbooks/README.md's quality bar item 2 says "Every step has
 * `validation` — a deterministic command that exits 0 on success", but
 * nothing enforced the SEMANTICS of that exit code. The issue found
 * two shipped sites where the validation is vacuous or inverted:
 *
 *  1. install-kubestellar-controller.json uninstall-02 validated
 *     `kubectl get crds | grep -qv kubestellar && echo '...'` — a grep
 *     -qv succeeds when ANY single line does not contain the pattern,
 *     which is true on any cluster with any other CRD installed AND
 *     even on a cluster whose only CRDs are kubestellar's (the header
 *     line `NAME` does not contain `kubestellar`), so the step
 *     reported "No KubeStellar CRDs present" while the CRDs it was
 *     validating the removal of were still present.
 *  2. node-drain.json step-05 validated
 *     `... -o jsonpath='{.spec.unschedulable}' | grep -qv true` —
 *     `kubectl uncordon` REMOVES spec.unschedulable (the jsonpath
 *     prints the empty string) rather than setting it to false, so
 *     the success path itself fails the validation.
 *
 * #4553 found a third shape: disaster-recovery.json steps 04-07 (the
 * destructive restore core — stop etcd, rename the data dir, restore
 * the snapshot, swap the restored dir into place) carried
 * `"validation": "true"`, the shell builtin that exits 0
 * unconditionally. Those gates passed in every mid-flight failure
 * state, including a step that never ran. The same no-op applies to
 * `:`, `pass` and `exit 0`.
 *
 * The class is `grep -v` (or `grep -qv`/`grep --invert-match`) used as
 * a success gate on a validation field: an inversion test answers
 * "does any line NOT match", which is almost never the deterministic
 * success predicate a validation needs. This suite fails any
 * `validation` field carrying it, so the class cannot re-enter the
 * catalog. The two shipped sites are fixed in the same change (no
 * grandfathering: both were defects, not precedent).
 *
 * Pure filesystem reads; no network, no build. Runs inside the
 * existing Scripts Tests job (vitest picks up scripts/__tests__),
 * so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const RUNBOOKS_DIR = join(__dirname, '..', '..', 'runbooks')

/** An inverted grep in command position: grep -v, -qv or --invert-match. */
const INVERTED_GREP_RE = /(^|\n|&&|;|\|)\s*grep\s+(-[a-zA-Z]*v[a-zA-Z]*\s|--invert-match\s)/

/**
 * A literal no-op command as the whole validation: `true`, `:`, `pass` or
 * `exit 0`. Each exits 0 unconditionally, so the field cannot discriminate
 * success from failure (issue #4553; the same vacuous class as the
 * inverted greps above, in a different shape).
 */
const NOOP_VALIDATION_RE = /^(true|:|pass|exit 0)\s*$/

/** Recursively collects [container-id, string] pairs for every string value. */
function deepStepStrings(value, out = [], containerId = null) {
  if (typeof value === 'string') {
    out.push({ stepId: containerId, text: value })
  } else if (Array.isArray(value)) {
    for (const item of value) deepStepStrings(item, out, containerId)
  } else if (value && typeof value === 'object') {
    const id = value.id ?? containerId
    for (const [key, item] of Object.entries(value)) {
      // Only validation fields are in scope: a failureHandling note that
      // suggests grep -v to a human is prose, not a gate.
      if (key === 'validation' && typeof item === 'string') {
        out.push({ stepId: id, text: item, isValidation: true })
      } else {
        deepStepStrings(item, out, id)
      }
    }
  }
  return out
}

function runbookFiles() {
  return readdirSync(RUNBOOKS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
}

describe('runbooks/ validation inversion ratchet (#4548)', { timeout: 30_000 }, () => {
  it('no validation field uses an inverted grep as its success gate', () => {
    const offenders = []
    for (const file of runbookFiles()) {
      const parsed = JSON.parse(readFileSync(join(RUNBOOKS_DIR, file), 'utf8'))
      for (const { stepId, text } of deepStepStrings(parsed)) {
        if (INVERTED_GREP_RE.test(text)) {
          offenders.push(`${file} ${stepId ?? '(unknown step)'}: ${text.trim()}`)
        }
      }
    }
    expect(
      offenders,
      `runbook validation fields using an inverted grep (grep -v/-qv/--invert-match) as a success gate: an inversion test exits 0 when ANY line does not match, so it is vacuous on multi-line output and on the header line, and it fails on the empty string a removal actually leaves (issue #4548; state the expected value positively, or test the empty output with test -z): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it('no validation field is a literal no-op command (#4553)', () => {
    const offenders = []
    for (const file of runbookFiles()) {
      const parsed = JSON.parse(readFileSync(join(RUNBOOKS_DIR, file), 'utf8'))
      for (const { stepId, text } of deepStepStrings(parsed)) {
        if (NOOP_VALIDATION_RE.test(text.trim())) {
          offenders.push(`${file} ${stepId ?? '(unknown step)'}: ${text.trim()}`)
        }
      }
    }
    expect(
      offenders,
      `runbook validation fields that are a bare no-op (true/:/pass/exit 0): the command exits 0 unconditionally, so the gate passes in every mid-flight failure state including a step that never ran (issue #4553; state the step's own postcondition instead): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it('the detection regex sees the two recorded defect shapes (red-first sanity)', () => {
    // Vacuous: succeeds whenever any line (including the NAME header)
    // does not contain the pattern.
    expect(
      INVERTED_GREP_RE.test("kubectl get crds 2>/dev/null | grep -qv kubestellar && echo 'none'"),
    ).toBe(true)
    // Inverted-on-empty: uncordon removes the field, the jsonpath prints
    // nothing, and grep -qv on the empty string exits 1 on the SUCCESS path.
    expect(
      INVERTED_GREP_RE.test(
        "kubectl get node \"$NODE_NAME\" -o jsonpath='{.spec.unschedulable}' | grep -qv true",
      ),
    ).toBe(true)
    // The long-form flag.
    expect(INVERTED_GREP_RE.test('kubectl get pods | grep --invert-match Running')).toBe(true)
    // A positive grep -q (the correct shape for a presence check) does not match.
    expect(INVERTED_GREP_RE.test('kubectl get crds | grep -q kubestellar')).toBe(false)
    // A grep -q with other flags does not match.
    expect(INVERTED_GREP_RE.test('kubectl get crds | grep -qi kubestellar')).toBe(false)
    // Prose in a non-gate position (the || arm of an identify command) is
    // out of scope for this ratchet: only validation fields are collected.
    expect(
      deepStepStrings({
        id: 'x',
        commands: ["kubectl get crds | grep kubestellar || echo 'No KubeStellar CRDs found'"],
        validation: "kubectl get crds | grep -q kubestellar && exit 1 || exit 0",
      }).filter((s) => INVERTED_GREP_RE.test(s.text)),
    ).toEqual([])
  })

  it('the no-op regex sees the recorded defect shape and not real gates (#4553)', () => {
    // The four shapes that shipped in disaster-recovery.json.
    expect(NOOP_VALIDATION_RE.test('true')).toBe(true)
    expect(NOOP_VALIDATION_RE.test('true\n')).toBe(true)
    expect(NOOP_VALIDATION_RE.test(':')).toBe(true)
    expect(NOOP_VALIDATION_RE.test('pass')).toBe(true)
    expect(NOOP_VALIDATION_RE.test('exit 0')).toBe(true)
    // A real gate that mentions true inside a discriminating command does
    // not match: the regex is anchored to the whole trimmed field.
    expect(
      NOOP_VALIDATION_RE.test(
        'test -z "$(kubectl get node "$NODE_NAME" -o jsonpath=\'{.spec.unschedulable}\')"',
      ),
    ).toBe(false)
    expect(
      NOOP_VALIDATION_RE.test(
        'kubectl get pods -n kube-system -l component=etcd --no-headers | grep -q Running',
      ),
    ).toBe(false)
    // A gate whose last arm is `&& exit 0` after a real check is not a
    // bare no-op: the check still discriminates.
    expect(NOOP_VALIDATION_RE.test('kubectl get crds | grep -q kubestellar && exit 1 || exit 0')).toBe(false)
  })

  it('the README quality bar names the inversion class beside its validation item', () => {
    const readme = readFileSync(join(RUNBOOKS_DIR, 'README.md'), 'utf8')
    expect(readme).toContain('Every step has `validation`')
    // The bar's item must stay scoped to the deterministic-exit contract
    // and name the ratchet that enforces the inversion class, so the
    // prose cannot drift back to an unenforced absolute.
    expect(readme).toContain('runbook-validation-inversion.test.mjs')
    expect(readme).toContain('inverted `grep -v`')
    // The bare no-op shape is named too (#4553): `true` as a whole
    // validation passed every gate while gating nothing.
    expect(readme).toContain('bare no-op')
  })
})
