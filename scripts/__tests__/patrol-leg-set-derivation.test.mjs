import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * patrol-leg-set-derivation.test.mjs
 *
 * The leg-set derivation gate for the patrol-summary record (issue
 * #4315, the owner-accepted gate-proposal ruling - the same
 * drift-gate class as console #25916 and the #4258 mode-registry
 * gate this suite sits beside):
 * `scripts/startup-failure-patrol.mjs`'s `patrol-summary` mode
 * builds its outcome record from a set of per-window env legs, and
 * every window that lands adds its legs by hand-copying a ~50-line
 * validation block (bind env.<PREFIX>_STATUS / env.<PREFIX>_RUN_COUNT
 * / env.<PREFIX>_ACTION with the unknown-default, validate against
 * the window's status vocabulary, cross-check status<->count
 * coherence, validate the action vocabulary, pass the legs into
 * buildPatrolSummaryRecord). The pattern's own comments say it each
 * time: "the #4197/#4224 shape", "the stuck and unvalidated steps'
 * shape one window later". Three landings missed a guard arm
 * (#4224, #4225, #4296) because nothing derives the record's leg set
 * from anything - each landing re-implements the validation from
 * scratch and the record, the summary table, the log emission and
 * the workflow env map are four lockstep sites per window, none
 * derived from the others.
 *
 * This suite derives the leg set from the record builder (the
 * source of truth for "what the record says") and holds every other
 * site to it in BOTH directions (the #1383 both-direction
 * convention the mode-registry gate follows):
 *
 * - Legs <-> buildPatrolSummaryRecord: every window leg the
 *   patrol-summary mode validates (an env read of the shape
 *   <PREFIX>_STATUS / <PREFIX>_RUN_COUNT / <PREFIX>_ACTION inside
 *   the mode's case block) must be a parameter the record builder
 *   accepts AND a key the emitted record carries AND a row
 *   PATROL_SUMMARY_ROWS renders AND a key the log.summary emission
 *   names - a fifth window that forgets its record row, or a record
 *   key whose env binding was dropped, fails here.
 * - Legs <-> the workflow env map: every patrol leg the mode
 *   validates must be bound in the "Write patrol outcome record"
 *   step's env: map of .github/workflows/startup-failure-patrol.yml
 *   (the <prefix> naming being the derivation key), and every
 *   patrol-shaped leg bound there must be validated by the mode -
 *   the exact unwired-sibling shape docs#8067 filed for the
 *   event-caller window.
 *
 * The next window landing costs one derivation-verified addition
 * instead of a hand-copied block whose missed arms surface as a
 * follow-up issue a week later; the three historical misses each
 * become unreachable at PR time.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes (the workflow's env map is the ledger being
 * pinned, not the deliverable).
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(__dirname, '..', 'startup-failure-patrol.mjs')
const LIB = join(__dirname, '..', 'lib', 'startup-failure-patrol.mjs')
const WORKFLOW = join(
  __dirname,
  '..',
  '..',
  '.github',
  'workflows',
  'startup-failure-patrol.yml',
)

const script = readFileSync(SCRIPT, 'utf8')
const lib = readFileSync(LIB, 'utf8')
const workflow = readFileSync(WORKFLOW, 'utf8')

/**
 * The patrol-summary mode's case block, sliced from its `case` line
 * to the next `case` line at the same indent (the mode-registry
 * gate's slicing convention). Nested vocabularies inside the block
 * are data arrays, so they cannot confuse the boundary match.
 */
function patrolSummaryBlock() {
  const start = script.indexOf("    case 'patrol-summary': {")
  if (start === -1) return ''
  const rest = script.slice(start + 1)
  const next = rest.search(/^    case '[a-z0-9-]+': \{$/m)
  return next === -1 ? rest : rest.slice(0, next)
}

/**
 * Derivation 1: the window-leg prefixes the mode validates.
 *
 * The hand-copied block's own binding shape is
 * `env.<PREFIX>_STATUS` / `env.<PREFIX>_RUN_COUNT` /
 * `env.<PREFIX>_ACTION` (optionally via requireEnv for the burst
 * window's required PATROL_STATUS / RUN_COUNT pair). Collecting the
 * distinct prefixes of those reads inside the patrol-summary block
 * gives exactly the windows whose legs the mode validates - the set
 * a fifth window must join and a dropped binding must leave.
 */
function validatedLegPrefixes() {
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

/**
 * Derivation 2: the record builder's accepted window-leg parameters.
 *
 * buildPatrolSummaryRecord's parameter list names each window's legs
 * in camelCase (stuckStatus, unvalidatedRunCount,
 * eventCallerAction). Mapping the env name to the parameter name is
 * the prefix rule the workflow env map also uses: STUCK_STATUS ->
 * stuckStatus, EVENT_CALLER_RUN_COUNT -> eventCallerRunCount.
 */
function recordLegParameters() {
  const start = lib.indexOf('export function buildPatrolSummaryRecord(')
  if (start === -1) return []
  const rest = lib.slice(start)
  const end = rest.indexOf('} = {}) {')
  if (end === -1) return []
  const head = rest.slice(0, end)
  const params = []
  for (const match of head.matchAll(/^\s{2}([a-z][A-Za-z0-9]*)[ =,]/gm)) {
    params.push(match[1])
  }
  return params
}

/**
 * Derivation 3: the emitted record's keys (the returned object of
 * buildPatrolSummaryRecord), which the record contract actually says.
 * Shorthand properties (`status,`) carry no colon, so both the
 * `key:` and the `key,` line shapes count; multi-line values (the
 * ternary `level` key) still start with the `key:` form.
 */
function recordKeys() {
  const start = lib.indexOf('export function buildPatrolSummaryRecord(')
  const rest = lib.slice(start)
  const ret = rest.indexOf('return {')
  const end = rest.indexOf('\n  }', ret)
  const body = rest.slice(ret, end)
  const keys = []
  for (const line of body.split('\n')) {
    const match = line.match(/^\s{4}([a-z_]+)(?::|,\s*$)/)
    if (match) keys.push(match[1])
  }
  return keys
}

/**
 * Derivation 4: PATROL_SUMMARY_ROWS' record keys.
 */
function rowKeys() {
  const start = lib.indexOf('export const PATROL_SUMMARY_ROWS = [')
  const rest = lib.slice(start)
  const end = rest.indexOf(']', start - lib.indexOf('export const PATROL_SUMMARY_ROWS'))
  const body = rest.slice(0, rest.indexOf('\n]', start))
  const keys = []
  for (const match of body.matchAll(/\['([a-z_]+)', '/g)) {
    keys.push(match[1])
  }
  return keys
}

/**
 * Derivation 5: the log.summary emission's keys (the KNOWN_EVENTS
 * record the registry renders). Sliced to the emission's closing
 * `})` so the next call's object (appendStepSummaryTable's options,
 * which carry `env`/`appendFile` keys at a shallower indent) stays
 * out of the derivation.
 */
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

/**
 * Derivation 6: the workflow summary step's env-map leg bindings.
 *
 * The "Write patrol outcome record" step's env: map binds each leg
 * as `LEGNAME: ${{ ... }}`; the patrol-shaped leg names are exactly
 * the mode's contract names (STUCK_STATUS, EVENT_CALLER_ACTION,
 * ...). Slicing the step block first keeps other steps' env maps
 * (and the job-level env) out of the derivation.
 */
function workflowLegBindings() {
  const stepStart = workflow.indexOf('- name: Write patrol outcome record')
  if (stepStart === -1) return []
  const rest = workflow.slice(stepStart)
  const nextStep = rest.indexOf('\n      - name: ', 10)
  const block = nextStep === -1 ? rest : rest.slice(0, nextStep)
  const names = []
  for (const match of block.matchAll(/^\s{10}([A-Z][A-Z0-9_]*(?:_STATUS|_RUN_COUNT|_ACTION)):/gm)) {
    names.push(match[1])
  }
  return names.sort()
}

/** The snake_case record keys a window's legs map to. The per-window
 * legs follow the mode's own naming rule (STUCK_RUN_COUNT ->
 * stuck_run_count); the three run-wide legs keep the record's
 * historical names (PATROL_STATUS -> status, RUN_COUNT ->
 * run_count, PATROL_ACTION -> action), which the workflow env map
 * and the record contract share. */
const RUN_WIDE_LEG_RECORD_KEYS = {
  PATROL_STATUS: 'status',
  RUN_COUNT: 'run_count',
  PATROL_ACTION: 'action',
}

function envNameToRecordKey(envName) {
  if (RUN_WIDE_LEG_RECORD_KEYS[envName] !== undefined) {
    return RUN_WIDE_LEG_RECORD_KEYS[envName]
  }
  return envName.toLowerCase()
}

/** The camelCase parameter an env name maps to (STUCK_STATUS ->
 * stuckStatus); the run-wide legs' parameters are the record's own
 * historical names (status, runCount, action). */
const RUN_WIDE_LEG_PARAMETERS = {
  PATROL_STATUS: 'status',
  RUN_COUNT: 'runCount',
  PATROL_ACTION: 'action',
}

function envNameToParameter(envName) {
  if (RUN_WIDE_LEG_PARAMETERS[envName] !== undefined) {
    return RUN_WIDE_LEG_PARAMETERS[envName]
  }
  return envName
    .toLowerCase()
    .split('_')
    .map((part, index) =>
      index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join('')
}

describe('patrol-summary leg-set derivation (issue #4315)', () => {
  it('the derivations found the block, the builder and the env map', () => {
    // The regex-rot guard (the mode-registry gate's convention): if
    // any derivation comes up empty, these assertions fail loudly
    // here first instead of every pin below quietly vacuously
    // passing on an empty set - the empty-derivation shape that
    // reads as a green gate over nothing.
    expect(patrolSummaryBlock().length, "the patrol-summary case block was not found in scripts/startup-failure-patrol.mjs - the dispatch moved or was split; update patrolSummaryBlock() in the same change").toBeGreaterThan(0)
    const legs = validatedLegPrefixes()
    expect(legs.length, 'the env-leg derivation found no window legs inside the patrol-summary block - update validatedLegPrefixes() in the same change').toBeGreaterThan(0)
    expect(new Set(legs).size, 'the same env leg name is read twice in the patrol-summary block').toBe(legs.length)
    const params = recordLegParameters()
    expect(params.length, "buildPatrolSummaryRecord's parameter list was not found - update recordLegParameters() in the same change").toBeGreaterThan(0)
    const keys = recordKeys()
    expect(keys.length, "buildPatrolSummaryRecord's returned record keys were not found - update recordKeys() in the same change").toBeGreaterThan(0)
    const rows = rowKeys()
    expect(rows.length, 'PATROL_SUMMARY_ROWS was not found or carries no rows - update rowKeys() in the same change').toBeGreaterThan(0)
    const emitted = emissionKeys()
    expect(emitted.length, "the log.summary('startup-failure-patrol-summary', ...) emission was not found - update emissionKeys() in the same change").toBeGreaterThan(0)
    const bound = workflowLegBindings()
    expect(bound.length, "the workflow's 'Write patrol outcome record' step binds no patrol-shaped legs - update workflowLegBindings() in the same change").toBeGreaterThan(0)
  })

  it('every env leg the mode validates is a record key the builder emits', () => {
    // Lockstep site 1, forward direction: a fifth window that
    // validates its legs but forgets the record's key emits nothing
    // for them - the #4224 class (a validated leg with no home).
    const keys = recordKeys()
    const missing = validatedLegPrefixes().filter(
      (leg) => !keys.includes(envNameToRecordKey(leg)),
    )
    expect(
      missing,
      `env leg(s) validated by the patrol-summary mode but absent from buildPatrolSummaryRecord's emitted record: ${missing.join(', ')} - add the record key (and its parameter) in the same change that adds the validation block`,
    ).toEqual([])
  })

  it('every env leg the mode validates is a parameter the builder accepts', () => {
    // Lockstep site 1's parameter half: the mode passes the legs in
    // as options; a leg the builder does not accept would ride its
    // default (unknown) silently - the record would lie about a
    // measured window.
    const params = recordLegParameters()
    const missing = validatedLegPrefixes().filter(
      (leg) => !params.includes(envNameToParameter(leg)),
    )
    expect(
      missing,
      `env leg(s) validated by the patrol-summary mode but absent from buildPatrolSummaryRecord's parameter list: ${missing.join(', ')} - the leg would silently ride its unknown default`,
    ).toEqual([])
  })

  it('every env leg the mode validates has a PATROL_SUMMARY_ROWS row', () => {
    // Lockstep site 2: a record field without a row is invisible in
    // the one surface a green run leaves behind (the #4197
    // convention the rows' own comment states).
    const rows = rowKeys()
    const missing = validatedLegPrefixes().filter(
      (leg) => !rows.includes(envNameToRecordKey(leg)),
    )
    expect(
      missing,
      `env leg(s) validated by the patrol-summary mode but absent from PATROL_SUMMARY_ROWS: ${missing.join(', ')} - a record field without a row is invisible in the step-summary table`,
    ).toEqual([])
  })

  it('every env leg the mode validates is named in the log.summary emission', () => {
    // Lockstep site 3: the KNOWN_EVENTS record the registry renders
    // names every leg explicitly; a leg missing there is missing
    // from the one grep-able line the record exists for.
    const emitted = emissionKeys()
    const missing = validatedLegPrefixes().filter(
      (leg) => !emitted.includes(envNameToRecordKey(leg)),
    )
    expect(
      missing,
      `env leg(s) validated by the patrol-summary mode but absent from the log.summary('startup-failure-patrol-summary') emission: ${missing.join(', ')} - the leg is missing from the one grep-able record line`,
    ).toEqual([])
  })

  it('every record key the builder emits is a row and an emission key', () => {
    // Lockstep sites 2 and 3, reverse direction: a record key with
    // no row (or no emission key) is dead data - and a row or
    // emission key naming no record key renders undefined.
    const keys = recordKeys()
    const rows = rowKeys()
    const emitted = emissionKeys()
    const unrowed = keys.filter((key) => key !== 'level' && !rows.includes(key))
    expect(
      unrowed,
      `buildPatrolSummaryRecord emits record key(s) with no PATROL_SUMMARY_ROWS row: ${unrowed.join(', ')}`,
    ).toEqual([])
    const unemitted = keys.filter(
      (key) => key !== 'level' && !emitted.includes(key),
    )
    expect(
      unemitted,
      `buildPatrolSummaryRecord emits record key(s) the log.summary emission does not name: ${unemitted.join(', ')}`,
    ).toEqual([])
    const orphanRows = rows.filter((key) => !keys.includes(key))
    expect(
      orphanRows,
      `PATROL_SUMMARY_ROWS carries row(s) naming no record key: ${orphanRows.join(', ')} - the table would render undefined`,
    ).toEqual([])
    const orphanEmissions = emitted.filter((key) => !keys.includes(key))
    expect(
      orphanEmissions,
      `the log.summary emission names key(s) the record does not carry: ${orphanEmissions.join(', ')}`,
    ).toEqual([])
  })

  it('every env leg the mode validates is bound in the workflow summary step', () => {
    // Lockstep site 4, forward direction: a window whose legs the
    // mode validates but the workflow never binds records the
    // literal unknown on every run - the measured window reads as
    // unmeasured forever (the docs#8067 unwired-sibling shape).
    const bound = workflowLegBindings()
    const missing = validatedLegPrefixes().filter((leg) => !bound.includes(leg))
    expect(
      missing,
      `env leg(s) validated by the patrol-summary mode but not bound in the workflow's 'Write patrol outcome record' step: ${missing.join(', ')} - bind each leg (with its || 'unknown' default) in the same change that lands the window`,
    ).toEqual([])
  })

  it('every patrol-shaped leg the workflow binds is validated by the mode', () => {
    // Lockstep site 4, reverse direction: a workflow binding the
    // mode never reads is a dropped window half - the workflow
    // measures a leg no record carries.
    const legs = validatedLegPrefixes()
    const unvalidated = workflowLegBindings().filter((leg) => !legs.includes(leg))
    expect(
      unvalidated,
      `the workflow's 'Write patrol outcome record' step binds leg(s) the patrol-summary mode never reads: ${unvalidated.join(', ')} - either the mode lost its validation block or the binding is dead`,
    ).toEqual([])
  })
})
