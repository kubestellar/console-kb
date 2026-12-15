/**
 * Drift suite for the import-direction (layering) contract under
 * `scripts/` (issue #4248).
 *
 * The reverse-import anti-pattern: a module extracted under a
 * subdirectory of `scripts/` (`lib/`, `platform/`, `install-gen/`,
 * `scanner/`, `sources/`, `catalogs/`, …) imports from a root-level
 * `scripts/*.mjs` orchestrator or CLI — inverting the layering, because
 * extraction PRs move the *consumers* of a seam into the subdirectory
 * while leaving the seam itself in the root module. Three instances
 * landed that way and were each found by hand-reading a docstring:
 *
 *   - #3528 / fixed by #3529: `lib/cncf-github-client.mjs` imported
 *     its config from the root orchestrator;
 *   - #3544 / fixed by #3559: `platform/{synthesize,github-context}.mjs`
 *     imported config back from `generate-platform-missions.mjs`;
 *   - #4236: `lib/mission-safety-catalog-scan.mjs` imported
 *     `scanFileForSafetyIssues` from the root CLI
 *     `mission-safety-scan.mjs` (inverted in the same PR as this gate,
 *     the seam now lives in `lib/mission-safety-rules.mjs`).
 *
 * Each per-site fix bound exactly one file, and the class reproduced on
 * the next extraction because no gate checked import direction. This
 * suite is that gate.
 *
 * The rule is deliberately specifier-shaped, not intent-shaped: ANY
 * module in a subdirectory of `scripts/` that names a specifier
 * resolving to a root-level `scripts/*.mjs` fails — including re-export
 * shims like `scripts/scanner.mjs`, which are neither orchestrators nor
 * CLIs. An intent-shaped rule ("no subdirectory module may import an
 * orchestrator or CLI") would let a shim import survive its own gate
 * (the `install-gen/security-scan-check.mjs` instance from #3428 was
 * exactly that: a shim import that reads as harmless but still points
 * up the layering). Root-level modules importing down stays the allowed
 * direction; the tests' own imports (under `__tests__/`) are out of
 * scope, as are `node_modules/` and `coverage/`.
 *
 * Same static source-text walk as the sibling drift gates
 * (`assert-safe-path-drift.test.mjs`,
 * `check-exec-sites-ledger.test.mjs`): reads every non-test `.mjs`
 * under `scripts/`, parses static `import`/`export … from` and dynamic
 * `import()` specifiers with a regex, resolves relative specifiers
 * against the importing file, and keeps edges whose target lands at
 * `scripts/*.mjs` root level while the importing file sits in a
 * subdirectory. No network, no subprocess.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

const SCRIPTS_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Directories never walked for import-direction source files. */
const SKIP_DIRS = new Set(['node_modules', 'coverage', '__tests__', '.git'])

/**
 * Collects every non-test `.mjs` file under `scripts/`, repo-relative to
 * `scripts/`, in deterministic (sorted) walk order.
 */
function collectSourceFiles() {
  const out = []
  const walk = dir => {
    for (const name of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (SKIP_DIRS.has(name.name)) continue
      const full = join(dir, name.name)
      if (name.isDirectory()) walk(full)
      else if (name.name.endsWith('.mjs'))
        out.push(relative(SCRIPTS_ROOT, full).split('\\').join('/'))
    }
  }
  walk(SCRIPTS_ROOT)
  return out
}

/**
 * Extracts every module specifier this file names: static
 * `import … from '…'`, `export … from '…'`, and dynamic `import('…')`.
 * Bare specifiers (packages, `node:` builtins) are returned too and
 * filtered by the caller — keeping the extraction dumb means a new
 * specifier form that the regex still matches cannot silently slip the
 * gate.
 */
function extractSpecifiers(source) {
  const specifiers = []
  const staticRe = /(?:^|\n)\s*(?:import|export)\s[^;'"]*?from\s*['"]([^'"]+)['"]/g
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const re of [staticRe, dynamicRe]) {
    let match
    while ((match = re.exec(source))) specifiers.push(match[1])
  }
  return specifiers
}

/** True when `file` (repo-relative to `scripts/`) sits in a subdirectory. */
function isInSubdirectory(file) {
  return file.includes('/')
}

/**
 * Resolves a relative specifier against its importing file and returns
 * the path relative to `scripts/` (with `/` separators), or `null` for
 * bare specifiers (packages, `node:` builtins). A specifier that
 * escapes `scripts/` entirely resolves outside and cannot name a
 * root-level file, so it returns `null` too.
 */
function resolveSpecifier(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null
  const resolved = normalizePath(`${dirname(fromFile)}/${specifier}`)
  return resolved.startsWith('..') ? null : resolved
}

/** Collapses `.`/`..` segments of a `/`-separated path. */
function normalizePath(p) {
  const out = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/** The reverse-import edges the gate fails on, derived from source text. */
function findReverseImports() {
  const files = collectSourceFiles()
  const edges = []
  for (const file of files) {
    if (!isInSubdirectory(file)) continue
    const source = readFileSync(join(SCRIPTS_ROOT, file), 'utf8')
    for (const specifier of extractSpecifiers(source)) {
      const resolved = resolveSpecifier(file, specifier)
      // A resolved target with no separator sits at `scripts/*.mjs` root
      // level — the orchestrator/CLI layer (and the shim layer, which is
      // exactly the point: see the module header).
      if (resolved && resolved.endsWith('.mjs') && !resolved.includes('/')) {
        edges.push({ file, specifier, resolved })
      }
    }
  }
  return { files, edges }
}

describe('scripts/ import-direction drift (issue #4248)', () => {
  it('walks a non-empty source tree (the gate itself has not gone blind)', () => {
    const { files } = findReverseImports()
    // The tree carries well over a hundred non-test modules; a count in
    // the double digits means the walk found the tree, not just itself.
    expect(files.length).toBeGreaterThan(50)
    // Root-level modules and subdirectory modules both exist, so the
    // direction rule has both sides to check.
    expect(files.some(f => !isInSubdirectory(f))).toBe(true)
    expect(files.some(f => isInSubdirectory(f))).toBe(true)
  })

  it('derives reverse imports as subdirectory-to-root specifier edges', () => {
    const { edges } = findReverseImports()
    expect(edges).toEqual([])
  })

  it('fails on a subdirectory module naming a root-level specifier (gate self-check)', () => {
    // Pins the rule shape on a synthetic edge so a refactor of the walk
    // cannot turn the gate into a no-op: the specifier-shaped rule must
    // catch a shim import (`../scanner.mjs`) exactly like an orchestrator
    // import (`../mission-safety-scan.mjs`).
    const shimEdge = resolveSpecifier(
      'install-gen/security-scan-check.mjs',
      '../scanner.mjs',
    )
    expect(shimEdge).toBe('scanner.mjs')

    const orchestratorEdge = resolveSpecifier(
      'lib/mission-safety-catalog-scan.mjs',
      '../mission-safety-scan.mjs',
    )
    expect(orchestratorEdge).toBe('mission-safety-scan.mjs')

    // And the allowed direction: a root module importing down resolves
    // inside a subdirectory, never onto the root layer.
    const downEdge = resolveSpecifier(
      'mission-safety-scan.mjs',
      './lib/mission-safety-rules.mjs',
    )
    expect(downEdge).toBe('lib/mission-safety-rules.mjs')
    expect(downEdge.includes('/')).toBe(true)
  })
})
