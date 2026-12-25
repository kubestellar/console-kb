/**
 * mission-freshness-audit-unknown-split-doc-drift.test.mjs
 *
 * Documentation-drift invariants for the unknown tier's two-population
 * split (issue #4458): the tracker body the weekly audit files must
 * not tell a responder that every `unknown` row is an audit-side
 * limitation, because since the #4388 widened scope the majority of
 * that tier is unpinned missions - a catalog verdict no auth mode or
 * retry reclassifies.
 *
 * The finding: renderTierBody()'s remediation line read "`unknown`
 * rows are audit-side limitations, not catalog verdicts" - true of the
 * pre-widening catalog (the 2026-12-21 tracker's 36/36 unknown rows
 * were rate-limit and unreachable-index lookups, and its triage
 * comment correctly deprioritized them), false of the widened catalog
 * (2026-12-25 live read: 89 unknown rows, 38 of them `no helm pin and
 * no repo/projectVersion`, 36 of those in fixes/platform-install, 82%
 * of that directory's rows). The first widened-scope tracker would
 * have inherited the same deprioritization for 38 missions whose
 * install command floats with whatever the chart serves.
 *
 * Pins, both directions:
 *
 * - the script must split the unknown tier's detail section into the
 *   `Unpinned missions` and `Audit-side unknowns` sub-headings (with
 *   counts), keyed on the exported UNPINNED_REASON constant - never a
 *   pasted copy of the string - so the audit's writer and the body's
 *   reader cannot drift apart;
 * - the remediation line must name BOTH populations with their
 *   opposite responses, and must no longer carry the blanket
 *   audit-side claim for the whole tier;
 * - every unknown row must carry a reason: the two `not
 *   version-shaped` branches (helm pin, app projectVersion) must
 *   exist, so a symbolic pin never arrives reason-blank;
 * - docs/slo.md's catalog-freshness paragraph must record the split
 *   (the sub-headings, the two populations' opposite responses, and
 *   the finding's numbers), so the doc-truth half ships with the code
 *   half in the same change;
 * - the audit's writer for the unpinned class must emit the constant
 *   verbatim (the coupling arm: a reworded constant without the
 *   renderer following reddens this suite).
 *
 * Pure filesystem reads plus one in-process renderTierBody() call: no
 * network, no GitHub API calls.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderTierBody, UNPINNED_REASON } from '../mission-freshness-audit.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const SCRIPT = join(REPO_ROOT, 'scripts', 'mission-freshness-audit.mjs')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

describe('mission-freshness-audit unknown tier split (issue #4458)', () => {
  const script = readFileSync(SCRIPT, 'utf8')
  const slo = readFileSync(SLO, 'utf8')

  it('exports the unpinned reason constant the writer and the renderer share', () => {
    expect(UNPINNED_REASON).toBe('no helm pin and no repo/projectVersion')
    // The audit's writer emits the constant, never a pasted string.
    expect(script).toContain('reason: UNPINNED_REASON')
    expect(script).not.toContain("reason: 'no helm pin and no repo/projectVersion'")
  })

  it("splits the unknown tier's detail section into the two populations in a rendered body", () => {
    const report = {
      generatedAt: '2026-12-25T07:30:00.000Z',
      ghAuth: 'token',
      fixesDirs: ['fixes/cncf-install', 'fixes/platform-install'],
      counts: { broken: 0, unknown: 3, current: 1 },
      results: [
        { dir: 'fixes/platform-install', file: 'install-a.json', tier: 'unknown', reason: UNPINNED_REASON },
        { dir: 'fixes/platform-install', file: 'install-b.json', tier: 'unknown', reason: UNPINNED_REASON },
        { dir: 'fixes/cncf-install', file: 'install-c.json', tier: 'unknown', reason: 'chart index unreachable: https://charts.example.com' },
        { dir: 'fixes/cncf-install', file: 'install-d.json', tier: 'current' },
      ],
    }
    const body = renderTierBody({ report, repository: 'kubestellar/console-kb' })
    expect(body).toContain('#### Unpinned missions (2)')
    expect(body).toContain('#### Audit-side unknowns (1)')
    // The unpinned rows render under their sub-heading, not mixed into
    // one table.
    const unpinnedIdx = body.indexOf('#### Unpinned missions (2)')
    const auditIdx = body.indexOf('#### Audit-side unknowns (1)')
    expect(body.indexOf('| `fixes/platform-install/install-a.json` |', unpinnedIdx)).toBeGreaterThan(unpinnedIdx)
    expect(body.indexOf('| `fixes/platform-install/install-b.json` |', unpinnedIdx))
      .toBeLessThan(auditIdx)
    expect(body.indexOf('| `fixes/cncf-install/install-c.json` |', auditIdx)).toBeGreaterThan(auditIdx)
  })

  it('names both populations with their opposite responses in the remediation line', () => {
    const report = {
      generatedAt: '2026-12-25T07:30:00.000Z',
      ghAuth: 'token',
      counts: { unknown: 1, current: 0 },
      results: [{ file: 'install-a.json', tier: 'unknown', reason: UNPINNED_REASON }],
    }
    const body = renderTierBody({ report, repository: 'kubestellar/console-kb' })
    expect(body).toContain('the unpinned missions above are a catalog verdict')
    expect(body).toContain('auth mode and retries cannot reclassify them')
    expect(body).toContain('the audit-side unknowns are limitations of the run, not catalog verdicts')
    // The blanket claim for the WHOLE tier is gone: the old sentence
    // assigned every unknown row to the audit-side population.
    expect(body).not.toContain('`unknown` rows are audit-side limitations')
  })

  it('gives both not-version-shaped branches their reason strings', () => {
    expect(script).toContain('pinned value not version-shaped: ${pin.pinned}')
    expect(script).toContain('projectVersion not version-shaped: ${pv}')
  })

  it('records the split and its finding in docs/slo.md (the doc-truth half)', () => {
    expect(slo).toContain('The `unknown` tier the body renders is split into its two')
    expect(slo).toContain('`Unpinned missions` sub-heading')
    expect(slo).toContain('`Audit-side')
    expect(slo).toContain('opposite responses')
    expect(slo).toContain('#4458')
    // The doc names the finding's numbers so the next reader can
    // re-verify them against a fresh audit.
    expect(slo).toContain('38 of 89 unknown')
    expect(slo).toContain('36 of the 65')
  })
})
