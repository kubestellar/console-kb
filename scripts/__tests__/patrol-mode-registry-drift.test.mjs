import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * patrol-mode-registry-drift.test.mjs
 *
 * The mode-registry derivation gate for this repository's copy of the
 * patrol (issue #4258, the port of the accepted console-marketplace
 * #1379 ruling whose Option A landed there as PR #1383):
 * `scripts/startup-failure-patrol.mjs`'s dispatch is its public
 * contract (`node startup-failure-patrol.mjs <mode>`), so every new
 * detector lands as one more `case` arm in the 1195-line dispatch
 * file plus one more name in the unknown-mode error string plus one
 * more invocation section in the main() suite - three lockstep sites
 * per landing, none derived from the others.
 *
 * The gap this closes, verified on master bd5a502b: the suite's
 * "exits 1 and lists every mode" test pins all six mode names in the
 * error text (list-runs, patrol-body, clean-window-body,
 * patrol-summary, stuck-queued-count, merged-fork-unvalidated-count)
 * - a full pin of today's set, but a hand-copied list, not a
 * derivation of the `case` arms. A seventh `case` arm that forgets
 * its error-string name passes every test: the six old names still
 * all appear, the new mode stays dispatchable, and the error message
 * misdocuments the CLI's contract. The same holds in the other
 * direction for a stale name left in the string after a mode rename
 * or removal. The two other error-string pins in the tree (the
 * startup-failure-patrol.test.mjs CLI suite's and the
 * startup-failure-patrol-doc-drift.test.mjs citation guard's) are
 * prefix pins (toContain of the first four names), so they cannot
 * catch either direction either.
 *
 * This suite derives the arm set from the script's own text and
 * holds the other two lockstep sites to it in BOTH directions (the
 * #1383 shape, itself the scheduled-fleet-inventory-drift
 * both-direction convention): a mode missing from the error string
 * fails here, a name with no case arm fails here, and a mode the
 * main() suite never invokes fails here. The next mode landing costs
 * one arm, one name, one suite section - and this gate fails the PR
 * if any of the three is missed.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(__dirname, '..', 'startup-failure-patrol.mjs')
const MAIN_SUITE = join(__dirname, 'startup-failure-patrol-main.test.mjs')

const script = readFileSync(SCRIPT, 'utf8')
const mainSuite = readFileSync(MAIN_SUITE, 'utf8')

/**
 * Derivation 1: the arm set from the dispatch block.
 *
 * `main(mode, ...)`'s `switch (mode)` block runs to the closing brace
 * of the default arm; the mode arms are exactly the four-space
 * indented `case 'name':` lines inside it (the file's dispatch sits
 * one indent level deeper than the marketplace's bash twin, at
 * four spaces under `export function main`). Nested vocabularies
 * inside mode bodies (the status/action word sets, e.g. the
 * patrol-summary leg guards) are data arrays and regex literals, not
 * `case` statements, so they cannot satisfy the arm match.
 */
function modeArms() {
  const dispatch = script.split(/^export function main\(/m, 2)[1] ?? ''
  const arms = []
  for (const line of dispatch.split('\n')) {
    const match = line.match(/^ {4}case '([a-z0-9-]+)': \{$/)
    if (match) arms.push(match[1])
  }
  return arms
}

/**
 * Derivation 2: the name list from the unknown-mode error string.
 *
 * The default arm's message: `unknown mode '<mode>' (expected a|b|c)`.
 * The parenthesized list is the second lockstep site; nothing but
 * this gate compares it to the arms.
 */
function errorStringModes() {
  // The template literal's `${mode}` interpolation: matched loosely
  // (any two characters between the quotes) so the regex stays
  // readable while still anchoring on the message's own shape.
  const match = script.match(
    /unknown mode '..mode.' \(expected ([a-z0-9|-]+)\)/,
  )
  return match ? match[1].split('|') : []
}

/**
 * Derivation 3: per-mode invocation coverage in the main() suite.
 *
 * The third lockstep site: every mode must be exercised by at least
 * one `main('<mode>'` invocation in the in-process suite. The
 * character class after the closing quote keeps a mode name that
 * prefixes another from satisfying its neighbor's pin.
 */
function suiteInvokes(mode) {
  return new RegExp(`main\\('${mode}'[^a-z0-9-]`).test(mainSuite)
}

describe('startup-failure-patrol.mjs mode registry (issue #4258)', () => {
  it('the derivations found the dispatch, the error string and the arms', () => {
    // The regex-rot guard: if the script's dispatch shape changes (a
    // future dispatch split delegating by name instead of inlining
    // bodies), these assertions fail loudly here first instead of
    // every pin below quietly vacuously passing on an empty set -
    // the empty-derivation shape that reads as a green gate over
    // nothing.
    const arms = modeArms()
    expect(arms.length, 'the case-arm derivation found no arms: the dispatch block moved or its indentation changed - update modeArms() in the same change').toBeGreaterThan(0)
    expect(new Set(arms).size, 'the dispatch block has duplicate mode arms').toBe(arms.length)
    const names = errorStringModes()
    expect(names.length, "the unknown-mode error string's (expected ...) name list was not found - update errorStringModes() in the same change").toBeGreaterThan(0)
    expect(new Set(names).size, 'the unknown-mode error string lists a mode name twice').toBe(names.length)
  })

  it('every case arm is named in the unknown-mode error string', () => {
    // Lockstep site 2, forward direction: a new mode is
    // dispatchable but its name is absent from the message a caller
    // sees on a typo - the #1379 class the suite's own spot-check
    // assertions (and the two prefix pins elsewhere in the tree)
    // cannot catch.
    const arms = modeArms()
    const names = errorStringModes()
    const missing = arms.filter((arm) => !names.includes(arm))
    expect(missing, `case arm(s) missing from the unknown-mode error string: ${missing.join(', ')}`).toEqual([])
  })

  it('every error-string name is a real case arm', () => {
    // Lockstep site 2, reverse direction: a removed or renamed mode
    // left a dead name in the message.
    const arms = modeArms()
    const stale = errorStringModes().filter((name) => !arms.includes(name))
    expect(stale, `the unknown-mode error string names mode(s) with no case arm: ${stale.join(', ')}`).toEqual([])
  })

  it('every case arm is invoked by the main() suite', () => {
    // Lockstep site 3: a mode that lands without its suite section
    // is dispatchable and untested.
    const unexercised = modeArms().filter((mode) => !suiteInvokes(mode))
    expect(unexercised, `mode(s) never invoked via main('<mode>' in startup-failure-patrol-main.test.mjs: ${unexercised.join(', ')}`).toEqual([])
  })
})
