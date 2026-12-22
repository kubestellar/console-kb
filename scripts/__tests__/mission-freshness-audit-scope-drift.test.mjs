import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_FIXES_DIRS } from '../mission-freshness-audit.mjs'

/**
 * mission-freshness-audit-scope-drift.test.mjs
 *
 * Drift guard for the audit's directory scope (issue #4388): the
 * catalog carries TWO install-mission directories
 * (`fixes/cncf-install`, 200 missions, and
 * `fixes/platform-install`, 65 missions), and before #4388 the
 * weekly audit covered only the first - the workflow step hardcoded
 * `--fixes-dir fixes/cncf-install` and the script's own default
 * matched it, so the second directory's six broken pins (pinned
 * chart versions no longer present in their indexes) were invisible
 * to every freshness detector until someone noticed the drift by
 * hand (#4375 was filed that way).
 *
 * Both halves are pinned, the same shape
 * slo-prose-refresh-wiring-doc-drift.test.mjs established:
 *
 *   1. the script half: the default set must include BOTH install
 *      directories, so the pushable half carries the intended scope
 *      even while a caller narrows to one;
 *   2. the workflow half: the live invocation in
 *      .github/workflows/mission-freshness-audit.yml must name both
 *      directories (or carry no --fixes-dir, inheriting the widened
 *      default), so the weekly run, the tier-body tracker it files,
 *      and the Monday re-file cover the whole install catalog.
 *
 * Pure filesystem reads: no network, no GitHub API calls.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'mission-freshness-audit.yml',
)

describe('mission-freshness-audit directory-scope drift guards (issue #4388)', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')

  it('the script default set names both install-mission directories', () => {
    // The pushable half: DEFAULT_FIXES_DIRS is what a bare
    // `node scripts/mission-freshness-audit.mjs` run audits, and the
    // constant the workflow's no-flag invocation would inherit.
    expect(DEFAULT_FIXES_DIRS).toContain('fixes/cncf-install')
    expect(DEFAULT_FIXES_DIRS).toContain('fixes/platform-install')
    expect(DEFAULT_FIXES_DIRS).toHaveLength(2)
  })

  it('the live workflow invocation covers both install-mission directories', () => {
    // The workflow half: the audit step's run block. Either shape
    // satisfies the widened scope - an explicit comma-joined list
    // naming both, or no --fixes-dir at all (the widened default
    // applies). What must NOT return is the single-directory
    // invocation that left platform-install uncovered.
    const auditInvocation = workflow
      .split('\n')
      .filter((l) => l.includes('mission-freshness-audit.mjs') && !l.includes('tier-body'))
      .join('\n')
    expect(auditInvocation.length).toBeGreaterThan(0)
    const carriesCncf = /--fixes-dir[= ][^\n]*fixes\/cncf-install/.test(workflow)
    const carriesPlatform = /--fixes-dir[= ][^\n]*fixes\/platform-install/.test(workflow)
    const carriesFlag = workflow.includes('--fixes-dir')
    if (!carriesFlag) {
      // No flag: the widened default applies.
      return
    }
    expect(
      carriesCncf && carriesPlatform,
      'the audit step names --fixes-dir but not both install directories ' +
        '(cncf-install: ' + carriesCncf + ', platform-install: ' + carriesPlatform +
        ') - the platform-install half of the #4388 scope widening has drifted',
    ).toBe(true)
  })

  it('the tier-body renderer scope sentence no longer names cncf-install alone', () => {
    // The renderer's summary line is the tracker body's own scope
    // statement: it must not claim a one-directory audit while the
    // audit covers two. The audited-directories line (added with
    // #4388) names the actual set from the report.
    const script = readFileSync(
      join(REPO_ROOT, 'scripts', 'mission-freshness-audit.mjs'),
      'utf8',
    )
    expect(script).not.toContain('compared every `fixes/cncf-install` mission')
    expect(script).toContain('Audited directories: ')
  })
})
