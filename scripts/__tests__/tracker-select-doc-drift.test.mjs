/**
 * tracker-select-doc-drift.test.mjs
 *
 * Pins the runbook's record of the `select-tracker` mode (spec 11 in
 * runbooks/incident-response-scheduled-workflow-failure/
 * prevention-specs.md) against both stale directions, the lesson
 * console's #25601 review caught: a spec that records
 * "landed, not yet wired" must flip when the wiring lands, and a
 * spec that records the wiring must not survive the mode's removal.
 *
 * The mode is the script half of issue #4156 (this repository's
 * instance of the accepted console-marketplace#1245 ruling). Until
 * the five inline sites are rewired, the runbook's spec 11 paragraph
 * MUST say the workflow half is not yet wired; once the rewiring
 * lands, the paragraph must stop saying it (flip this pin in the
 * same PR as the rewiring - the same pin-then-flip pattern spec 1's
 * landing used).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SPECS = readFileSync(
  join(__dirname, '../../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md'),
  'utf8',
)

describe('tracker-select doc drift guards', () => {
  it('spec 11 exists and names the mode, the issue, and the ruling', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('`select-tracker`')
    expect(spec11).toContain('#4156')
    expect(spec11).toContain('console-marketplace#1245')
    expect(spec11).toContain('scripts/lib/tracker-select.mjs')
    expect(spec11).toContain('scripts/workflow-failure-notify.mjs')
  })

  it('spec 11 records the script half as landed (the mode exists in the CLI)', () => {
    const cli = readFileSync(join(__dirname, '..', 'workflow-failure-notify.mjs'), 'utf8')
    expect(cli).toContain("case 'select-tracker'")
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('Script half landed')
  })

  it('spec 11 names the five sites the rewiring still owes (the not-yet-wired state)', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('not yet wired')
    expect(spec11).toContain('No workflow invokes the mode at this head')
    for (const site of [
      'scheduled-workflow-failure-issue.yml',
      'alert-canary.yml',
      'startup-failure-patrol.yml',
    ]) {
      expect(spec11).toContain(site)
    }
  })

  it('spec 11 records the env-binding rule (env.SEARCH_TITLE, never --arg, never interpolation)', () => {
    const spec11 = SPECS.slice(SPECS.indexOf('### Spec 11'))
    expect(spec11).toContain('env.SEARCH_TITLE')
    expect(spec11).toContain('never `--arg`')
  })
})
