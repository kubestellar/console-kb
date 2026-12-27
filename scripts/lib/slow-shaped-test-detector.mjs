/**
 * Pure detector for the slow-shaped-test timeout gate (issue #4328's
 * accepted Option A: the maintainer ruling on the gate proposal,
 * 2026-12-18 - "accept the gate as specified (drift test + exemption
 * ledger)").
 *
 * A "slow-shaped" test is one whose per-test wall cost can approach or
 * exceed vitest's 5000ms default testTimeout on a loaded runner: a
 * subprocess spawn inside the test body, a module-graph re-import
 * (vi.resetModules() + dynamic import), or an enumeration of the real
 * mission catalog (fixes/, runbooks/) or repository tree. The class's
 * prior instances (#3156/#3851/#3903, #3387, #4191, #4316, #4326 in
 * this repository; docs#8003/#8004/#8007 in kubestellar/docs) each
 * flaked a required check on a loaded runner before a per-site timeout
 * landed - and #4316 shipped in the same PR as its twin's fix and
 * still kept the 5s default, which is the recurrence shape a review-
 * time gate exists to catch.
 *
 * What the detector recognizes as protection:
 *   - vi.setConfig({ testTimeout: ... }) anywhere in the file
 *   - a { timeout: <number> } options object (describe or it level)
 *   - a legacy trailing-number timeout: it('...', fn, 30000)
 *
 * What it deliberately does NOT treat as slow-shaped:
 *   - single readFileSync pins (doc-drift shape: sub-100ms per test)
 *   - readdirSync of .github/workflows (28 files: sub-ms)
 *   - spawn calls that only run git/jq helpers against constant argv
 *     (the doc-cited-paths gate's git ls-files, sub-100ms)
 *   - beforeAll/afterAll hook timeouts (they do not protect it()s)
 *
 * Hook shapes (issue #4498) are classified separately: a slow-shaped
 * beforeAll/beforeEach runs under vitest's 10s default hookTimeout,
 * which no describe-level { timeout } raises, so hookProtected demands
 * the hook's own form (per-hook trailing number or config hookTimeout)
 * rather than accepting the file's it()-level protection.
 *
 * The heuristic can over-ask (an honestly sub-second flagged file adds
 * one options object or one ledger line); the failure mode it prevents
 * is a nondeterministic red required check. The exemption ledger is
 * the escape hatch for files reviewed as genuinely sub-second.
 *
 * Pure functions: string in, classification out. The drift suite in
 * scripts/__tests__/slow-shaped-test-timeout-drift.test.mjs drives
 * this detector against the real tree and pins its behavior against
 * synthetic sources (the same seam shape patrol-mode-registry-drift
 * and doc-cited-paths-drift use).
 */

/**
 * Splits a test-file source into the bodies of its it()/test() calls,
 * best-effort: each block runs from one it( token to the next (or the
 * end of a 15KB window for the last one). Helper definitions BETWEEN
 * two it() tokens attach to the preceding block's span, which is
 * conservative in the right direction for this gate: a helper that
 * spawns on behalf of a test makes that test spawn-shaped, so counting
 * it is correct, while a helper never called from a test is rare in
 * __tests__ files.
 *
 * One span the block walk can never cover (issue #4492): a helper
 * defined BEFORE the first it( token - or between a describe( and that
 * describe's first it() - sits outside every [it_i, it_i+1) block, so
 * it lands in NO block at all (the doc comment's old "attach to the
 * following block" claim was wrong there: there is no earlier block to
 * attach to and the following block starts at its own it( token).
 * uncoveredRegions() below walks exactly that remainder file-level.
 *
 * @param {string} src - the full test-file source
 * @returns {string[]} the per-test source blocks
 */
export function testBlocks (src) {
  const blocks = []
  const re = /\b(?:it|test)\s*\(/g
  let m
  while ((m = re.exec(src))) {
    const start = m.index
    const next = src.slice(start + 1).search(/\b(?:it|test)\s*\(/)
    const end = next === -1 ? Math.min(start + 15000, src.length) : start + 1 + next
    blocks.push(src.slice(start, end))
  }
  return blocks
}

/**
 * The regions of a test-file source no it()/test() block covers: the
 * preamble before the first it( token, plus any tail after the last
 * block (a 15KB cap on the last block can leave one, and a file whose
 * only slow shape sits in a trailing helper has one too). A helper
 * defined here - before the first it(, the mission-safety-catalog-
 * scan-cli runScan() shape (#4492) - is invisible to the per-block
 * walk, so the file-level heuristics must see this region.
 *
 * @param {string} src - the full test-file source
 * @returns {string[]} the uncovered source regions
 */
export function uncoveredRegions (src) {
  const re = /\b(?:it|test)\s*\(/g
  const first = re.exec(src)
  if (!first) return [src]
  const regions = [src.slice(0, first.index)]
  // Replay the walk to find where the last block ends: the same cap and
  // same next-token rule testBlocks uses, so the tail computed here is
  // exactly the text testBlocks never returned.
  re.lastIndex = 0
  let m
  let lastStart = first.index
  while ((m = re.exec(src))) {
    lastStart = m.index
    const next = src.slice(m.index + 1).search(/\b(?:it|test)\s*\(/)
    if (next !== -1) re.lastIndex = m.index + 1 + next
  }
  const next = src.slice(lastStart + 1).search(/\b(?:it|test)\s*\(/)
  const lastEnd = next === -1 ? Math.min(lastStart + 15000, src.length) : lastStart + 1 + next
  if (lastEnd < src.length) regions.push(src.slice(lastEnd))
  return regions
}

/** A subprocess call that runs a script or CLI, not a constant-argv helper. */
const SPAWN_CALL = /\b(?:spawnSync|execFileSync|execSync|spawn)\s*\(/
const SCRIPT_TARGET =
  /(?:process\.execPath|\[\s*(?:SCRIPT|CLI|GH)\b|(?:spawnSync|execFileSync|execSync|spawn)\s*\(\s*(?:SCRIPT|CLI|GH|gh|ghBin)\b|(?:spawnSync|execFileSync|execSync|spawn)\s*\(\s*['"](?:node|python3|bash|sh)['"])/

/** Enumeration of the mission catalog or repo tree (not .github/workflows). */
const CATALOG_ENUMERATE =
  /(?:walkJsonFiles|listCatalogFiles|computeIndex)\s*\(|readdirSync\s*\([^)]*(?:fixes|runbooks|REPO_ROOT)/

/**
 * The indirect catalog-walk shape (#4492): a readdirSync whose argument
 * is an identifier (walk(FIXES_DIR) passes the const, not the literal),
 * so the literal-only CATALOG_ENUMERATE misses it. The cost is the walk,
 * not the literal, so the argument must resolve to a catalog root:
 *
 *   - a const whose initializer names the fixes/ or runbooks/ catalog
 *     (`const RUNBOOKS_DIR = join(__dirname, '..', '..', 'runbooks')`),
 *     including a REPO_ROOT-derived whole-tree root - but NOT the
 *     .github/workflows dir the gate deliberately ignores, whose consts
 *     are also REPO_ROOT-derived (`join(REPO_ROOT, '.github',
 *     'workflows')`), so the workflows path must be excluded by name;
 *   - or a self-recursive walk helper (readdirSync over its own
 *     parameter, the helper calling itself on each sub-path) whose root
 *     call passes a catalog const - the fixes-sleep-ratchet
 *     missionFiles() shape.
 *
 * A bare readdirSync(identifier) whose region merely MENTIONS a catalog
 * root elsewhere must not fire: every doc-drift suite readdirSyncs
 * WORKFLOWS_DIR while defining REPO_ROOT and a runbooks-derived path
 * const beside it, and none of those walks the catalog.
 */
function indirectCatalogWalk (region) {
  // Resolve an identifier to its single-line const initializer, or null.
  const constInit = (name) => {
    const m = region.match(new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*([^\\n;]+)`))
    return m ? m[1] : null
  }
  const idReaddir = /readdirSync\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g
  let m
  while ((m = idReaddir.exec(region))) {
    const name = m[1]
    // REPO_ROOT itself is the whole-tree walk CATALOG_ENUMERATE already
    // catches inside the call parens; anything else resolves through
    // its const initializer.
    if (name === 'REPO_ROOT') continue
    const init = constInit(name)
    if (!init) continue
    if (/['"](?:fixes|runbooks)['"]/.test(init)) return true
    if (/REPO_ROOT/.test(init) && !/\.github|workflows/.test(init)) return true
  }
  // The self-recursive walk helper: `function walk(dir)` or
  // `const walk = (dir) =>` whose body readdirSyncs its own parameter
  // and calls itself on a sub-path, with a root call passing a const
  // that resolves to a catalog dir. A readdirSync over any OTHER
  // identifier (WORKFLOWS_DIR at a helper's top level) does not match
  // the parameter, so the doc-drift suites stay unflagged.
  const fnRe =
    /(?:function\s+([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)|const\s+([A-Za-z_$][\w$]*)\s*=\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>)/g
  let f
  while ((f = fnRe.exec(region))) {
    const fnName = f[1] || f[3]
    const param = f[2] || f[4]
    const body = region.slice(f.index, f.index + 800)
    if (!new RegExp(`readdirSync\\s*\\(\\s*${param}\\s*\\)`).test(body)) continue
    if (!new RegExp(`\\b${fnName}\\s*\\(`).test(body)) continue
    // The helper recurses; its root call's argument must resolve to a
    // catalog dir for the walk to be catalog-shaped.
    const calls = region.match(new RegExp(`\\b${fnName}\\s*\\(\\s*[A-Za-z_$][\\w$]*\\s*\\)`, 'g')) || []
    for (const call of calls) {
      const arg = call.match(/\(\s*([A-Za-z_$][\w$]*)\s*\)/)[1]
      if (arg === param) continue
      const init = constInit(arg)
      if (init && /['"](?:fixes|runbooks)['"]/.test(init)) return true
    }
  }
  return false
}

/** A module-graph re-evaluation inside the test's reach. */
const REIMPORT = /vi\.resetModules\s*\(\s*\)/

/**
 * The in-process CLI drivers whose main() walks the real mission
 * catalog: driving any of them inside an it() body performs the whole
 * real-tree walk (listCatalogFiles/computeIndex + the scan passes over
 * ~1,750 files), the same cost the catalog-walk heuristic exists to
 * flag. The walk is inside the driven module, not the it() body, so
 * the per-block heuristics cannot see it (issue #4340's blind shape
 * 2: mission-safety-catalog-scan-main.test.mjs read as unshaped while
 * its main() path measured 25-31s on a loaded box).
 */
const CLI_DRIVER_IMPORT =
  /import\s*\(\s*['"]\.\.\/(?:mission-safety-catalog-scan|build-index|validate-schema|scan-pr)\.mjs['"]\s*\)/

/**
 * The hook shape (issue #4498). A beforeAll/beforeEach hook whose body
 * performs a slow shape runs under vitest's DEFAULT hookTimeout (10s),
 * a ceiling the describe-level `{ timeout }` option does NOT raise:
 * verified empirically on vitest 5.1.2, a describe carrying
 * `{ timeout: 50 }` whose beforeAll sleeps 250ms passes under the
 * default, while `beforeAll(fn, 50)` throws HookTimeoutError at 50ms.
 * The per-block and file-level walks above already mark such a FILE
 * slow-shaped, but the file then reads `protected` through ANY
 * recognized timeout form anywhere in it - including a sibling
 * describe's `{ timeout: 30_000 }`, which protects nothing about the
 * hook. runbook-catalog-invariants' race-discriminator beforeAll held
 * the whole computeIndex() walk (7.2-7.6s quiet, 14.9s loaded - the
 * #4340 measurement of this same hook) behind its sibling describe's
 * 30s option and timed out at the 10s hookTimeout in a full-suite run
 * while the gate read the file protected. Only the per-hook trailing
 * number (beforeAll(fn, 30000), the form mission-executor-execute-
 * mission.test.mjs already carries) or a config-level hookTimeout
 * covers a hook.
 *
 * Deliberately NOT slow-hook shaped:
 *   - a bare `vi.resetModules()` in a hook (lib-platform-llm-config,
 *     score-and-merge-mission-prs-main-inprocess): it clears the
 *     module registry synchronously; the expensive re-import lands in
 *     the it() body's `await import(...)`, which the per-block walk
 *     already flags;
 *   - awaited fixture I/O (mkdir/writeFile/rm in the build-index
 *     suites): sub-100ms tmpdir writes, the exact fixture class the
 *     issue's own audit names as staying outside this gate;
 *   - an awaited import of a NON-driver module (the mocked-module
 *     pattern): the module graph is already warm from the static
 *     import at file top, so the await is a registry lookup.
 *
 * Index of the character closing the bracket that opens at openIdx
 * (parens by default), or the last index scanned when the cap or the
 * end of source is hit first - a fixture string with unbalanced
 * brackets (build-index's `'not: valid: json: {{{}}}'`) must not let
 * the walk swallow the code that follows it. Shared by the hook and
 * helper body walks below.
 */
function balancedClose (src, openIdx, cap = 4000, open = '(', close = ')') {
  let depth = 0
  let i = openIdx
  for (; i < src.length && i < openIdx + cap; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return i - 1
}

/**
 * Slices each beforeAll/beforeEach call's body out of the source with
 * a balanced-paren scan capped at 4000 chars (a fixture string with
 * unbalanced parens - build-index's `'not: valid: json: {{{}}}'` -
 * would otherwise swallow the it() bodies that FOLLOW the hook and
 * flag their shapes as the hook's).
 *
 * @param {string} src - the full test-file source
 * @returns {string[]} the sliced hook-call texts
 */
export function hookBodies (src) {
  const bodies = []
  const re = /\b(?:beforeAll|beforeEach)\s*\(/g
  let m
  while ((m = re.exec(src))) {
    const end = balancedClose(src, m.index + m[0].length - 1)
    bodies.push(src.slice(m.index, end + 1))
  }
  return bodies
}

/**
 * True when a beforeAll/beforeEach hook performs a slow shape itself
 * or awaits a module-scope helper that does. Direct shapes: a catalog
 * enumeration, a script spawn, or an awaited import of one of the
 * CLI_DRIVER_IMPORT drivers inside the hook body. Helper shapes: the
 * hook awaits an async helper whose body pairs vi.resetModules() with
 * a dynamic import, enumerates the catalog, spawns a script, or
 * awaits a driver import - runbook-catalog-invariants' classifyOrphans
 * shape, where the hook reads as two cheap awaits while the helper it
 * calls holds the resetModules + computeIndex() walk. A helper body is
 * sliced with the paren/brace walk in helperBodies() below, never a
 * fixed window: a window would swallow the it() bodies after the
 * helper and flag their shapes as the helper's.
 */
function slowShapedHook (src) {
  const helpers = helperBodies(src)
  const awaited = (body) =>
    [...body.matchAll(/\bawait\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1])
  for (const body of hookBodies(src)) {
    if (CATALOG_ENUMERATE.test(body)) return true
    if (SPAWN_CALL.test(body) && SCRIPT_TARGET.test(body)) return true
    if (CLI_DRIVER_IMPORT.test(body)) return true
    for (const name of awaited(body)) {
      const helper = helpers.get(name)
      if (!helper) continue
      if (REIMPORT.test(helper) && DYNAMIC_IMPORT.test(helper)) return true
      if (CATALOG_ENUMERATE.test(helper)) return true
      if (SPAWN_CALL.test(helper) && SCRIPT_TARGET.test(helper)) return true
      if (CLI_DRIVER_IMPORT.test(helper)) return true
    }
  }
  return false
}

/**
 * The module-scope async helper definitions of a test file, sliced to
 * their full bodies: `async function name(...) {...}` (parens balanced
 * to the declaration's close, then braces balanced to the body's
 * close) and `const name = async (...) => {...}`. The brace walk is
 * capped at 20KB so a pathological fixture string cannot run away; a
 * helper larger than that is slow-shaped for every other reason.
 *
 * @param {string} src - the full test-file source
 * @returns {Map<string, string>} helper name to helper body text
 */
function helperBodies (src) {
  const helpers = new Map()
  const declRe =
    /(?:async\s+function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\()/g
  let m
  while ((m = declRe.exec(src))) {
    const name = m[1] || m[2]
    if (helpers.has(name)) continue
    const declEnd = balancedClose(src, m.index + m[0].length - 1)
    const bodyStart = src.indexOf('{', declEnd)
    if (bodyStart === -1) continue
    const bodyEnd = balancedClose(src, bodyStart, 20000, '{', '}')
    helpers.set(name, src.slice(m.index, bodyEnd + 1))
  }
  return helpers
}

/** Any dynamic import() call, for pairing with REIMPORT in helpers. */
const DYNAMIC_IMPORT = /import\s*\(\s*['"]/

/**
 * The hook's own protection forms (issue #4498): the per-hook trailing
 * number (beforeAll(fn, 30000)) or a config-level hookTimeout - the
 * only forms that raise a hook's 10s default ceiling. A describe-level
 * `{ timeout }` option does not apply to hooks (see hookBodies), so it
 * never counts here.
 */
const HOOK_TRAILING_TIMEOUT =
  /(?:beforeAll|beforeEach)\s*\([\s\S]{0,4000}?\}\s*,\s*\d[\d_]{3,5}\s*\)/
const CONFIG_HOOK_TIMEOUT = /hookTimeout/

/** The protection forms the landed convention uses (plus the legacy one). */
const SET_CONFIG = /vi\.setConfig\s*\([^)]*testTimeout/
const OPTIONS_TIMEOUT = /\{\s*timeout\s*:\s*\d/
// The trailing-number form's digit run must accept the numeric
// separator (the #4457 folded finding): HOOK_TRAILING_TIMEOUT above already reads
// 30_000 correctly (\d[\d_]{3,5}), but this file-scoped regex was
// left on the plain digit run (\d{4,6}), so a file protected ONLY as
// it('x', fn, 30_000) read unprotected - the hook arm and the it arm
// disagreed about the same spelling of the same form.
const TRAILING_TIMEOUT = /\},?\s*\d[\d_]{3,5}\s*\)/

/**
 * Classifies one test-file source.
 *
 * @param {string} src - the full test-file source
 * @returns {{riskyTests: number, heuristics: string[], protected: boolean,
 *   hookProtected: boolean}}
 *   riskyTests counts the it()/test() blocks carrying a slow shape;
 *   heuristics names the shapes seen; protected is true when the file
 *   declares any recognized timeout form; hookProtected (issue #4498)
 *   is true when a slow-shaped beforeAll/beforeEach hook carries its
 *   own protection (per-hook trailing timeout or config hookTimeout)
 *   - a form the file-wide `protected` cannot substitute for, because
 *   a describe-level `{ timeout }` never applies to hooks.
 */
export function classifyTestFile (src) {
  const blocks = testBlocks(src)
  const heuristics = new Set()
  let riskyTests = 0
  for (const b of blocks) {
    let hit = false
    if (SPAWN_CALL.test(b) && SCRIPT_TARGET.test(b)) {
      heuristics.add('spawn-script')
      hit = true
    }
    if (CATALOG_ENUMERATE.test(b)) {
      heuristics.add('catalog-walk')
      hit = true
    }
    if (REIMPORT.test(b)) {
      heuristics.add('module-reimport')
      hit = true
    }
    if (hit) riskyTests++
  }
  // File-level slow shapes (issue #4340): two shapes the gate was filed
  // against escape the per-block walk because their cost trigger sits
  // OUTSIDE an it() body. A vi.resetModules() anywhere in the file
  // re-evaluates whatever the file later imports, wherever the call
  // itself lives (blind shape 1: runbook-catalog-invariants' module-
  // scope classifyOrphans helper held the whole re-import + computeIndex
  // walk between it() blocks and read as unshaped); and dynamically
  // importing one of the CLI_DRIVER_IMPORT modules drives that CLI's
  // main()/walk in-process, so the real-tree enumeration runs inside
  // the it() body without any enumerate token appearing there. Both
  // mark the FILE as carrying the shape, so the gate asks for its
  // timeout or ledger entry the same way the per-block shapes do.
  if (REIMPORT.test(src) && !heuristics.has('module-reimport')) {
    heuristics.add('module-reimport')
  }
  if (CLI_DRIVER_IMPORT.test(src)) {
    heuristics.add('catalog-walk')
  }
  // The uncovered regions (issue #4492): a helper defined before the
  // first it( token - the runScan() spawn shape and the missionFiles()
  // recursive walk, both of which timed out at 5000ms in the same
  // full-suite run while the detector read the files unshaped - sits in
  // NO block, so the per-block walk above cannot see it. Run the same
  // spawn/catalog heuristics over the preamble and any post-block tail;
  // the indirect-walk arm (a readdirSync over an identifier inside a
  // helper that also references a catalog-derived const) needs the
  // region's whole text, since the const reference and the call rarely
  // sit on the same line.
  for (const region of uncoveredRegions(src)) {
    if (SPAWN_CALL.test(region) && SCRIPT_TARGET.test(region)) {
      heuristics.add('spawn-script')
    }
    if (CATALOG_ENUMERATE.test(region)) {
      heuristics.add('catalog-walk')
    }
    if (indirectCatalogWalk(region)) {
      heuristics.add('catalog-walk')
    }
  }
  const protectedForm =
    SET_CONFIG.test(src) || OPTIONS_TIMEOUT.test(src) || TRAILING_TIMEOUT.test(src)
  // The hook shape (issue #4498): a slow-shaped beforeAll/beforeEach
  // needs its OWN protection, because no it()-level or describe-level
  // form raises the 10s hookTimeout it runs under. hookProtected is
  // true when no hook carries a slow shape, or when the file declares
  // a per-hook trailing timeout or a config-level hookTimeout.
  const hookShaped = slowShapedHook(src)
  const hookProtected = !hookShaped ||
    HOOK_TRAILING_TIMEOUT.test(src) ||
    CONFIG_HOOK_TIMEOUT.test(src)
  if (hookShaped) {
    heuristics.add('slow-hook')
  }
  return {
    riskyTests,
    heuristics: [...heuristics].sort(),
    protected: protectedForm,
    hookProtected,
  }
}
