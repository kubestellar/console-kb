/**
 * scan-results-scratch-drift.test.mjs
 *
 * Drift guard pinning the local scanner's scratch output to the
 * repository's scratch-note policy (issue #4434, the #3260 class).
 *
 * `scripts/scan-pr.mjs` writes `scan-results.md` at the repo root on
 * every non-empty-batch invocation (the `Scan Mission Files`
 * workflow's `Post results` step reads that file on the runner to
 * build its PR comment), but a local run leaves it behind as an
 * untracked scratch file. Until issue #4434, nothing tied the two
 * halves of that contract together: `.gitignore` did not exclude the
 * file, and CONTRIBUTING's scanner section did not mention the side
 * effect - so a contributor running the documented command and then
 * `git add -A` staged the scratch output silently. `scan-results.md`
 * was never committed in this repository's history, and this gate
 * keeps it that way.
 *
 * What each side pins:
 *
 *   1. `.gitignore` excludes `scan-results.md`, checked against the
 *      real ignore engine via `git check-ignore` (never a hand-rolled
 *      matcher, so negations and later overrides resolve the way git
 *      itself resolves them), and named on its own non-comment line
 *      so it stays humanly discoverable in the scratch-notes block.
 *   2. CONTRIBUTING's local-scanner section documents the write and
 *      names the file, so a contributor reading the command's
 *      documentation learns the side effect before it bites.
 *   3. The producer and the consumer still exist: scan-pr.mjs's
 *      write and the workflow's read are the reason the pattern must
 *      stay. A future refactor moving either half has to update the
 *      ignore entry and the doc sentence with it, and this suite is
 *      what forces that trip.
 *
 * Red-first proof: on master before the fix, the pattern pins and the
 * doc-sentence pin all fail (no `scan-results.md` line in .gitignore,
 `git check-ignore` exits 1, and no side-effect sentence in the
 * scanner section). The mutation pin at the end demonstrates the
 * check-ignore reading reddening on the pre-fix ignore content.
 *
 * Pure filesystem reads plus one constant-argv `git check-ignore`
 * call against the repo root; no network, no GitHub API calls, no
 * workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const GITIGNORE = join(REPO_ROOT, '.gitignore')
const CONTRIBUTING = join(REPO_ROOT, 'CONTRIBUTING.md')
const SCAN_PR = join(REPO_ROOT, 'scripts', 'scan-pr.mjs')
const SCAN_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'scan-missions.yml')

/**
 * Asks git itself whether `scan-results.md` is ignored under the
 * given working directory. `git check-ignore` exits 0 and prints the
 * path when the ignore rules match, and exits 1 when they do not;
 * anything else is an environment failure and must not read as a
 * pass.
 */
function gitCheckIgnore (cwd) {
  try {
    const out = execFileSync('git', ['check-ignore', 'scan-results.md'], {
      cwd,
      encoding: 'utf8',
    })
    return { ignored: out.trim() === 'scan-results.md', output: out }
  } catch (err) {
    if (err.status === 1) return { ignored: false, output: err.stdout || '' }
    throw err
  }
}

/** Non-comment .gitignore lines that name the scratch file exactly. */
function gitignorePatternLines (content) {
  return content
    .split('\n')
    .filter((line) => line.trim() && !line.trim().startsWith('#'))
    .filter((line) => line.trim() === 'scan-results.md')
}

describe('scan-results.md scratch-output drift guard (#4434)', () => {
  it('the scanner still writes the file: the producer and its consumer exist', () => {
    // The guard must have a subject. The write is the reason the
    // ignore pattern exists; the workflow's read is the reason the
    // write cannot simply be removed. If either half moves or is
    // renamed, the ignore entry and the doc sentence must move with
    // it - this pin is what forces that trip.
    const scanner = readFileSync(SCAN_PR, 'utf8')
    expect(scanner).toMatch(/writeFile\('scan-results\.md'/)
    const workflow = readFileSync(SCAN_WORKFLOW, 'utf8')
    expect(workflow).toMatch(/scan-results\.md/)
  })

  it('.gitignore excludes scan-results.md (git itself resolves the match)', () => {
    const result = gitCheckIgnore(REPO_ROOT)
    expect(
      result.ignored,
      'git check-ignore scan-results.md must match (the local scanner ' +
        'writes this file at the repo root on every run; a contributor ' +
        'following CONTRIBUTING and running `git add -A` stages it ' +
        'silently otherwise - see issue #4434)'
    ).toBe(true)
  })

  it('.gitignore names the pattern on its own non-comment line', () => {
    // The check-ignore pin above is the enforced half; this pin keeps
    // the pattern humanly discoverable in the scratch-notes block
    // rather than reachable only through an indirect match.
    const content = readFileSync(GITIGNORE, 'utf8')
    const lines = gitignorePatternLines(content)
    expect(
      lines.length,
      '.gitignore must carry a `scan-results.md` pattern line (not only ' +
        'an indirect match)'
    ).toBeGreaterThan(0)
  })

  it("CONTRIBUTING's scanner section documents the side effect and names the file", () => {
    const doc = readFileSync(CONTRIBUTING, 'utf8')
    // The section heading the sentence lives under.
    expect(doc).toMatch(/####\s*Optional: run the mission scanner locally/)
    // The side-effect sentence names the file and says what happens
    // to it (gitignored scratch), so the reader learns both halves.
    const section = doc
      .split('#### Optional: run the mission scanner locally')[1]
      .split('####')[0]
    expect(section).toMatch(/scan-results\.md/)
    expect(section).toMatch(/gitignored/)
  })

  it('red-first: the pre-fix ignore content leaves the file committable (the #4434 shape)', () => {
    // The gate must actually be able to fail. Build the pre-fix
    // state in a scratch git repository (master's .gitignore minus
    // the scan-results.md block) and drive the same check-ignore
    // reading git uses: the file must read as NOT ignored there,
    // which is the exact silent-staging shape the issue filed. The
    // repo tree itself is never touched.
    const preFixIgnore = readFileSync(GITIGNORE, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(#.*4434|# Local output of `node scripts\/scan-pr\.mjs|# pre-PR scanner\)\. The Scan Mission Files workflow reads it on the|# build its PR comment, where it never reaches a commit; a local run leaves|# it at the repo root|scan-results\.md\s*)$/.test(line))
      .join('\n')
    const tmp = mkdtempSync(join(tmpdir(), 'kb-scan-results-red-'))
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: tmp })
      writeFileSync(join(tmp, '.gitignore'), preFixIgnore)
      writeFileSync(join(tmp, 'scan-results.md'), 'scratch')
      const result = gitCheckIgnore(tmp)
      // Sanity: the synthetic tree is a git repository (git init ran),
      // so check-ignore's exit code is authoritative, and the
      // pre-fix content really lacks the pattern.
      expect(gitignorePatternLines(preFixIgnore)).toEqual([])
      expect(
        result.ignored,
        'the pre-#4434 .gitignore must leave scan-results.md committable ' +
          '(if this pin fails, the red-first proof no longer reproduces ' +
          'the filed shape)'
      ).toBe(false)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
