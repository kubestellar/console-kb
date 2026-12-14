/**
 * burst-tracker-close-audit-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the burst-tracker close audit's
 * script-half/workflow-half split (issue #4106, the
 * alert-canary/patrol doc-drift shape applied to the audit's own
 * wiring):
 *
 *   1. while no executed line of any `.github/workflows/*.yml`
 *      invokes the audit's `--audit` mode, the runbook's Prevention
 *      section must keep spec 9 with its step YAML (the workflows
 *      lane's mechanical apply sheet) and the "Closing the loop"
 *      paragraph must keep naming the audit as the close-event
 *      observer plus the by-hand command;
 *   2. once a wiring step lands (any workflow file invoking the
 *      mode), the not-yet-wired wording must flip in the same change;
 *   3. the mode stays defined in the script the docs cite, so the
 *      citation cannot rot (the mode string must appear in
 *      scripts/check-burst-tracker-closes.mjs).
 *
 * What a regression here would hide: the sixth and seventh collateral
 * closes of the burst tracker arrived through no closing keyword at
 * all (PR #4104's and PR #4107's association-sweep connections,
 * 2026-12-08T20:21:38Z and 22:38:39Z), the eighth and ninth were the
 * sweep's own direct closes (23:48:13Z over stale PR claim metadata,
 * and 2026-12-09T00:06:43Z silent: no comment, no marker, no merge),
 * so
 * the written Refs-not-Closes rule cannot observe the class; the
 * audit is the observer, and a spec that silently disappeared from
 * the runbook would leave the workflow half unlandable and the
 * by-hand path untaught.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (this lane's token cannot push workflow files, which is why
 * the spec home exists at all).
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
const SCRIPT = join(REPO_ROOT, 'scripts', 'check-burst-tracker-closes.mjs')
const LIB = join(REPO_ROOT, 'scripts', 'lib', 'burst-tracker-close-audit.mjs')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

const SPEC_HEADING =
  '### Spec 9: `startup-failure-patrol.yml` close-audit step (from #4106)'
const AUDIT_MODE = 'check-burst-tracker-closes.mjs --audit'

/** True when any workflow file's executed body invokes the audit mode. */
function workflowsInvokeAudit() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes(AUDIT_MODE))
}

describe('burst-tracker close-audit doc drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const script = readFileSync(SCRIPT, 'utf8')
  const wired = workflowsInvokeAudit()

  it('keeps the audit mode defined in the script the docs cite', () => {
    // The citation-rot guard: the runbook points at the mode by
    // command line; if the flag is renamed away, every doc reference
    // goes stale silently.
    expect(script).toContain("'--audit'")
    expect(script).toContain('burst-tracker-close-audit-summary')
  })

  it('the runbook carries spec 9 with its step YAML while unwired', () => {
    if (wired) return
    expect(runbook).toContain(SPEC_HEADING)
    expect(runbook).toContain('- name: Audit closed burst trackers')
    expect(runbook).toContain('check-burst-tracker-closes.mjs --audit "$REPOSITORY"')
    // The applier's polarity notes are the spec's most losable lines:
    // historical violations exit 0, only a failed query reds the job.
    expect(runbook).toContain('never read as a clean audit')
    expect(runbook).toContain('```yaml')
  })

  it('the Closing the loop paragraph names the audit as the close-event observer', () => {
    expect(runbook).toContain('**The close event is audited, not just trusted.**')
    expect(runbook).toContain('check-burst-tracker-closes.mjs --audit')
    // The by-hand path must stay taught while the workflow half is
    // unwired, so a responder auditing a close does not need to wait
    // for the wiring.
    if (!wired) {
      expect(runbook).toContain(
        'node scripts/check-burst-tracker-closes.mjs --audit kubestellar/console-kb',
      )
    }
  })

  it('records the collateral closes as the class the audit exists for', () => {
    // The mechanism the written rule cannot see: a keywordless close
    // riding the association sweep's connection. The paragraph must
    // name the mechanism so a reader does not conclude the
    // Refs-not-Closes rule already covers the class. The count moved
    // to seven when PR #4107's own merge closed the tracker the
    // sweep had connected it to (the audit-landing PR, 22:38:39Z),
    // to eight at the sweep's own direct close (23:48:13Z), to
    // nine at the silent direct sweep close (2026-12-09T00:06:43Z,
    // no comment and no marker on the timeline, PR #4108 still
    // open, the reopen equally silent at 01:51:12Z - the close kind
    // whose only observer is the window row), and to ten at the
    // third silent direct sweep close (2026-12-09T17:03:22Z, over
    // the owner's hold label, after the owner's stated condition
    // was met at 16:44:06Z but before the clean-window all-clear
    // can first arrive; recorded without a reopen);
    // the pin follows the recorded count, whatever it is next.
    expect(runbook).toContain('keywordless connection (PR #4104 over its own `Refs` citation, and')
    expect(runbook).toContain('PR #4107\'s, which closed the tracker while legitimately closing')
    expect(runbook).toContain('ten collateral closes while the\nburst was verifiably live')
    expect(runbook).toContain('a third silent direct sweep close\n(2026-12-09T17:03:22Z, no comment and no marker, over the owner\'s\n`hold` label')
  })

  it('the docs match the wiring state: by-hand wording only while no workflow invokes the mode', () => {
    if (!wired) {
      // Not yet wired: the spec's "run the audit by hand" lead-in
      // stays, and the spec section must not claim a landed step.
      const specSlice = runbook.slice(runbook.indexOf(SPEC_HEADING))
      expect(specSlice.slice(0, 600)).toContain('Not yet landed')
      expect(specSlice).toContain('runnable by hand at any time')
    } else {
      // Wired: the not-yet-wired wording must have been dropped in
      // the same change that added the wiring step.
      const specSlice = runbook.slice(runbook.indexOf(SPEC_HEADING))
      expect(specSlice.slice(0, 600)).not.toContain('Not yet landed')
    }
  })

  it('carries the committed settled-violation baseline and the breach legs (issue #4229)', () => {
    // The #1365-port pins, code direction: the constant lives in the
    // lib the record builder lives in, the CLI resolves it (with the
    // env override named), and the record carries both legs. What a
    // regression here would hide: the six standing #4095 violations
    // are immutable war debt, and without the baseline/breach split
    // a NEW collateral close - the one event the audit exists to
    // catch - reads the same level, status and exit code as the
    // steady state.
    const lib = readFileSync(LIB, 'utf8')
    expect(lib).toContain('AUDIT_BASELINE_VIOLATIONS_DEFAULT = 6')
    expect(lib).toContain('export function resolveAuditBaseline')
    expect(lib).toContain("'baseline', 'Settled-violation baseline'")
    expect(lib).toContain("'breach', 'New violations (breach)'")
    expect(script).toContain('resolveAuditBaseline')
    // The breach carries the error level; the settled census keeps
    // warn (nothing reading the record today changes meaning).
    expect(lib).toContain("breach > 0\n          ? 'error'")
    expect(script).toContain('AUDIT_BASELINE_VIOLATIONS')
  })

  it('documents the three readings of the breach leg in the runbook and the SLO record (issue #4229)', () => {
    // The #1365-port pins, docs direction: the how-to-read paragraph
    // in the audited-close section and the SLO record's breach-leg
    // sentence must both exist while the legs do - a responder
    // reading the patrol's records needs the reading rule in the
    // same runbook the close contract lives in.
    expect(runbook).toContain('settled debt versus a fresh')
    expect(runbook).toContain('`AUDIT_BASELINE_VIOLATIONS`, default `6`')
    expect(runbook).toContain('"baseline":6,"breach":0')
    expect(runbook).toContain('any `breach > 0`) is a NEW')
    expect(runbook).toContain('lower\n  `AUDIT_BASELINE_VIOLATIONS` in the same change')
    expect(runbook).toContain('a malformed value is refused')
    const slo = readFileSync(SLO, 'utf8')
    expect(slo).toContain('breach leg (issue #4229')
    expect(slo).toContain('"violations":6,"baseline":6,"breach":0')
    expect(slo).toContain('"breach":1` at the error level')
  })
})
