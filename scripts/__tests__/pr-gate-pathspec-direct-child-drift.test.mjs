/**
 * pr-gate-pathspec-direct-child-drift.test.mjs
 *
 * Direct-child selection guard for the five PR-mode mission gates'
 * "git diff" pathspecs (issue #4508, the sec-check lane's finding;
 * this suite is its repo-side pushable half).
 *
 * The class: every one of the five PR-mode mission gates selects its
 * changed files with a "git diff --name-only ... -- <pathspec>" line
 * whose runbooks globs are spelled with a double-star segment, e.g.
 * "runbooks" slash star-star slash star dot json (same for yaml and
 * yml). In git's default pathspec semantics - no ":(glob)" magic -
 * a leading double-star segment requires at least one path
 * separator after "runbooks" + slash, so the glob means "a file in a
 * SUBDIRECTORY of runbooks", and every shipped runbook mission file
 * is a DIRECT child of "runbooks" (11 files, zero mission-file
 * subdirectories; the incident-response directory holds only .md
 * docs). A PR that changes only direct-child runbooks therefore
 * resolves the gate's file list to empty, the scan step is skipped,
 * and the job reports green having scanned nothing - the same
 * false-green shape the four "known exception" gaps in
 * docs/slo.md section 2 documented, one layer deeper: those gaps
 * omitted runbooks entirely from the pathspec, this one names it in
 * a form git never matches against the real files.
 *
 * Live confirmation (#4508): merged PR #4463 (2026-12-25) touched
 * three direct-child runbook mission files, and its
 * "Find changed files (PR only)" step resolved count=0 - reproduced
 * locally on the exact SHAs: the pathspec selects zero of the four
 * changed files. The gates' green conclusions on that PR certified
 * content no gate read.
 *
 * Source of truth is the workflow YAML itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-derived inventory gates,
 * the same derivation contract mission-content-validation-pathspec-
 * drift.test.mjs uses for the fifth-exception claim): each gate's
 * pathspec globs are derived from its workflow file at test time,
 * never from a hand-maintained copy, and each gate's selection is
 * then exercised against a real temp git repository holding a
 * direct-child runbook - not against a hand-copied glob list, so a
 * rewrite that swaps glob forms is judged by what git actually
 * selects, the property the bypass lives in.
 *
 * Both directions are pinned:
 *
 *   - while a gate's pathspec does not select a direct-child runbook,
 *     docs/slo.md's second-section entry for that gate must carry
 *     its direct-child residual wording (the #4508 finding), so the
 *     docs cannot claim a coverage the pathspec does not deliver;
 *   - once the pathspec selects direct children, the residual wording
 *     must be gone, so the workflow-half fix cannot land without its
 *     doc flip in the same PR (the discipline the #3756 instance
 *     lacked, three weeks of stale open-gap wording).
 *
 * Pure filesystem reads plus temp git repositories: no network, no
 * GitHub API calls, no workflow changes (the pathspec fix itself
 * needs a workflows-capable lane; this suite is what makes the doc
 * flip and the fix ride together).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/**
 * The five PR-mode mission gates #4508 names, each with the step
 * heading that owns its `git diff --name-only` selection line. The
 * heading is the derivation anchor: a renamed step must fail the
 * derivation guard loudly (below), not let the assertions pass
 * vacuously on a workflow the suite silently stopped reading.
 */
const GATES = [
  {
    name: 'Scan Mission Files',
    file: 'scan-missions.yml',
    stepHeading: '- name: Find changed files (PR only)',
    sloEntry: 'Dormant-false-error surface (tracked, not an exception)',
  },
  {
    name: 'Validate Mission Schema',
    file: 'validate-schema.yml',
    stepHeading: '- name: Find changed files (PR only)',
    sloEntry: 'Third known exception',
  },
  {
    name: 'Mission Safety Scan',
    file: 'mission-safety-scan.yml',
    stepHeading: '- name: Detect changed mission files',
    sloEntry: 'Second known exception',
  },
  {
    name: 'Mission Content Validation',
    file: 'mission-content-validation.yml',
    stepHeading: '- name: Validate mission content',
    sloEntry: 'Fifth known exception',
  },
  {
    name: 'KB Quality Enforcement',
    file: 'kb-quality-enforcement.yml',
    stepHeading: '- name: Detect Changed KB Entries',
    sloEntry: 'Fourth known exception',
  },
]

/**
 * Derives a gate's `git diff --name-only` selection line from its
 * workflow YAML: the single line under the step heading that carries
 * `git diff --name-only`. Exits the test process loudly when the
 * step or its selection line moves (the derivation guard contract
 * the sibling suites use): a moved line must fail the suite, not let
 * the selection assertions below pass vacuously.
 */
function gateSelectionLine(gate) {
  const body = readFileSync(join(WORKFLOWS_DIR, gate.file), 'utf-8')
  const stepIndex = body.indexOf(gate.stepHeading)
  if (stepIndex === -1) {
    throw new Error(
      `${gate.file} no longer carries a "${gate.stepHeading}" step; ` +
        `update GATES in pr-gate-pathspec-direct-child-drift.test.mjs`,
    )
  }
  // The step's run block is bounded by the next top-level step or
  // job key at the same (six-space) indent.
  const rest = body.slice(stepIndex)
  const nextStep = rest.slice(1).search(/\n      (- name:|uses:|[a-zA-Z]+:)/)
  const stepBlock = nextStep === -1 ? rest : rest.slice(0, nextStep + 1)
  const selectionLine = stepBlock
    .split('\n')
    .find((l) => l.includes('git diff --name-only'))
  if (!selectionLine) {
    throw new Error(
      `the "${gate.stepHeading.trim()}" step in ${gate.file} no longer ` +
        `carries a \`git diff --name-only\` line; update GATES in ` +
        `pr-gate-pathspec-direct-child-drift.test.mjs`,
    )
  }
  return selectionLine
}

/** The selection line's quoted pathspec arguments. */
function gatePathspecGlobs(gate) {
  return [...gateSelectionLine(gate).matchAll(/'[^']+'/g)].map((m) => m[0])
}

/**
 * Runs the gate's REAL selection command against a real temp git
 * repository holding one direct-child runbook file, and returns the
 * files git actually selected. This is the property the bypass lives
 * in - not the glob spelling, but what the spelling selects - so the
 * assertion cannot be satisfied by a cosmetically different glob that
 * still selects nothing.
 *
 * The temp repo holds exactly the shape the shipped tree holds:
 * `runbooks/foo.json` (direct child), `runbooks/sub/nested.json`
 * (nested child) and `fixes/cat/file.json` (a fixes mission), so the
 * measurement distinguishes direct-child blindness from a pathspec
 * that selects nothing at all.
 */
function measureGateSelection(gate) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-gate-pathspec-'))
  try {
    const git = (args) =>
      spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
    git(['init', '--quiet'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'test'])
    writeFileSync(join(dir, 'seed.txt'), 'seed\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'seed'])
    // The base commit: one direct-child runbook, one nested runbook,
    // one fixes mission - real files at the real tree paths, the same
    // shape the shipped tree holds (a pathspec selects file NAMES, so
    // placeholder text files would measure nothing).
    mkdirSync(join(dir, 'runbooks'), { recursive: true })
    mkdirSync(join(dir, 'runbooks', 'sub'), { recursive: true })
    mkdirSync(join(dir, 'fixes', 'cat'), { recursive: true })
    writeFileSync(join(dir, 'runbooks', 'foo.json'), '{}\n')
    writeFileSync(join(dir, 'runbooks', 'sub', 'nested.json'), '{}\n')
    writeFileSync(join(dir, 'fixes', 'cat', 'file.json'), '{}\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'files'])
    // The PR head: touch all three, plus a file no pathspec watches.
    writeFileSync(join(dir, 'runbooks', 'foo.json'), '{"touched":1}\n')
    writeFileSync(join(dir, 'runbooks', 'sub', 'nested.json'), '{"touched":1}\n')
    writeFileSync(join(dir, 'fixes', 'cat', 'file.json'), '{"touched":1}\n')
    writeFileSync(join(dir, 'docs-readme.md'), 'docs readme\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'head'])

    // Rebuild the gate's selection command verbatim: the same git
    // invocation the workflow runs, with only the workflow's ${{ ... }}
    // expression contexts and the output redirection replaced by
    // harness equivalents. The pathspec arguments are taken from the
    // derived line, never hand-copied.
    const line = gateSelectionLine(gate)
    const globs = [...line.matchAll(/'[^']+'/g)].map((m) => m[0])
    // Strip the harness-irrelevant wrappers so the selection command
    // itself runs verbatim: drop a leading command-substitution or
    // assignment wrapper (FILES=$( ... )), then stop the command at
    // the first redirect or fallback boundary (a trailing
    // "2>/dev/null || find ..." arm reads the tree, not the diff).
    let command = line.trim().replace(/^FILES=\$\(/, '').replace(/\)$/, '')
    const redirect = command.search(/\s(2>|>|\|\|)/)
    if (redirect !== -1) command = command.slice(0, redirect)
    // The workflow's two expression contexts: the PR base SHA and the
    // PR head SHA. The temp repo's equivalents are the two commits
    // the harness made. The pathspec itself is untouched.
    command = command
      .replace(/\$\{\{[^}]*github\.event\.pull_request\.base\.sha[^}]*\}\}/g, 'HEAD~1')
      .replace(/\$\{\{[^}]*github\.sha[^}]*\}\}/g, 'HEAD')
    const result = spawnSync('sh', ['-c', command], {
      cwd: dir,
      encoding: 'utf8',
    })
    if (result.status !== 0) {
      throw new Error(
        `gate selection command failed for ${gate.file}: ${result.stderr}`,
      )
    }
    // Some gates select with -z (NUL-delimited, #3280) and others with
    // newline output; split on both so either form parses.
    const selected = result.stdout
      .split(/\u0000|\n/)
      .filter((l) => l.length > 0)
      .sort()
    return { selected, globs }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The gate's docs/slo.md section-2 entry slice (bounded by the next bold entry or the section end). */
function sloEntrySlice(slo, entryName) {
  const start = slo.indexOf(`**${entryName}**`)
  if (start === -1) {
    throw new Error(
      `docs/slo.md no longer carries a "**${entryName}**" entry; ` +
        `update GATES in pr-gate-pathspec-direct-child-drift.test.mjs`,
    )
  }
  // Bound the slice at the next bolded entry opener of the same
  // class (the section's entries all open with **X known exception**
  // or a **Surface**-style label), skipping this suite's own
  // **Direct-child residual** label so the residual sentence stays
  // inside the entry it belongs to - a sibling entry's clause cannot
  // satisfy or trip this entry's assertions (the #4096 collision
  // class the canary-summary wiring suite documents).
  const rest = slo.slice(start + 1)
  const nextEntry = rest.search(/\n  \*\*(?!Direct-child residual)[A-Z]/)
  return nextEntry === -1 ? slo.slice(start) : slo.slice(start, start + 1 + nextEntry)
}

describe(
  'PR-mode mission gate pathspec direct-child selection (#4508)',
  { timeout: 30_000 },
  () => {
  const slo = readFileSync(SLO, 'utf-8')

  // --- Derivation guard: the assertions below have a subject ---

  it('derives all five gates\' selection lines from the workflow YAML (the guard has a subject)', () => {
    for (const gate of GATES) {
      const line = gateSelectionLine(gate)
      // Each gate's selection still names both trees in some form:
      // a rewrite that drops PR-mode selection entirely must fail
      // here, not read as "the gap closed" (an empty pathspec gates
      // nothing for either tree - a WORSE state the residual wording
      // would then hide).
      expect(line, `${gate.file}: ${line}`).toContain('git diff --name-only')
      const globs = gatePathspecGlobs(gate)
      expect(globs.join(' '), `${gate.file}`).toContain("'fixes/**/*.json'")
      expect(globs.join(' '), `${gate.file}`).toContain("'runbooks/**/*.json'")
    }
  })

  // --- The selection measurement: what git actually selects ---

  for (const gate of GATES) {
    describe(`the ${gate.name} gate`, () => {
      const { selected, globs } = measureGateSelection(gate)
      const selectsDirectChild = selected.includes('runbooks/foo.json')

      it('derives its pathspec from the workflow file, not a copy', () => {
        // The measured command carried the derived globs; pin the
        // derivation ran on this gate's own file.
        expect(globs.length).toBeGreaterThan(0)
        expect(gateSelectionLine(gate)).toContain("'runbooks/**/*.json'")
      })

      // --- Unwired arm: while the pathspec does not select a
      //     direct-child runbook, the gate's slo.md entry keeps its
      //     residual wording ---

      it('while direct-child runbooks are not selected, its slo.md entry carries the residual wording', () => {
        if (selectsDirectChild) return // the flip arm below owns the closed state
        const entry = sloEntrySlice(slo, gate.sloEntry)
        // The load-bearing claim, anchored to this entry's own
        // subject: the pathspec names runbooks/** in a form that
        // does not select the shipped direct-child runbooks.
        expect(
          entry,
          `docs/slo.md "${gate.sloEntry}" entry must carry the #4508 direct-child residual wording`,
        ).toMatch(/direct child|direct-child/)
      })

      // --- Wired arm: once the pathspec selects direct children,
      //     the residual wording must be gone ---

      it('once direct-child runbooks are selected, its slo.md residual wording is gone', () => {
        if (!selectsDirectChild) return // the unwired arm above owns the open state
        const entry = sloEntrySlice(slo, gate.sloEntry)
        expect(entry).not.toMatch(/direct child|direct-child/)
      })

      // --- The red-first proof: the measurement sees the bypass ---

      it('the direct-child detector works (red-first): a double-star-only runbooks glob selects nothing at depth 1', () => {
        // Prove the measurement discriminates: the shipped
        // double-star-only form cannot select the direct child,
        // while the single-star and :(glob) forms the issue's
        // recommendation names both can. This is what makes the
        // flip arm meaningful rather than vacuous.
        const dir = mkdtempSync(join(tmpdir(), 'pr-gate-red-first-'))
        try {
          const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
          git(['init', '--quiet'])
          git(['config', 'user.email', 'test@example.com'])
          git(['config', 'user.name', 'test'])
          writeFileSync(join(dir, 'seed.txt'), 'seed\n')
          git(['add', '.'])
          git(['commit', '--quiet', '-m', 'seed'])
          // Real files at both depths, the same shape the shipped
          // runbooks/ tree holds: a direct child and a nested one.
          mkdirSync(join(dir, 'runbooks'), { recursive: true })
          writeFileSync(join(dir, 'runbooks', 'foo.json'), '{}\n')
          mkdirSync(join(dir, 'runbooks', 'sub'), { recursive: true })
          writeFileSync(join(dir, 'runbooks', 'sub', 'nested.json'), '{}\n')
          git(['add', '.'])
          git(['commit', '--quiet', '-m', 'files'])
          writeFileSync(join(dir, 'runbooks', 'foo.json'), '{"touched":1}\n')
          writeFileSync(join(dir, 'runbooks', 'sub', 'nested.json'), '{"touched":1}\n')
          git(['add', '.'])
          git(['commit', '--quiet', '-m', 'head'])

          const run = (pathspec) =>
            spawnSync(
              'git',
              ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', ...pathspec.split(' ')],
              { cwd: dir, encoding: 'utf8' },
            ).stdout
              .split('\n')
              .filter((l) => l.length > 0)
              .sort()

          // The shipped form: requires a subdirectory, so it selects
          // the nested child but NOT the direct child.
          expect(run('runbooks/**/*.json')).toEqual(['runbooks/sub/nested.json'])
          // Both forms the issue's recommendation names DO select
          // the direct child (plus the nested one).
          expect(run('runbooks/*.json')).toContain('runbooks/foo.json')
          expect(run('runbooks/*.json runbooks/**/*.json')).toContain(
            'runbooks/foo.json',
          )
          expect(run(':(glob)runbooks/**/*.json')).toContain('runbooks/foo.json')
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      })
    })
  }
})
