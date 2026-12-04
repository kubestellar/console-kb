/**
 * render-ci-step-summary-registry-drift.test.mjs
 *
 * Pins the renderer's KNOWN_EVENTS registry to the set of structured
 * summary events scripts/ actually emits, so the #3978 gap class — an
 * emitter lands with a `summary()` line, the registry is missed, and
 * parseSummaryLines() silently drops the line (placeholder, not error)
 * — fails CI instead of shipping.
 *
 * How it works: walks every non-test *.mjs file under scripts/ (the
 * same directories vitest's coverage `include` covers), collects each
 * `log.summary('<event>'` / `logger.summary('<event>'` call site, and
 * asserts every collected event is either:
 *
 *   1. registered in KNOWN_EVENTS (renderable by
 *      render-ci-step-summary.mjs), or
 *   2. listed in SELF_SURFACING_EVENTS below, with a comment naming
 *      the script's own $GITHUB_STEP_SUMMARY write — the renderer is
 *      deliberately not their surfacing path.
 *
 * A new emitter that is neither registered nor allow-listed fails this
 * suite with a message pointing at the fix. Registering an event that
 * no script emits also fails (a dead registry entry is the same drift
 * in the other direction).
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KNOWN_EVENTS } from '../render-ci-step-summary.mjs'

/**
 * Emitters that write their own step summary directly and are
 * intentionally not renderable by render-ci-step-summary.mjs. Every
 * entry must name where the script writes $GITHUB_STEP_SUMMARY (or
 * appends its report to it) in the comment, so the exemption is
 * verifiable, not aspirational.
 */
const SELF_SURFACING_EVENTS = {
  // build-index.mjs: appendStepSummaryTable('📇 Mission Index Build
  // Summary', ...) writes the same counts to the job summary itself.
  'build-index-summary': 'build-index.mjs appendStepSummaryTable',
  // ci-test-summary.mjs: writeStepSummary() appends
  // buildStepSummaryMarkdown(summary) to $GITHUB_STEP_SUMMARY.
  'scripts-test-summary': 'ci-test-summary.mjs writeStepSummary',
  // scan-pr.mjs: appends the full scan report to
  // $GITHUB_STEP_SUMMARY when env.GITHUB_STEP_SUMMARY is set.
  'mission-scan-summary': 'scan-pr.mjs appendFile(report)',
  // score-and-merge-mission-prs.mjs: emitSummary() calls
  // appendStepSummaryTable('🤖 Mission Auto-Merge Summary', ...).
  'mission-auto-merge-summary': 'score-and-merge-mission-prs.mjs appendStepSummaryTable',
}

/** Same top-level script directories vitest's coverage include covers. */
const SCAN_DIRS = ['.', 'lib', 'sources', 'platform', 'scanner', 'install-gen', 'catalogs']

/** Matches `log.summary('<event>'` and `logger.summary('<event>'` call sites. */
const SUMMARY_EMIT_PATTERN = /\b(?:log|logger)\.summary\(\s*'([^']+)'/g

function listScriptFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'coverage') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) continue // SCAN_DIRS already names every scanned subdir
    if (!entry.name.endsWith('.mjs')) continue
    files.push(full)
  }
  return files
}

/**
 * Collects every summary-event emission site under scripts/, keyed by
 * the script file that emits it.
 */
export function collectEmittedEvents(scriptsDir) {
  const emitted = new Map()
  for (const dir of SCAN_DIRS) {
    const abs = join(scriptsDir, dir === '.' ? '' : dir)
    let files
    try {
      files = listScriptFiles(abs)
    } catch {
      continue // directory absent (e.g. sources/ on a sparse checkout)
    }
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(SUMMARY_EMIT_PATTERN)) {
        const event = match[1]
        if (!emitted.has(event)) emitted.set(event, [])
        emitted.get(event).push(file)
      }
    }
  }
  return emitted
}

const SCRIPTS_DIR = join(import.meta.dirname, '..')

describe('render-ci-step-summary KNOWN_EVENTS registry drift', () => {
  const emitted = collectEmittedEvents(SCRIPTS_DIR)
  const registered = Object.keys(KNOWN_EVENTS)

  it('finds emitted events (guards the scan itself against a path regression)', () => {
    // If this fails, the directory scan broke, not the registry: a
    // healthy scripts/ tree emits at least the six events the renderer
    // was built around.
    expect(emitted.size).toBeGreaterThanOrEqual(6)
    expect(emitted.has('schema-validation-summary')).toBe(true)
    expect(emitted.has('mission-freshness-audit-summary')).toBe(true)
  })

  it('registers or explicitly exempts every emitted summary event', () => {
    const unregistered = [...emitted.keys()].filter(
      (event) => !registered.includes(event) && !(event in SELF_SURFACING_EVENTS),
    )
    expect(
      unregistered.map((event) => `${event} (emitted by ${emitted.get(event).join(', ')})`),
      'every log.summary() event must be registered in render-ci-step-summary.mjs KNOWN_EVENTS ' +
        'or added to SELF_SURFACING_EVENTS with a comment naming the script\'s own ' +
        '$GITHUB_STEP_SUMMARY write — an unregistered event is silently dropped by ' +
        'parseSummaryLines() (issue #3978 class; see also #3998)',
    ).toEqual([])
  })

  it('exempts no event that the renderer also registers (one home per event)', () => {
    const doubleHomed = Object.keys(SELF_SURFACING_EVENTS).filter((event) => event in KNOWN_EVENTS)
    expect(doubleHomed).toEqual([])
  })

  it('registers no event that no script emits (no dead registry entries)', () => {
    const allEmitted = [...emitted.keys()]
    const dead = registered.filter((event) => !allEmitted.includes(event))
    expect(dead).toEqual([])
  })

  it('keeps the self-surfacing exemptions pointed at scripts that still exist and still emit', () => {
    for (const [event, provenance] of Object.entries(SELF_SURFACING_EVENTS)) {
      const scriptRel = provenance.split(' ')[0]
      const scriptPath = join(SCRIPTS_DIR, scriptRel)
      let source
      try {
        source = readFileSync(scriptPath, 'utf8')
      } catch {
        throw new Error(`SELF_SURFACING_EVENTS['${event}'] names ${scriptRel}, which does not exist — refresh the exemption`)
      }
      // The named script must still be the one emitting the event.
      expect(
        emitted.has(event) && emitted.get(event).some((f) => f === join(SCRIPTS_DIR, scriptRel)),
        `SELF_SURFACING_EVENTS['${event}'] names ${scriptRel} as the emitter, but the event is emitted by ${emitted.get(event)?.join(', ') || 'nothing'} — refresh the exemption`,
      ).toBe(true)
      // The named script must still write a step summary of its own.
      expect(
        source.includes('GITHUB_STEP_SUMMARY') || source.includes('appendStepSummaryTable') || source.includes('writeStepSummary'),
        `SELF_SURFACING_EVENTS['${event}'] exempts ${scriptRel} as self-surfacing, but that script no longer references GITHUB_STEP_SUMMARY/appendStepSummaryTable/writeStepSummary — register the event instead`,
      ).toBe(true)
    }
  })
})
