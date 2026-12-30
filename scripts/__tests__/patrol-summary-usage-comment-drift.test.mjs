import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * patrol-summary-usage-comment-drift.test.mjs
 *
 * The usage-header pin for the patrol-summary record (issue #4486,
 * the console-kb instance of the kubestellar-mcp#1835 finding
 * class): `scripts/startup-failure-patrol.mjs`'s usage header - the
 * first surface `node scripts/startup-failure-patrol.mjs` with a
 * bad mode prints and the one a by-hand runner or a sibling port
 * reads before the runbook - enumerated the record as its original
 * four-key shape (status, run_count, lookback_hours, action) while
 * the mode's emission carries fourteen, and its env contract
 * documented the STUCK_ and UNVALIDATED_ legs but not the
 * EVENT_CALLER_STATUS/RUN_COUNT/ACTION legs the mode reads, the
 * workflow binds and PATROL_SUMMARY_ROWS renders. The stuck legs
 * (#4188/#4197), the unvalidated legs (#4216/#4234) and the
 * event-caller legs (#4311) each landed as a record extension
 * without touching the enumeration above them, exactly because no
 * suite read the usage header - the fifth lockstep site the
 * leg-set derivation gate (#4315) does not cover.
 *
 * This suite holds the usage header to the emission in BOTH
 * directions (the #1383 both-direction convention the leg-set gate
 * follows), all derived, never hand-copied:
 *
 * - every key the emission names (derived from the log.summary
 *   call's object literal for 'startup-failure-patrol-summary')
 *   must appear in the usage header's parenthetical enumeration;
 * - every key the usage header enumerates must be one the emission
 *   still names (a documented key the record no longer carries is
 *   the dead hand-off polarity);
 * - every env.<LEG> read inside the patrol-summary case block that
 *   matches the window-leg shape must have an entry in the usage
 *   header's env contract (the `<LEG> -` entry shape), so the next
 *   window landing costs one leg in the record, the rows, the
 *   emission, the workflow binding AND the usage text, with a red
 *   test if any is missed.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(__dirname, '..', 'startup-failure-patrol.mjs')
const script = readFileSync(SCRIPT, 'utf8')

/** The log.summary emission's keys, derived exactly the way the
 * leg-set gate's emissionKeys() derives them (sliced to the call's
 * closing `})` so the next call's object stays out). */
function emissionKeys() {
  const start = script.indexOf("log.summary('startup-failure-patrol-summary', {")
  if (start === -1) return []
  const rest = script.slice(start)
  const end = rest.search(/^\s{6}\}\)/m)
  const body = end === -1 ? rest : rest.slice(0, end)
  const keys = []
  for (const match of body.matchAll(/^\s{8}([a-z_]+):/gm)) {
    keys.push(match[1])
  }
  return keys
}

/** The usage header's patrol-summary enumeration: the parenthetical
 * key list inside the `startup-failure-patrol-summary` mode's usage
 * block. The block runs from the mode's `node scripts/...` line to
 * the next mode's; the enumeration is the parenthetical that
 * follows the record's name on the next lines. */
function usageEnumerationKeys() {
  const start = script.indexOf('patrol-summary\n')
  const blockStart = script.indexOf('`startup-failure-patrol-summary` (', start)
  if (blockStart === -1) return []
  const rest = script.slice(blockStart)
  const end = rest.indexOf(') via')
  const body = end === -1 ? rest : rest.slice(0, end)
  // Strip the leading ` * ` comment markers so a key list wrapped
  // across lines reads as one list, then split on commas.
  const joined = body
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, ''))
    .join(' ')
  const keys = []
  for (const part of joined.split(',')) {
    // A comma part is a key when its last whitespace-separated word
    // is a bare snake_case token (the first part still carries the
    // record-name prefix the parenthetical opens after, and the
    // last part ends where the slice's `) via` boundary begins).
    const words = part.trim().split(/\s+/)
    // Strip the parenthetical's opening bracket (and the record
    // name's backticks) from the first part's leading token so
    // `(level` reads as `level`.
    const last = words[words.length - 1].replace(/^[^a-z_]+/, '')
    if (/^[a-z_]+$/.test(last)) keys.push(last)
  }
  return keys
}

/** The patrol-summary case block, sliced the way the leg-set gate
 * slices it (the mode's `case` line to the next `case` line at the
 * same indent). */
function patrolSummaryBlock() {
  const start = script.indexOf("    case 'patrol-summary': {")
  if (start === -1) return ''
  const rest = script.slice(start + 1)
  const next = rest.search(/^    case '[a-z0-9-]+': \{$/m)
  return next === -1 ? rest : rest.slice(0, next)
}

/** The window-leg env names the mode's case block reads (the same
 * derivation shape the leg-set gate's validatedLegPrefixes() uses,
 * plus the required PATROL_STATUS/RUN_COUNT/PATROL_ACTION run-wide
 * pair the block reads via requireEnv or env.). the three run-wide
 * legs keep their own names. */
function validatedLegs() {
  const block = patrolSummaryBlock()
  const names = new Set()
  for (const match of block.matchAll(/\benv\.([A-Z][A-Z0-9_]*(?:_STATUS|_RUN_COUNT|_ACTION))\b/g)) {
    names.add(match[1])
  }
  for (const match of block.matchAll(/\brequireEnv\('([A-Z][A-Z0-9_]*(?:_STATUS|_RUN_COUNT|_ACTION))'/g)) {
    names.add(match[1])
  }
  return [...names].sort()
}

/** The usage header's env-contract entries: every `LEG -` or
 * `LEG NAME -` line inside the `Required env vars` / `Optional`
 * comment sections (the sections run from the `Required env vars`
 * marker to the `Exit status:` marker). */
function envContractEntries() {
  const start = script.indexOf('Required env vars')
  if (start === -1) return []
  const rest = script.slice(start)
  const end = rest.indexOf('Exit status:')
  const body = end === -1 ? rest : rest.slice(0, end)
  const names = []
  for (const match of body.matchAll(/^\s*\*\s+([A-Z][A-Z0-9_]+)\s+-/gm)) {
    names.push(match[1])
  }
  return names
}

describe('patrol-summary usage-comment drift (issue #4486)', () => {
  it('the derivations found the emission, the enumeration and the contract', () => {
    // The regex-rot guard (the leg-set gate's convention): an empty
    // derivation must fail loudly here instead of every pin below
    // vacuously passing on an empty set.
    const emitted = emissionKeys()
    expect(emitted.length, "the log.summary('startup-failure-patrol-summary') emission was not found - update emissionKeys() in the same change").toBeGreaterThan(0)
    const enumerated = usageEnumerationKeys()
    expect(enumerated.length, 'the usage header patrol-summary enumeration was not found - update usageEnumerationKeys() in the same change').toBeGreaterThan(0)
    const legs = validatedLegs()
    expect(legs.length, 'the env-leg derivation found no window legs inside the patrol-summary block - update validatedLegs() in the same change').toBeGreaterThan(0)
    const entries = envContractEntries()
    expect(entries.length, 'the usage header env-contract entries were not found - update envContractEntries() in the same change').toBeGreaterThan(0)
  })

  it('every key the emission names is enumerated in the usage header', () => {
    // Forward direction: a key the record carries that the usage
    // header does not enumerate is the #4486 shape (the comment
    // predating the record extensions).
    const enumerated = usageEnumerationKeys()
    const missing = emissionKeys().filter((key) => !enumerated.includes(key))
    expect(
      missing,
      `emission key(s) absent from the usage header's patrol-summary enumeration: ${missing.join(', ')} - copy them into the parenthetical in the emission's own order, in the same change that adds the key`,
    ).toEqual([])
  })

  it('every key the usage header enumerates is one the emission names', () => {
    // Inverse direction: a documented key the emission no longer
    // carries is the dead hand-off polarity - a responder greps a
    // record whose shape the code no longer produces.
    const emitted = emissionKeys()
    const orphan = usageEnumerationKeys().filter((key) => !emitted.includes(key))
    expect(
      orphan,
      `usage-header enumeration key(s) the emission no longer names: ${orphan.join(', ')} - drop them from the parenthetical in the same change that removes the key, or restore the emission`,
    ).toEqual([])
  })

  it('the usage header names five detector windows in its patrol-summary prose', () => {
    // The window-count sentence: one patrol-summary record measures
    // the burst, stuck, stuck-inprogress, unvalidated and
    // event-caller windows. The
    // sentence wraps across comment lines, so the slice joins lines
    // (stripping the comment markers) up to the sentence's closing
    // dash-run before matching. The pin is the stable fragment, not
    // the count word, so rewording stays free while the five
    // windows stay named.
    const start = script.indexOf('One patrol-summary record')
    expect(start, 'the usage header lost the detector-window sentence - restore it in the same change as this expectation').toBeGreaterThan(-1)
    const rest = script.slice(start)
    const end = rest.indexOf('event-caller legs, issue #4311)')
    expect(end, 'the detector-window sentence no longer ends at its event-caller clause - update the slice end anchor in the same change').toBeGreaterThan(-1)
    const sentence = rest
      .slice(0, end)
      .split('\n')
      .map((line) => line.replace(/^\s*\*\s?/, ''))
      .join(' ')
      .replace(/\s+/g, ' ')
    for (const window of ['burst window', 'stuck-queued', 'stuck-inprogress', 'merged-without-validation', 'event-caller']) {
      expect(
        sentence.includes(window),
        `the detector-window sentence does not name the ${window} window - the usage prose must keep naming every window the record measures`,
      ).toBe(true)
    }
  })

  it('every env leg the mode validates has a usage-header env-contract entry', () => {
    // The env-contract half: the three EVENT_CALLER legs the mode
    // reads, the workflow binds and PATROL_SUMMARY_ROWS renders had
    // no entry - a by-hand runner reading the contract could not
    // bind them (the kubestellar-mcp#1835 sibling shape, dispatcher
    // side).
    const entries = envContractEntries()
    const missing = validatedLegs().filter((leg) => !entries.includes(leg))
    expect(
      missing,
      `env leg(s) the patrol-summary mode validates but the usage header's env contract does not document: ${missing.join(', ')} - add the entry beside its sibling legs in the same change that adds the read`,
    ).toEqual([])
  })
})
