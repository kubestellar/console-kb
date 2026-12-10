import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * mission-freshness-audit-spec-home-drift.test.mjs
 *
 * Drift guards for the tier-growth filing step's in-repo spec home
 * (runbook "Prevention" spec 6).
 *
 * The filing step is the workflow half of the catalog-freshness
 * finding-delivery chain: the tested renderer landed as
 * `scripts/mission-freshness-audit.mjs`'s `tier-body` mode (PR #4064,
 * issue #4063), but the step that would call it lives in
 * `.github/workflows/mission-freshness-audit.yml` and needs a
 * workflows-capable lane. Until that lane lands it, the exact step YAML
 * must stay readable in a durable in-repo home: the runbook's
 * "Prevention (specs tracked, not implemented by this runbook)"
 * section, spec 6 — the same recovery #4067 performed for specs 1 and 5
 * after the #4065 closing-keyword drift (the tracker issue was closed
 * one second after the script-half PR merged, orphaning the spec inside
 * a closed issue, and a closed issue is not a durable home for a spec).
 *
 * Both directions are pinned, the alert-canary doc-drift shape:
 *
 *   1. while no executed line of any `.github/workflows/*.yml` invokes
 *      the tier-body mode, the runbook must carry spec 6 with its YAML
 *      block, `docs/slo.md` must say the spec's home is the runbook
 *      section (not the closed issue), and the runbook's Scope-table
 *      row for the freshness audit must name the filing half as the
 *      open work;
 *   2. once a wiring step lands (any workflow file invoking the
 *      `tier-body` mode), these assertions flip in the same change:
 *      the spec home's job is done, so the suite stops requiring the
 *      spec-6 wording and instead requires the landed note (the
 *      "Landed" banner shape specs 1 and 5 carry).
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
const WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'mission-freshness-audit.yml',
)

/** The spec-6 heading text, the identity of the spec home. */
const SPEC6_HEADING =
  '### Spec 6: `mission-freshness-audit.yml` tier-growth issue-filing step (from #3975 step 3, via #4063)'

/** True when any workflow file's executed body invokes the tier-body mode. */
function workflowsInvokeTierBody() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .some((name) => readFileSync(join(WORKFLOWS_DIR, name), 'utf8').includes('tier-body'))
}

describe('mission-freshness-audit tier-growth filing-step spec home (runbook spec 6) drift guards', () => {
  const runbook = [
    'scope-and-incident-classes.md',
    'push-triggered-incident-class.md',
    'detection-and-response.md',
    'prevention-specs.md',
  ]
    .map((part) => readFileSync(join(RUNBOOK_DIR, part), 'utf8'))
    .join('\n')
  const slo = readFileSync(SLO, 'utf8')
  const wired = workflowsInvokeTierBody()

  it('the runbook carries spec 6 with its YAML block while the filing step is unwired', () => {
    if (wired) return
    // The heading names the workflow, the step's purpose and both origin
    // issues, so the spec is discoverable from the runbook's Prevention
    // index by any of the three search terms an applier would use.
    expect(runbook).toContain(SPEC6_HEADING)
    // The spec must carry the exact step YAML (the ```yaml fence), not
    // only prose: the applier standard is "mechanical, no archaeology"
    // (the Prevention section's own preamble).
    const spec6 = runbook.slice(runbook.indexOf(SPEC6_HEADING))
    expect(spec6).toContain('```yaml')
    expect(spec6).toContain('File or comment the tier-growth issue')
    expect(spec6).toContain('mission-freshness-audit.mjs tier-body')
    // The permissions note: the step needs issues: write, which the
    // workflow's job does not grant today; an applier following only
    // the YAML step would hit a 403 without it.
    expect(spec6).toContain('issues: write')
    // The id: audit note: steps.audit.outcome is unreadable until the
    // Run freshness audit step carries an id, which it has none of today.
    expect(spec6).toContain('id: audit')
  })

  it('docs/slo.md names the runbook spec section as the spec home, not only the closed issue', () => {
    if (wired) return
    // The not-yet-wired paragraph must point an applier at the durable
    // in-repo home (the runbook's Prevention section, spec 6); a bare
    // "needs a workflows-capable lane" with no pointer leaves the spec
    // readable only inside closed #4063 (the #4065 drift class).
    expect(slo).toContain('"Prevention (specs tracked, not implemented by this runbook)"')
    expect(slo).toContain('spec 6')
    expect(slo).toContain('closed issue is not a durable home')
  })

  it('the runbook Scope-table row for the freshness audit names the unfiled finding-delivery half', () => {
    if (wired) return
    // The Scope row is the fleet inventory; it must not read as if the
    // audit's findings reach an inbox. One-line fragments only (the
    // wrapped-grep lesson the runbook drift tests record).
    const row = runbook
      .split('\n')
      .find((l) => l.includes('mission-freshness-audit.yml'))
    expect(row).toBeDefined()
    expect(row).toContain('files no issue on its own')
    expect(row).toContain('spec 6')
  })

  it('flips to the landed banner when a workflow invokes the tier-body mode', () => {
    if (!wired) {
      // The flip-guard companion: while unwired, the landed banner must
      // NOT be present (a spec marked landed while no workflow invokes
      // the mode is the exact drift this suite exists to catch).
      expect(runbook).not.toContain('Spec 6: `mission-freshness-audit.yml` tier-growth issue-filing step (from #3975 step 3, via #4063)\n\n**Landed')
      return
    }
    // Wired: spec 6 must have been marked landed in the same change
    // (the banner shape specs 1 and 5 carry), and the workflow file
    // that invokes the mode must exist.
    const spec6 = runbook.slice(runbook.indexOf(SPEC6_HEADING))
    expect(spec6).toContain('**Landed')
    expect(readFileSync(WORKFLOW, 'utf8')).toContain('tier-body')
  })
})
