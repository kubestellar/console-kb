/**
 * postmortem-2026-08-alert-coverage-drift.test.mjs
 *
 * Drift test pinning the 2026-08 stale-workflow postmortem's
 * detection-gap claims to the alert that closed them (issue #4566).
 *
 * `runbooks/postmortem-2026-08-stale-workflow-startup-failure.md` was
 * written in September 2026, while "no automated alert on a scheduled
 * workflow's own job failing" was true. The alert landed 2026-10-07 as
 * `.github/workflows/scheduled-workflow-failure-issue.yml` (PR #3719)
 * and watches "Stale Issues" — the postmortem's own subject — but the
 * postmortem and both README runbook tables kept the present-tense gap
 * claim ("at time of writing still is", "still open today", "still
 * track today") for nearly three months, contradicting the docs/slo.md
 * section they cite as their source (the #3461 recurrence class: the
 * sibling pr-verifier postmortem needed two PRs, #3462 and #3503, to
 * clear the same shape, because the first fix missed copies).
 *
 * A postmortem is the document an on-call reader reaches for during the
 * next startup_failure; a present-tense "no alert exists" claim there
 * sends a responder off to do by-hand run-history walks the alert
 * already automates. This suite holds the corrected state in both
 * directions so it cannot rot back:
 *
 * - while `scheduled-workflow-failure-issue.yml` exists and watches
 *   "Stale Issues", the postmortem must not claim the gap is open
 *   today, must carry a status note naming the alert, and both README
 *   runbook tables must not carry the "still track today" claim;
 * - if the alert workflow is ever removed or stops watching "Stale
 *   Issues", these pins must be revisited in the same change (the
 *   reversed assertions would fail loudly, which is the point).
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (the same constraints the sibling drift suites carry).
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const POSTMORTEM = join(
  REPO_ROOT,
  'runbooks',
  'postmortem-2026-08-stale-workflow-startup-failure.md',
)
const RUNBOOKS_README = join(REPO_ROOT, 'runbooks', 'README.md')
const ROOT_README = join(REPO_ROOT, 'README.md')
const ALERT_WORKFLOW = join(
  REPO_ROOT,
  '.github',
  'workflows',
  'scheduled-workflow-failure-issue.yml',
)

/** The present-tense gap claims the postmortem carried before #4566. */
const STALE_CLAIMS = [
  /at time of[\s\S]{0,40}writing still is,? no automated alert/,
  /This gap is still open today/,
  /still track today \(no automated alert on a scheduled workflow's own job failure\)/,
]

describe('postmortem-2026-08 detection-gap claims vs the alert that closed them (issue #4566)', () => {
  const alertWired =
    existsSync(ALERT_WORKFLOW) &&
    readFileSync(ALERT_WORKFLOW, 'utf-8').includes('"Stale Issues"')

  it('the alert workflow this postmortem\'s closure depends on still watches Stale Issues', () => {
    // If this fails, the alert was removed or renamed and the
    // postmortem's status note needs the same change - revisit the
    // pins below in that PR, do not delete this assertion.
    expect(alertWired, 'scheduled-workflow-failure-issue.yml no longer watches "Stale Issues"; update the postmortem status note and this suite together').toBe(true)
  })

  it('the postmortem carries a status note naming the closing alert', () => {
    const postmortem = readFileSync(POSTMORTEM, 'utf-8')
    // Anchored to the closing alert's own file name and PR, so a
    // renamed alert or a rewritten note still trips it.
    expect(postmortem).toContain('## Status: the detection gap this postmortem was filed on is closed')
    expect(postmortem).toContain('scheduled-workflow-failure-issue.yml')
    expect(postmortem).toContain('#3719')
  })

  it('the postmortem and both README runbook tables carry no present-tense "gap still open" claim', () => {
    // Each claim is checked against all three carriers, since the
    // #3461 class was copies propagating after the source was fixed.
    const carriers = {
      'runbooks/postmortem-2026-08-stale-workflow-startup-failure.md': readFileSync(POSTMORTEM, 'utf-8'),
      'runbooks/README.md': readFileSync(RUNBOOKS_README, 'utf-8'),
      'README.md': readFileSync(ROOT_README, 'utf-8'),
    }
    for (const [file, text] of Object.entries(carriers)) {
      for (const claim of STALE_CLAIMS) {
        expect(
          text.match(claim),
          `${file} still carries the stale claim /${claim.source}/ - the alert landed 2026-10-07 (PR #3719), see issue #4566`,
        ).toBeNull()
      }
    }
  })
})
