/**
 * Import-hygiene drift suite for the mission generator (the console-kb
 * instance of the dead-symbol class ruled on in kubestellar/docs#7792,
 * option A: dead code and dead imports stay invisible to every gate
 * until a knip-shaped detector lands; until that gate exists here, this
 * suite pins the class's found instances at their site).
 *
 * The founding instance: generate-cncf-missions.mjs imported
 * CATEGORY_TO_DIR from scripts/catalogs/cncf-projects.mjs from the
 * repository's second commit (7c36e127, where it computed the generated
 * mission's publish category) until its last consumer was removed by
 * cdce12a1 (the kc-mission-v1 template alignment, which moved generated
 * missions to per-project fixes/cncf-generated/<name>/ directories).
 * For the ten months after that removal the import sat dead - unused in
 * the module, invisible to every gate (console-kb runs no eslint, so
 * no-unused-vars never fired; jscpd compares code blocks, not imports;
 * the import-direction gate checks direction, not usage).
 *
 * A second instance surfaced while landing this suite: `isProcessed`
 * (from ./sources/search-state.mjs) sat on the same import line with the
 * same shape - exported, tested in its own module, referenced by no
 * caller. Removed in the same change; this suite is the pin.
 *
 * The rule this suite pins, derived from the source text the same way
 * the sibling drift gates read theirs (import-direction-drift,
 * assert-safe-path-drift): every named import in the generator's static
 * import statements must be referenced at least once more in the module
 * body (outside the import statements themselves).
 *
 * Pure filesystem read; no network, no subprocess, no build.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')

/** The modules this suite pins (the generator both founding instances sat in). */
const PINNED_MODULES = ['generate-cncf-missions.mjs']

/**
 * Strips every static import statement (single- or multi-line, including
 * bare side-effect imports and dynamic import() calls) from a module's
 * source, returning { imports, body }. A statement starts at a line-initial
 * `import` token and ends at the first line whose end carries the
 * `from '<specifier>'` clause (or the specifier itself for bare imports).
 */
function splitImportsAndBody(src) {
  const lines = src.split('\n')
  const importLines = new Set()
  let i = 0
  while (i < lines.length) {
    if (/^import\s/.test(lines[i])) {
      let j = i
      // consume until the statement closes on a from-clause or bare specifier
      while (j < lines.length && !/\bfrom\s+['"][^'"]+['"]\s*;?\s*$/.test(lines[j]) && !/^import\s+['"][^'"]+['"]\s*;?\s*$/.test(lines[j])) {
        j++
        if (j - i > 40) break // defensive: a real import never spans 40 lines
      }
      for (let k = i; k <= j && k < lines.length; k++) importLines.add(k)
      i = j + 1
    } else {
      i++
    }
  }
  const imports = lines.filter((_, idx) => importLines.has(idx)).join('\n')
  const body = lines.filter((_, idx) => !importLines.has(idx)).join('\n')
  return { imports, body }
}

/** Extracts every named imported symbol from the import region. */
function namedImports(importRegion) {
  const names = []
  const re = /import\s*\{([^}]*)\}\s*from/g
  let m
  while ((m = re.exec(importRegion))) {
    for (const part of m[1].split(',')) {
      const spec = part.split(/\s+as\s+/).pop().trim()
      if (spec) names.push(spec)
    }
  }
  return names
}

describe('generator import hygiene (docs#7792 class, kb instance)', () => {
  for (const mod of PINNED_MODULES) {
    describe(mod, () => {
      const src = readFileSync(join(SCRIPTS_DIR, mod), 'utf8')
      const { imports, body } = splitImportsAndBody(src)

      it('has a non-empty import region the splitter found', () => {
        expect(imports).toContain('import')
        expect(body.length).toBeGreaterThan(0)
        // the splitter must not have swallowed real code: the module's
        // entry-point guard and const declarations survive in the body
        expect(body).toContain('const')
      })

      for (const name of namedImports(imports)) {
        it(`uses imported symbol ${name} in the module body`, () => {
          const re = new RegExp(`\\b${name}\\b`)
          expect(
            re.test(body),
            `${mod} imports { ${name} } but never uses it (the dead-import shape docs#7792's ruling gates: remove the symbol from the import list, or use it)`,
          ).toBe(true)
        })
      }

      it('pins the founding instances stay fixed: CATEGORY_TO_DIR and isProcessed are not imported', () => {
        expect(namedImports(imports)).not.toContain('CATEGORY_TO_DIR')
        expect(namedImports(imports)).not.toContain('isProcessed')
      })
    })
  }
})
