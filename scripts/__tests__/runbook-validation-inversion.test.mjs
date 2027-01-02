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
 *  3. restore-etcd-snapshot.json step-03 validated
 *     `ls -ld /var/lib/etcd.pre-restore-*` — a glob over the runbook's
 *     own timestamped backup naming scheme, while the step's command
 *     writes a fresh `$ETCD_DATA_BACKUP` per run and nothing in the
 *     runbook ever cleans the old ones. From the second restore on a
 *     host onward the glob always matches a PREVIOUS run's directory,
 *     so the gate passes even when this run's `mv` never happened and
 *     the next step's `rm -rf` destroys the never-preserved original
 *     (issue #4558).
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
 * catalog. The shipped sites are fixed in the same change (no
 * grandfathering: every vacuous gate was a defect, not precedent).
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
 * A stale-artifact glob as the whole validation: the field's only
 * check is a shell glob (`...*`) over a path that appears NOWHERE in
 * the same step's `commands` text (issue #4558). The recorded defect
 * shape: restore-etcd-snapshot.json step-03's command wrote a fresh
 * `$ETCD_DATA_BACKUP` (a timestamped directory) while its validation
 * globbed `/var/lib/etcd.pre-restore-*`, which any previous restore's
 * leftover backup satisfies - permanently green on every host that
 * has restored once, including when this run's move never ran.
 *
 * The rule is deliberately narrow in both directions: the glob must be
 * the WHOLE check (a validation that globs inside a larger command,
 * or that chains several commands, is out of scope), and a glob whose
 * literal prefix also appears in the step's own commands is treated as
 * testing this step's output (the step and its gate agree on the
 * artifact), so a gate like `ls /var/lib/etcd-restored/member` never
 * trips it. Only a gate that references a wildcard path the step's
 * commands never name - the any-previous-run shape - fails.
 *
 * `stripRedirections` first removes `> file`, `2>&1` and friends, so a
 * gate ending in `> /dev/null 2>&1` (the recorded defect's own shape)
 * still reduces to its single command before the whole-field test.
 */
const stripRedirections = (text) =>
  text.replace(/\s*\d*(?:>>?)\s*\S+/g, '').replace(/\s*\d*>&\d+/g, '').trim()
/** Whole check is one glob-bearing command: no newline, `;`, `&&` or `|` after redirects are stripped. */
const STALE_GLOB_VALIDATION_RE = /^[^\n;|&]*\*[^\n;|&]*$/
const LS_GLOB_RE = /\b(?:ls|test|\[)\b[^\n]*\*/

/**
 * A literal no-op command as the whole validation: `true`, `:`, `pass` or
 * `exit 0`. Each exits 0 unconditionally, so the field cannot discriminate
 * success from failure (issue #4553; the same vacuous class as the
 * inverted greps above, in a different shape).
 */
const NOOP_VALIDATION_RE = /^(true|:|pass|exit 0)\s*$/

/**
 * A piped awk whose program cannot fail on EMPTY stdin (issue #4570, the
 * empty-input vacuity). `awk` with no input lines never executes a
 * main-block rule, so a gate like `... | awk '$3 != "Running" { exit 1 }'`
 * exits 0 when the listing is empty - reading a namespace with zero pods
 * (all replicas scaled away, drained, or the workload deleted) as Ready,
 * and a cluster query that returns nothing as healthy. The guard shape
 * the fixed sites carry is an END block testing NR == 0 (END runs even
 * with no input), or a BEGIN block that pulls its own input (getline).
 * The rule scope: the awk must read from a PIPE (`| awk`), so an awk
 * invoked with file arguments (its own `awk 'pgm' file` never sees empty
 * stdin) is out of scope.
 */
const PIPE_AWK_RE = /\|\s*awk\s+'([^']*)'/
const AWK_EMPTY_GUARD_RE = /END\s*\{[^}]*NR\s*==\s*0|BEGIN\s*\{[^}]*getline/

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

  it('no validation field is a stale-artifact glob this step never writes (#4558)', () => {
    const offenders = []
    for (const file of runbookFiles()) {
      const parsed = JSON.parse(readFileSync(join(RUNBOOKS_DIR, file), 'utf8'))
      const stepCommands = new Map()
      // Collect each container's own command text once, so a gate can be
      // compared against the commands of ITS step (the artifact the step
      // writes), not the whole runbook.
      const collectCommands = (value, containerId = null) => {
        if (Array.isArray(value)) {
          for (const item of value) collectCommands(item, containerId)
        } else if (value && typeof value === 'object') {
          const id = value.id ?? containerId
          for (const [key, item] of Object.entries(value)) {
            if (key === 'commands' && typeof item !== 'string') {
              stepCommands.set(id ?? '(unknown step)', (item ?? []).join('\n'))
            } else if (key !== 'validation') {
              collectCommands(item, id)
            }
          }
        }
      }
      collectCommands(parsed)
      for (const { stepId, text, isValidation } of deepStepStrings(parsed)) {
        if (!isValidation) continue
        const gate = stripRedirections(text)
        if (!STALE_GLOB_VALIDATION_RE.test(gate) || !LS_GLOB_RE.test(gate)) continue
        const commands = stepCommands.get(stepId ?? '(unknown step)') ?? ''
        // The gate's literal prefix up to the first `*`: if the step's own
        // commands reference that same prefix, the gate agrees with the
        // step on which artifact it is testing and is not the stale shape.
        const prefix = gate.slice(0, gate.indexOf('*'))
        if (prefix && commands.includes(prefix)) continue
        offenders.push(`${file} ${stepId ?? '(unknown step)'}: ${gate}`)
      }
    }
    expect(
      offenders,
      `runbook validation fields whose whole check is a glob over a path this step's own commands never write: a wildcard over the runbook's timestamped artifact naming matches any PREVIOUS run's leftover, so the gate is permanently green on every host that has run the step once, including when this run's command never ran (issue #4558; test the step's own postcondition - the variable the command prints - instead of a glob): ${offenders.join('; ')}`,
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

  it('the stale-glob detector sees the recorded defect shape and not real gates (#4558)', () => {
    // The shipped defect: a whole-field ls glob whose prefix the step's
    // commands never write (they write $ETCD_DATA_BACKUP). Redirections
    // are stripped first, so `> /dev/null 2>&1` does not hide the shape.
    const defect = stripRedirections('ls -ld /var/lib/etcd.pre-restore-* > /dev/null 2>&1')
    expect(defect).toBe('ls -ld /var/lib/etcd.pre-restore-*')
    expect(STALE_GLOB_VALIDATION_RE.test(defect)).toBe(true)
    expect(LS_GLOB_RE.test(defect)).toBe(true)
    // A gate that globs but whose literal prefix its own commands carry:
    // not the stale shape (the prefix agreement short-circuit above owns
    // that call, but the regexes alone must not pre-fail it).
    expect(STALE_GLOB_VALIDATION_RE.test('ls /var/lib/etcd-restored/member')).toBe(false)
    // A multi-command gate (&& chains) is out of scope for this rule.
    expect(STALE_GLOB_VALIDATION_RE.test('test ! -e "$ETCD_DATA_DIR" && test -d "$ETCD_DATA_BACKUP"')).toBe(false)
    // A glob inside a larger pipeline is out of scope.
    expect(STALE_GLOB_VALIDATION_RE.test('kubectl get pods -A | grep etcd')).toBe(false)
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

  it('no piped-awk validation can exit 0 on empty stdin (#4570)', () => {
    const offenders = []
    for (const file of runbookFiles()) {
      const parsed = JSON.parse(readFileSync(join(RUNBOOKS_DIR, file), 'utf8'))
      for (const { stepId, text } of deepStepStrings(parsed)) {
        const match = PIPE_AWK_RE.exec(text)
        if (!match) continue
        const program = match[1]
        if (!AWK_EMPTY_GUARD_RE.test(program)) {
          offenders.push(`${file} ${stepId ?? '(unknown step)'}: awk '${program}'`)
        }
      }
    }
    expect(
      offenders,
      `runbook validation fields piping into an awk whose program cannot fail on empty input: awk never executes a main-block rule with zero input lines, so the gate exits 0 when the listing is empty - a drained namespace or a dead query reads as Ready/healthy (issue #4570; add an END { if (NR == 0) exit 1 } arm, or read input in BEGIN with getline): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it('the empty-input detector sees the recorded defect shapes and not guarded gates (#4570)', () => {
    // The shipped defect: the bare pod predicate, vacuous on an empty listing.
    expect(PIPE_AWK_RE.test(`kubectl get pods --no-headers | awk '$3 != "Running" && $3 != "Completed" { exit 1 }'`)).toBe(true)
    expect(
      AWK_EMPTY_GUARD_RE.test('$3 != "Running" && $3 != "Completed" { exit 1 }'),
    ).toBe(false)
    // The fixed shape: an END block testing NR == 0 runs even with no input.
    expect(
      AWK_EMPTY_GUARD_RE.test('END { if (NR == 0) exit 1 } $3 != "Running" { exit 1 }'),
    ).toBe(true)
    expect(
      AWK_EMPTY_GUARD_RE.test(
        '$3 != "Running" { print "NOT READY"; found=1 } END { if (NR == 0) { print "NO PODS"; exit 1 } if (found) exit 1 }',
      ),
    ).toBe(true)
    // A BEGIN-block getline (reads its own input) is a valid guard.
    expect(AWK_EMPTY_GUARD_RE.test('BEGIN { while ((getline line) > 0) print line }')).toBe(true)
    // An awk with FILE arguments does not read the pipe's empty stdin: out of scope.
    expect(PIPE_AWK_RE.test(String.raw`awk '$1 == "x"' /tmp/file.txt`)).toBe(false)
    // An NR == 0 mention inside a MAIN block is not a guard (main never runs on empty).
    expect(AWK_EMPTY_GUARD_RE.test('NR == 0 { exit 1 } $3 != "Running" { exit 1 }')).toBe(false)
  })

  it('the README quality bar names the inversion class beside its validation item', () => {
    const readme = readFileSync(join(RUNBOOKS_DIR, 'README.md'), 'utf8')
    expect(readme).toContain('Every step has `validation`')
    // The bar's item must stay scoped to the deterministic-exit contract
    // and name the ratchet that enforces the inversion class, so the
    // prose cannot drift back to an unenforced absolute.
    expect(readme).toContain('runbook-validation-inversion.test.mjs')
    expect(readme).toContain('inverted `grep -v`')
    // The stale-glob shape is named too (#4558): a wildcard over the
    // runbook's timestamped artifacts matched any previous run's
    // leftover, so the gate could never fail on a restored-before host.
    expect(readme).toContain('#4558')
    // The bare no-op shape is named too (#4553): `true` as a whole
    // validation passed every gate while gating nothing.
    expect(readme).toContain('bare no-op')
    // The empty-input shape is named too (#4570): a piped awk whose
    // program cannot fail on empty stdin read a drained namespace as Ready.
    expect(readme).toContain('#4570')
    expect(readme).toContain('empty input')
  })
})
