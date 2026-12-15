import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * patrol-mode-registry-drift.test.mjs
 *
 * Mode-registry derivation gate for scripts/startup-failure-patrol.mjs
 * (issue #4258; the port of the accepted console-marketplace #1379
 * Option A, landed there as PR #1383).
 *
 * The dispatch is the CLI's public contract: `startup-failure-patrol.mjs
 * <mode>`. Every new detector lands as one more `case` arm in the same
 * file plus one more name in the unknown-mode error string plus one more
 * invocation section in the flat main-suite - three lockstep sites per
 * landing, none derived from the others. The main suite's unknown-mode
 * test pins all mode names, but it is a hand-copied list: a `case` arm
 * that forgets its error-string name stays dispatchable and passes every
 * existing test (the old names still all appear), and a stale name left
 * in the string after a rename misdocuments the contract in the other
 * direction.
 *
 * What this suite pins (pure source reads, no network, both directions):
 *
 *   1. The `case` arm set and the unknown-mode error string's name list
 *      name exactly the same modes - a member either set lacks fails.
 *   2. Every `case` arm has at least one `main('<mode>'` invocation in
 *      scripts/__tests__/startup-failure-patrol-main.test.mjs - a mode
 *      with no suite coverage is the third lockstep site drifting.
 *   3. The regex-rot guard: every derivation that comes back empty
 *      fails loudly (in the tests below, via the non-empty assertions),
 *      so a dispatch-shape change (a future per-mode split) cannot
 *      quietly vacuously green this gate.
 *
 * The arm extraction matches `case '<name>':` lines at the dispatch's
 * four-space indentation inside main()'s switch. Mode bodies carry
 * nested `switch` statements of their own at deeper indentation with
 * different vocabularies (status/action values, not mode names); the
 * `^    case '` anchor (exactly four spaces) binds the extraction to
 * the top-level mode arms only.
 */

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const CLI = join(REPO_ROOT, 'scripts', 'startup-failure-patrol.mjs')
const MAIN_SUITE = join(
  REPO_ROOT,
  'scripts',
  '__tests__',
  'startup-failure-patrol-main.test.mjs',
)

const cliSource = readFileSync(CLI, 'utf8')
const mainSuiteSource = readFileSync(MAIN_SUITE, 'utf8')

/** Top-level dispatch arms: `case 'name':` at exactly four spaces. */
function deriveCaseArms(source) {
  const arms = [...source.matchAll(/^    case '([a-z-]+)': \{/gm)].map((m) => m[1])
  return [...new Set(arms)].sort()
}

/** The unknown-mode error string's `(expected a|b|c)` name list. */
function deriveErrorStringNames(source) {
  const match = source.match(
    /unknown mode '\$\{mode\}' \(expected ([a-z|-]+)\)/,
  )
  if (!match) return []
  return match[1].split('|').sort()
}

/**
 * `main('<mode>'` invocation counts in the flat main suite. The
 * unknown-mode test itself invokes main('nonsense') to pin the error
 * path; that probe is not a mode invocation, so it is excluded
 * (anything else the dispatch does not carry still fails below).
 */
function suiteInvokedModes(suiteSource) {
  const invoked = [...suiteSource.matchAll(/main\('([a-z-]+)'/g)]
    .map((m) => m[1])
    .filter((m) => m !== 'nonsense')
  return [...new Set(invoked)].sort()
}

const caseArms = deriveCaseArms(cliSource)
const errorStringNames = deriveErrorStringNames(cliSource)
const suiteModes = suiteInvokedModes(mainSuiteSource)

describe('patrol-mode-registry-drift (dispatch vs error string vs suite)', () => {
  it('derives a non-empty case-arm set (regex-rot guard)', () => {
    // An empty derivation would vacuously satisfy every difference
    // check below; the dispatch shape changing (the per-mode split)
    // must fail here first, loudly, not silently green the gate.
    expect(caseArms.length).toBeGreaterThan(0)
  })

  it('derives a non-empty error-string name list (regex-rot guard)', () => {
    expect(errorStringNames.length).toBeGreaterThan(0)
  })

  it('every case arm appears in the unknown-mode error string', () => {
    const missing = caseArms.filter((m) => !errorStringNames.includes(m))
    expect(missing, `modes with a case arm but no error-string name: ${missing.join(', ')}`).toEqual([])
  })

  it('every error-string name has a case arm', () => {
    const stale = errorStringNames.filter((m) => !caseArms.includes(m))
    expect(stale, `error-string names with no case arm (stale): ${stale.join(', ')}`).toEqual([])
  })

  it('every case arm has a main() invocation in the flat main suite', () => {
    const uncovered = caseArms.filter((m) => !suiteModes.includes(m))
    expect(
      uncovered,
      `dispatchable modes with no main('<mode>') invocation in startup-failure-patrol-main.test.mjs: ${uncovered.join(', ')}`,
    ).toEqual([])
  })

  it('the main suite invokes no mode the dispatch does not carry', () => {
    const ghosts = suiteModes.filter((m) => !caseArms.includes(m))
    expect(ghosts, `suite invocations naming non-existent modes: ${ghosts.join(', ')}`).toEqual([])
  })
})
