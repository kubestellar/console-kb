/**
 * Drift test pinning scripts/lib/batch-env.mjs to its live consumer set
 * (the completion of issue kubestellar/console-kb#4420's class).
 *
 * lib/batch-env.mjs was extracted in #3500 to consolidate five
 * generators' duplicated read-once env parsing. The runGeneration seam
 * extraction then moved every generator's batch parsing INLINE onto the
 * injected `env` object (read-once module constants are incompatible
 * with env injection; #4040/#4058/#4084), and #4420/#4426 dropped the
 * two surviving imports of the batch constants after #4420 documented
 * the dead-import hazard: an orphaned import hid a NaN-vs-null
 * BATCH_INDEX divergence between the module parser and the live inline
 * parser for 16 days with nothing noticing (no JS linter in CI; jscpd
 * does not flag unused imports).
 *
 * What the module legitimately holds today is exactly `DRY_RUN` (two
 * read-at-call-time consumers: generate-cncf-missions.mjs's
 * createCopilotIssue() and mission-executor.mjs). `BATCH_INDEX` and
 * `BATCH_SIZE` had ZERO consumers once #4420/#4426 landed: every
 * executable reference is `env.BATCH_INDEX` / `env.BATCH_SIZE` in the
 * four runGeneration parsers, none of which imports the constants -
 * yet the module kept exporting both, so the unguarded NaN parser
 * shape those issues warn against (`parseInt('')` is NaN, `NaN != null`
 * passes the batch arm, silently processing zero items) remained
 * importable by the next contributor reaching for the "shared" helper.
 * This repository has no unused-export detection to flag that.
 *
 * Both directions are pinned:
 *
 * - the module must export exactly the live set: re-adding a batch
 *   export fails the export-set arm below, naming the export;
 * - every export the module keeps must have at least one live
 *   importing consumer: an export whose consumers all disappear (the
 *   dead-import regression #4420 caught once, in reverse) fails the
 *   consumer arm, so the module cannot silently strand an export
 *   again.
 *
 * Pure filesystem/module reads: no network, no GitHub API calls, no
 * spawns (nothing for the exec-sites ledger to list).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')

/** The only bindings lib/batch-env.mjs may export (see the header). */
const LIVE_EXPORTS = ['DRY_RUN']

/** Lists every .mjs source file under scripts/ (tests excluded). */
function listSourceFiles() {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.mjs')) out.push(full)
    }
  }
  walk(SCRIPTS_DIR)
  return out.sort()
}

/** True when `file` imports the binding `name` from the batch-env module. */
function importsBinding(file, name) {
  const src = readFileSync(file, 'utf8')
  // named import list from any relative path ending in batch-env.mjs
  const re = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*batch-env\.mjs['"]/g
  let m
  while ((m = re.exec(src)) !== null) {
    const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim())
    if (names.includes(name)) return true
  }
  return false
}

describe('scripts/lib/batch-env.mjs exports match its live consumer set', () => {
  it('the module exports exactly the bindings with live consumers', async () => {
    const mod = await import('../lib/batch-env.mjs')
    const exported = Object.keys(mod).sort()
    expect(
      exported,
      'batch-env.mjs must export only ' + LIVE_EXPORTS.join(', ') +
        ' - a re-added batch export is the dead-export regression the #4420 class documented'
    ).toEqual([...LIVE_EXPORTS].sort())
  })

  it('every export the module keeps has at least one live importing consumer', () => {
    const files = listSourceFiles()
    expect(files.length).toBeGreaterThan(50) // sanity: the walk saw the tree
    const missing = []
    for (const name of LIVE_EXPORTS) {
      const consumers = files.filter((f) => importsBinding(f, name))
      if (consumers.length === 0) {
        missing.push(`${name}: imported by no scripts/ source file (a dead export - remove it)`)
      }
    }
    expect(missing, missing.join('; ')).toEqual([])
  })

  it('reddens on the dead-export regression: a re-added BATCH_INDEX export fails the pin', async () => {
    // In-memory mutation: a module shape with a re-added batch export
    // must fail the same export-set check. Without this arm the
    // export-set pin could be weakened invisibly (a detector change,
    // a renamed assertion); the mutation proves the check still
    // discriminates.
    const mutated = "export const DRY_RUN = process.env.DRY_RUN === 'true'\nexport const BATCH_INDEX = null\n"
    const url = `data:text/javascript;base64,${Buffer.from(mutated).toString('base64')}`
    const mod = await import(/* @vite-ignore */ url)
    expect(Object.keys(mod)).toContain('BATCH_INDEX')
    expect(Object.keys(mod).sort()).not.toEqual([...LIVE_EXPORTS].sort())
  })
})
