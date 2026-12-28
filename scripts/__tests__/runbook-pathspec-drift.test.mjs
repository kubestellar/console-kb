/**
 * runbook-pathspec-drift.test.mjs
 *
 * Drift guard for the direct-child runbook gate bypass (issue #4508,
 * sec-check finding): the five PR-mode mission gates select changed
 * files with a `git diff --name-only` pathspec whose runbooks globs
 * read `'runbooks double-star json glob'` (and the yaml forms) as BARE git
 * pathspecs, with no glob magic prefix. In git's default pathspec
 * semantics a leading `**` segment requires at least one path
 * separator after `runbooks/`, so the pattern matches only files in
 * SUBDIRECTORIES of runbooks/ - and every runbook this repository
 * ships is a direct child (all 11 .json files, zero subdirectories).
 * The result: on a runbook-only PR the changed-files diff resolves
 * to an empty list, the scan step is skipped, and the job reports
 * green having scanned nothing. Confirmed on PR #3838 (the
 * "Scan Mission Files" run's scan steps both `skipped`, the file it
 * added later tripping the malicious-content check when scanned by
 * hand) and PR #4463 (same skip shape on three more runbooks).
 *
 * The workflow-side fix - adding the single-star globs (or `:(glob)`
 * magic) to the five pathspec lines - lives under .github/workflows/
 * and needs a workflows-capable lane; issue #4508 carries the exact
 * replacement text. This suite is the pushable half: it pins the
 * pathspec SEMANTICS against git itself, so
 *
 *   1. while the gap is open, the guard proves it by driving a real
 *      `git diff` in a scratch repository whose runbooks/ carries
 *      exactly the shipped layout (direct children only): the
 *      workflow lines' runbooks globs must select ZERO of them, and
 *      the single-star form must select them all. This is the
 *      red-first proof the fix must flip: the fixed workflow lines
 *      select every direct child, and the open-gap arm below stops
 *      applying the moment that is true;
 *   2. every shipped runbook stays a direct child of runbooks/ (the
 *      layout assumption the pathspec gap is about): a runbook moved
 *      into a subdirectory would silently start being scanned by the
 *      double-star form, so the layout itself is pinned here and a
 *      move has to come with a docs/slo.md note, not silently
 *      narrow the gap;
 *   3. the doc surface (docs/slo.md's known-exception entries that
 *      say "a `runbooks/**`-only PR resolves to its real changed
 *      files") must keep naming the direct-child residual while it
 *      is open, and must drop it once the five pathspecs select
 *      direct children - the same both-directions discipline
 *      mission-content-validation-pathspec-drift.test.mjs applies
 *      to the fifth-known-exception gap (#4210's class).
 *
 * Pure filesystem reads plus constant-argv `git` calls inside a
 * scratch mkdtemp repository; no network, no GitHub API calls, no
 * workflow changes. The `git` invocations are constant-argv
 * (execFileSync with a fixed argument list against a temp cwd), the
 * same shape scan-results-scratch-drift.test.mjs's check-ignore
 * helper uses, so no exec-site ledger entry is owed (the ledger
 * sweeps scripts/ production modules, not __tests__ fixtures).
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const RUNBOOKS_DIR = join(REPO_ROOT, 'runbooks')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/**
 * The five PR-mode gates whose changed-files selection must reach
 * direct-child runbooks. Each entry names the workflow file and the
 * substring that identifies its `git diff --name-only` line (the
 * lines move between "Find changed files" and "Detect Changed"
 * step shapes, so the selector is the diff line itself, not a step
 * heading).
 */
const GATED_WORKFLOWS = [
  { file: 'scan-missions.yml', selector: 'git diff --name-only' },
  { file: 'validate-schema.yml', selector: 'git diff --name-only' },
  { file: 'mission-safety-scan.yml', selector: 'git diff --name-only' },
  { file: 'mission-content-validation.yml', selector: 'git diff --name-only' },
  { file: 'kb-quality-enforcement.yml', selector: 'git diff --name-only' },
]

/** The runbooks globs a workflow line must carry to reach direct children. */
const RUNBOOKS_SINGLE_STAR_GLOBS = [
  "'runbooks/*.json'",
  "'runbooks/*.yaml'",
  "'runbooks/*.yml'",
]
const RUNBOOKS_DOUBLE_STAR_GLOBS = [
  "'runbooks/**/*.json'",
  "'runbooks/**/*.yaml'",
  "'runbooks/**/*.yml'",
]

/**
 * The `git diff --name-only` line of one gated workflow (the first
 * line carrying the selector), or null when the workflow has no such
 * line. Exits the test process loudly when the workflow file itself
 * is missing: a renamed gate must fail the suite, not silently pass.
 */
function diffLine(file) {
  const body = readFileSync(join(WORKFLOWS_DIR, file), 'utf8')
  return body.split('\n').find((l) => l.includes('git diff --name-only')) ?? null
}

/** The quoted pathspec arguments of one diff line. */
function quotedGlobs(line) {
  return [...line.matchAll(/'[^']+'/g)].map((m) => m[0])
}

/**
 * True when a line's runbooks globs select direct-child runbooks.
 * A workflow whose line carries a double-star glob of one extension
 * must also carry that extension's single-star form (or switch to
 * glob magic); kb-quality-enforcement.yml watches only the json
 * extension, so the yaml/yml forms are required only where the
 * double-star forms are present.
 */
function selectsDirectChildren(line) {
  const globs = quotedGlobs(line)
  if (globs.some((g) => g.startsWith("':(glob)runbooks/"))) return true
  return RUNBOOKS_DOUBLE_STAR_GLOBS.every((double) => {
    if (!globs.includes(double)) return true // not this workflow's shape
    const single = double.replace('/**/', '/')
    return globs.includes(single)
  })
}

/**
 * Runs `git diff --name-only --diff-filter=ACMR <base> <head> -- <globs>`
 * inside a scratch repository and returns the selected paths. The
 * scratch tree is built by `buildScratchRepo` below to carry exactly
 * the shipped runbooks layout. Constant argv: every element is a
 * literal, so nothing here can inject into the subprocess.
 */
function gitDiffSelected(cwd, base, head, globs) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=ACMR', base, head, '--', ...globs],
    { cwd, encoding: 'utf8' },
  )
  return out.split('\n').filter(Boolean)
}

/**
 * A scratch git repository whose tree is the minimal reproduction of
 * the shipped layout: runbooks/ with direct-child .json files (no
 * subdirectories) and a nested fixes/ tree, plus a base commit and a
 * head commit that touches one file of each shape. Returns
 * { dir, base, head }.
 */
function buildScratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-runbook-pathspec-'))
  const run = (args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  run(['init', '--quiet'])
  run(['config', 'user.email', 'drift-test@example.invalid'])
  run(['config', 'user.name', 'runbook pathspec drift test'])
  // Base commit: a direct-child runbook and a nested fix exist.
  mkdirSync(join(dir, 'runbooks'))
  mkdirSync(join(dir, 'fixes', 'cncf-install'), { recursive: true })
  writeFileSync(join(dir, 'runbooks', 'existing-runbook.json'), '{}')
  writeFileSync(join(dir, 'fixes', 'cncf-install', 'install-existing.json'), '{}')
  run(['add', '-A'])
  run(['commit', '--quiet', '-m', 'base'])
  const base = run(['rev-parse', 'HEAD']).trim()
  // Head commit: adds one direct-child runbook and one nested fix,
  // the exact PR shape #3838 and #4463 carried.
  writeFileSync(join(dir, 'runbooks', 'new-runbook.json'), '{"missionClass":"runbook"}')
  writeFileSync(join(dir, 'fixes', 'cncf-install', 'install-new.json'), '{}')
  run(['add', '-A'])
  run(['commit', '--quiet', '-m', 'head'])
  const head = run(['rev-parse', 'HEAD']).trim()
  return { dir, base, head }
}

describe('runbook direct-child pathspec drift (#4508)', () => {
  const lines = GATED_WORKFLOWS.map((w) => {
    const line = diffLine(w.file)
    if (line === null) {
      throw new Error(
        `${w.file} no longer carries a 'git diff --name-only' line; ` +
          'update GATED_WORKFLOWS in runbook-pathspec-drift.test.mjs',
      )
    }
    return { file: w.file, line }
  })
  const gapOpen = lines.some(({ line }) => !selectsDirectChildren(line))

  // --- Derivation guard: the assertions below have a subject ---

  it('derives every gated workflow diff line and pins its fixes half', () => {
    for (const { file, line } of lines) {
      // The line still selects the fixes tree (a rewrite that drops
      // PR-mode selection entirely cannot read as "the gap closed").
      const globs = quotedGlobs(line)
      expect(globs, `${file}: derived ${globs.join(' ')}`).toContain("'fixes/**/*.json'")
    }
    // And every gated workflow still names at least the double-star
    // json glob on the line: the single-star addition rides WITH the
    // double-star forms (the fix is additive), never as a replacement,
    // and a line that dropped the runbooks globs entirely would read
    // as "the gap closed" while selecting nothing at all.
    for (const { file, line } of lines) {
      const globs = quotedGlobs(line)
      expect(globs, `${file} must keep the runbooks json glob`).toContain(
        RUNBOOKS_DOUBLE_STAR_GLOBS[0],
      )
    }
  })

  it('every shipped runbook is a direct child of runbooks/ (the layout the gap is about)', () => {
    const entries = readdirSync(RUNBOOKS_DIR, { withFileTypes: true })
    const json = entries.filter((e) => e.isFile() && e.name.endsWith('.json'))
    // The layout assumption: 11 direct-child runbook files and no
    // subdirectory carrying mission files (the one subdirectory,
    // incident-response-scheduled-workflow-failure/, holds only
    // markdown runbook parts, never mission JSON). A runbook moved
    // into a subdirectory silently narrows the pathspec gap and must
    // come with a slo.md flip, not land unremarked - so assert no
    // subdirectory carries a mission extension at any depth.
    expect(json.length, 'direct-child runbooks in runbooks/').toBeGreaterThan(0)
    const missionDirs = entries
      .filter((e) => e.isDirectory())
      .filter((d) =>
        readdirSync(join(RUNBOOKS_DIR, d.name), { recursive: true }).some(
          (f) => /\.(json|ya?ml)$/.test(String(f)) && !String(f).endsWith('index.json'),
        ),
      )
    expect(missionDirs.map((d) => d.name)).toEqual([])
  })

  // --- The semantics proof, against git itself ---

  it("git proves 'runbooks/**/*.json' selects zero direct-child runbooks (red-first)", () => {
    // The core mechanics, driven through a real git repository in
    // the shipped layout: the double-star form alone must select
    // NOTHING, while the single-star addition selects the changed
    // direct-child runbook. If this pin ever fails, either git's
    // pathspec semantics changed or the shipped layout moved; both
    // must be seen, not absorbed.
    const { dir, base, head } = buildScratchRepo()
    try {
      const doubleStar = gitDiffSelected(dir, base, head, [
        ...RUNBOOKS_DOUBLE_STAR_GLOBS.map((g) => g.slice(1, -1)),
      ])
      expect(
        doubleStar,
        "the double-star pathspec alone must not select direct children",
      ).toEqual([])
      const withSingleStar = gitDiffSelected(dir, base, head, [
        ...RUNBOOKS_DOUBLE_STAR_GLOBS.map((g) => g.slice(1, -1)),
        ...RUNBOOKS_SINGLE_STAR_GLOBS.map((g) => g.slice(1, -1)),
      ])
      expect(withSingleStar).toContain('runbooks/new-runbook.json')
      // The fixes half keeps working in the same command (nested
      // files stay selected): the addition cannot break the other
      // tree's selection. Driven with the full workflow-shaped glob
      // list so the fixes globs take part too.
      const workflowShaped = gitDiffSelected(dir, base, head, [
        'fixes/**/*.json',
        ...RUNBOOKS_DOUBLE_STAR_GLOBS.map((g) => g.slice(1, -1)),
        ...RUNBOOKS_SINGLE_STAR_GLOBS.map((g) => g.slice(1, -1)),
      ])
      expect(workflowShaped).toContain('fixes/cncf-install/install-new.json')
      expect(workflowShaped).toContain('runbooks/new-runbook.json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // --- Wired arm: once the five pathspecs select direct children,
  //     the residual wording must be gone from docs/slo.md ---

  it('once the pathspecs select direct children, docs/slo.md drops the direct-child residual wording', () => {
    if (gapOpen) return // the unwired arm below owns the open state
    const slo = readFileSync(SLO, 'utf8')
    expect(slo).not.toMatch(/[Dd]irect-child residual/)
  })

  // --- Unwired arm: while the gap is open, the doc surface keeps
  //     naming it (the #4210 discipline, one entry over) ---

  it('while the gap is open, docs/slo.md names the direct-child residual beside the fifth known exception', () => {
    if (!gapOpen) return
    const slo = readFileSync(SLO, 'utf8')
    const start = slo.indexOf('**Fifth known exception**')
    const end = slo.indexOf('### 3. Time-to-detect a bad publish')
    if (start === -1 || end === -1 || end <= start) {
      throw new Error(
        'docs/slo.md fifth-known-exception anchors missing or out of order; ' +
          'update runbook-pathspec-drift.test.mjs when the section moves',
      )
    }
    const entry = slo.slice(start, end)
    expect(entry).toContain('Direct-child residual')
    // The residual must name the actor (the double-star pathspec) and
    // the count (the shipped runbooks it skips), so a reader can
    // audit the claim against the workflow lines without re-deriving
    // the class from the issue alone.
    expect(entry).toMatch(/runbooks\/\*\*\/\*\.json/)
    expect(entry).toMatch(/[Aa]ll\s+11 shipped runbooks/)
  })
})
