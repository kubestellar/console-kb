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
 * end of a 15KB window for the last one). Helper definitions between
 * tests attach to the following block, which is conservative in the
 * right direction for this gate: a helper that spawns on behalf of a
 * test makes that test spawn-shaped, so counting it is correct, while
 * a helper never called from a test is rare in __tests__ files.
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

/** A subprocess call that runs a script or CLI, not a constant-argv helper. */
const SPAWN_CALL = /\b(?:spawnSync|execFileSync|execSync|spawn)\s*\(/
const SCRIPT_TARGET =
  /(?:process\.execPath|\[\s*(?:SCRIPT|CLI|GH)\b|(?:spawnSync|execFileSync|execSync|spawn)\s*\(\s*(?:SCRIPT|CLI|GH|gh|ghBin)\b|(?:spawnSync|execFileSync|execSync|spawn)\s*\(\s*['"](?:node|python3|bash|sh)['"])/

/** Enumeration of the mission catalog or repo tree (not .github/workflows). */
const CATALOG_ENUMERATE =
  /(?:walkJsonFiles|listCatalogFiles|computeIndex)\s*\(|readdirSync\s*\([^)]*(?:fixes|runbooks|REPO_ROOT)/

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

/** The protection forms the landed convention uses (plus the legacy one). */
const SET_CONFIG = /vi\.setConfig\s*\([^)]*testTimeout/
const OPTIONS_TIMEOUT = /\{\s*timeout\s*:\s*\d/
const TRAILING_TIMEOUT = /\},?\s*\d{4,6}\s*\)/

/**
 * Classifies one test-file source.
 *
 * @param {string} src - the full test-file source
 * @returns {{riskyTests: number, heuristics: string[], protected: boolean}}
 *   riskyTests counts the it()/test() blocks carrying a slow shape;
 *   heuristics names the shapes seen; protected is true when the file
 *   declares any recognized timeout form.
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
  const protectedForm =
    SET_CONFIG.test(src) || OPTIONS_TIMEOUT.test(src) || TRAILING_TIMEOUT.test(src)
  return { riskyTests, heuristics: [...heuristics].sort(), protected: protectedForm }
}
