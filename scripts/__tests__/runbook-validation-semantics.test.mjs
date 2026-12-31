/**
 * Validation-semantics invariants for runbooks/*.json
 * (console-kb#4548).
 *
 * runbooks/README.md's quality bar item 2 says every step has a
 * `validation` — "a deterministic command that exits 0 on success".
 * runbook-step-body-invariants.test.mjs enforces only that the field is
 * a non-empty string; nothing checks the command actually fails when
 * the checked-for state is still present. The live instance: install-
 * kubestellar-controller.json's uninstall-02 validated CRD removal with
 * `kubectl get crds | grep -qv kubestellar && echo '...'` — grep -qv
 * succeeds when ANY line lacks the word (the NAME header alone
 * qualifies), so the step reported success with kubestellar CRDs still
 * on the cluster. The sibling shape: node-drain.json's final step
 * validated `grep -qv true` on a jsonpath that `kubectl uncordon`
 * leaves empty (spec.unschedulable is removed, not set to false), and
 * grep on empty input exits 1, so the success path reported failure.
 *
 * Both defects share one signature: a success gate built from
 * `grep -qv <word>` on multi-line command output. As a direct success
 * test it is either vacuous (any unrelated line makes it pass) or
 * inverted (empty output makes it fail); the correct shapes are
 * `! ... | grep -q <word>` (negated presence) or a comparison against
 * the expected value. This suite fails any runbook step or uninstall
 * entry that introduces a `grep -qv` validation, and pins the two
 * repaired sites so the fix cannot silently regress.
 *
 * Pure filesystem reads; no network, no build. Runs inside the existing
 * Scripts Tests job, so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(__filename), '../..')
const RUNBOOKS_DIR = path.join(REPO_ROOT, 'runbooks')

/**
 * A validation string whose success test is a `grep -qv <word>` presence
 * check on command output. The legitimate exception is the non-emptiness
 * probe `grep -qv '^$'` (any non-empty line means the output is not
 * empty, and kubectl --no-headers prints nothing for an empty list, so
 * it fails exactly when it should); a bare word like `kubestellar` or
 * `true` instead asks "does any line NOT match" — true on the NAME
 * header alone — which is the vacuous shape.
 */
const VACUOUS_GREP_RE = new RegExp(String.raw`(^|[\s|;!])grep\s+-qv\s+(?!'\^\$')\S`)

function listRunbookFiles () {
  if (!fs.existsSync(RUNBOOKS_DIR)) return []
  return fs.readdirSync(RUNBOOKS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
}

function readJson (abs) {
  return JSON.parse(fs.readFileSync(abs, 'utf-8'))
}

/**
 * Every entry the runner executes as a step: mission.steps plus the
 * uninstall/upgrade side sections, each carrying validation fields the
 * same way (#4548's defect lived in mission.uninstall, which the
 * existing step-body invariants never visited).
 */
function validatedEntries (doc) {
  const entries = []
  const push = (arr, section) => {
    if (Array.isArray(arr)) {
      arr.forEach((s) => {
        if (s && typeof s.validation === 'string') {
          entries.push({ section, id: s.id ?? '(no id)', validation: s.validation })
        }
      })
    }
  }
  push(doc.mission?.steps, 'steps')
  push(doc.mission?.uninstall, 'uninstall')
  push(doc.mission?.upgrade, 'upgrade')
  return entries
}

describe('runbooks/ validation semantics (#4548)', { timeout: 30_000 }, () => {
  const files = listRunbookFiles()

  it('no step or uninstall/upgrade entry validates with grep -qv (vacuous success gate)', () => {
    const offenders = []
    for (const f of files) {
      const doc = readJson(path.join(RUNBOOKS_DIR, f))
      for (const entry of validatedEntries(doc)) {
        if (VACUOUS_GREP_RE.test(entry.validation)) {
          offenders.push(
            `${f}[${entry.section} ${entry.id}]: validation uses grep -qv as a success gate`
          )
        }
      }
    }
    expect(
      offenders,
      `runbook validations built from grep -qv (the negated-presence shape that passes on any unrelated output line — use '! ... | grep -q <word>' or a value comparison instead): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it("install-kubestellar-controller's uninstall CRD step deletes what it identifies and fails while CRDs remain", () => {
    const doc = readJson(path.join(RUNBOOKS_DIR, 'install-kubestellar-controller.json'))
    const step = doc.mission?.uninstall?.find((s) => s.id === 'uninstall-02')
    expect(step, 'uninstall-02 exists').toBeTruthy()
    // The delete command selects by the same name-based criterion the
    // step's identify command uses, not a cluster-wide Helm label that
    // would delete every other chart's CRDs (#4548 defect 1).
    expect(step.commands.some((c) => c.includes('kubectl get crds -o name | grep kubestellar'))).toBe(true)
    expect(step.commands.some((c) => c.includes('-l app.kubernetes.io/managed-by=Helm'))).toBe(false)
    // The validation must FAIL while kubestellar CRDs are present: a
    // negated presence check, not a grep -qv (#4548 defect 2).
    expect(step.validation).toBe('! kubectl get crds 2>/dev/null | grep -q kubestellar')
  })

  it("node-drain's uncordon step accepts the field-absent success state", () => {
    const doc = readJson(path.join(RUNBOOKS_DIR, 'node-drain.json'))
    const step = doc.mission?.steps?.find((s) => s.id === 'step-05-uncordon-after-maintenance')
    expect(step, 'step-05-uncordon-after-maintenance exists').toBeTruthy()
    // kubectl uncordon removes spec.unschedulable rather than setting it
    // to false, so a validation that only accepts the string 'false'
    // fails on the success path. The repaired check accepts absent or
    // non-true (#4548 sibling defect).
    expect(step.validation).toContain('test -z')
    expect(step.validation).toContain('grep -q true')
  })
})
