/**
 * Shared helpers for the repo's static gate scripts (check-exec-sites-ledger.mjs,
 * check-issue-labels.mjs): the --strict argv parse and the non-test source-file
 * walk. Extracted when the second gate ported the first's copies verbatim and
 * the jscpd ratchet caught the clones (issue #4055); both gates now import
 * these so a third gate cannot drift from either.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Directories never walked for gate source files. */
export const GATE_SKIP_DIRS = new Set(['node_modules', '.git', 'coverage', '__tests__', 'testdata'])

/**
 * Parses a gate CLI argv: `--strict` (or STRICT=1 in the env) sets strict,
 * every other argument is positional. Returns { strict, positional }.
 */
export function parseGateArgs(argv, env = process.env) {
  const positional = []
  let strict = env.STRICT === '1'
  for (const arg of argv) {
    if (arg === '--strict') {
      strict = true
    } else {
      positional.push(arg)
    }
  }
  return { strict, positional }
}

/**
 * Collects non-test source files under root. `fileTest` decides which file
 * names count (the ledger wants .mjs/.mts only; the label gate also reads
 * .yml); the default matches the ledger's set. Returns a sorted array of
 * absolute paths.
 */
export function collectGateFiles(root, fileTest = name => /\.(mjs|mts)$/.test(name) && !/\.test\./.test(name)) {
  const out = []
  const walk = dir => {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      const full = join(dir, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (GATE_SKIP_DIRS.has(name)) continue
        walk(full)
      } else if (fileTest(name)) {
        out.push(full)
      }
    }
  }
  walk(root)
  return out.sort()
}
