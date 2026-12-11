/**
 * Drift guard for repository paths cited by Markdown documents
 * (console-kb#4168; third instance of the class after #4075 part 3
 * and the two instances found on 2026-12-11).
 *
 * A document that instructs a contributor or maintainer to open, edit,
 * or read a repository path fails silently the day that path is
 * renamed, moved, or deleted: the reader acting on the instruction
 * cannot complete it, because the thing the document names is not
 * there. Nothing in CI compared a Markdown file's cited paths to the
 * tree. Three instances in four months (#4075's SECURITY-AI.md
 * citation, the deleted catalog re-export shims in
 * scripts/catalogs/README.md, and code-review-policy.md naming
 * .github/CODEOWNERS instead of the root CODEOWNERS) were each caught
 * by hand.
 *
 * Source of truth is the tree itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-driven inventory gates):
 * read `git ls-files` output, never a hand-maintained list.
 *
 * What counts as a cited path: a Markdown link target that looks like
 * a relative repository path (starts with ./ ../ or a letter, contains
 * a / or a known file extension, and is not a URL, anchor, or mailto).
 * Targets are resolved against the citing file's directory, matching
 * GitHub's own rendered-link resolution.
 *
 * Pure filesystem reads; no network, no build. Runs inside the
 * existing Scripts Tests job, so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(join(__dirname, '..', '..'))

/**
 * Deliberately-referenced-but-absent link targets, each with a reason.
 * Initially empty: every cited path in the tree resolved at the time
 * this gate landed. Add a target here ONLY while the reference is
 * intentional (e.g. a migration note naming the pre-move path); the
 * allowlist must shrink, never grow.
 */
const ALLOWED_ABSENT_TARGETS = new Set([])

/** Lists every tracked file (git ls-files), one path per line. */
function listTrackedFiles() {
  return execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
}

/** Lists every tracked *.md file, sorted for stable failure output. */
function listTrackedMarkdown() {
  return listTrackedFiles()
    .filter((f) => f.endsWith('.md'))
    .sort()
}

/** Extracts relative link targets from one Markdown document. */
function extractRelativeLinkTargets(markdown) {
  const targets = []
  // Inline links [text](target) and reference definitions
  // [label]: target — both share the (...) or bare-target form.
  for (const m of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
    targets.push(m[1])
  }
  for (const m of markdown.matchAll(/^\s{0,3}\[[^\]]+\]:\s+(\S+)/gm)) {
    targets.push(m[1])
  }
  return targets
}

/**
 * True when a link target looks like a relative repository path worth
 * resolving: it must not be a URL, anchor, mailto, or protocol-shaped
 * string, and it must either contain a / or end in a known file
 * extension (so bare filenames and template-like fragments do not
 * generate noise).
 */
const REPOSITORY_FILE_EXTENSIONS = /\.(md|json|mjs|js|py|sh|ya?ml|ts|tsx|txt|html|csv|toml)$/i

function isRelativeRepositoryPath(target) {
  if (target.startsWith('#')) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false // http:, mailto:, …
  if (target.startsWith('//')) return false
  if (target.includes('<') || target.includes('>')) return false
  if (target.includes('{') || target.includes('}')) return false
  if (target.includes(' ')) return false
  if (target.includes('*')) return false
  return target.includes('/') || REPOSITORY_FILE_EXTENSIONS.test(target)
}

/** Resolves a link target against the citing file's directory. */
function resolveTarget(citingFile, target) {
  const clean = target.split('#')[0].trim()
  if (!clean) return null
  return join(REPO_ROOT, dirname(citingFile), clean)
}

/** Collects every dead cited path as `${file} → ${target}` strings. */
function collectDeadTargets() {
  const dead = []
  for (const file of listTrackedMarkdown()) {
    const markdown = readFileSync(join(REPO_ROOT, file), 'utf8')
    for (const target of extractRelativeLinkTargets(markdown)) {
      if (!isRelativeRepositoryPath(target)) continue
      const clean = target.split('#')[0].trim()
      if (!clean) continue
      if (ALLOWED_ABSENT_TARGETS.has(`${file} → ${clean}`)) continue
      const resolved = resolveTarget(file, target)
      if (resolved && !existsSync(resolved)) {
        dead.push(`${file} → ${clean}`)
      }
    }
  }
  return dead.sort()
}

describe('Markdown cited paths vs the tree (drift guard)', () => {
  it('walks at least the documents this gate was filed against', () => {
    // The guard must have a subject to guard: if the tracked Markdown
    // set is ever empty (a renamed tree, a moved scripts/ directory),
    // the other cases would pass vacuously.
    const files = listTrackedMarkdown()
    expect(files.length).toBeGreaterThan(10)
    expect(files).toContain('scripts/catalogs/README.md')
    expect(files).toContain('docs/security/code-review-policy.md')
  })

  it('every relative Markdown link target resolves to a file in the tree', () => {
    const dead = collectDeadTargets()
    expect(
      dead,
      'Markdown documents citing repository paths that do not exist ' +
        '(fix the citation, restore the path, or — only for a deliberate ' +
        'reference — add it to ALLOWED_ABSENT_TARGETS with a reason): ' +
        dead.join('; ')
    ).toEqual([])
  })

  it('the guard sees a dead target (red-first): a simulated missing path fails the check', () => {
    // The guard must actually be able to fail. Simulate the #4168
    // shape — a doc linking a deleted file — by running the
    // extraction and resolution logic directly on a synthetic
    // document rather than mutating the tree.
    const doc = 'See [the shim](scripts/deleted-shim.mjs) for details.'
    const targets = extractRelativeLinkTargets(doc)
    expect(targets).toEqual(['scripts/deleted-shim.mjs'])
    expect(isRelativeRepositoryPath(targets[0])).toBe(true)
    const resolved = resolveTarget('scripts/catalogs/README.md', targets[0])
    expect(existsSync(resolved)).toBe(false)

    // The same walk over the pre-fix state of this gate's own
    // instances: these three paths are the ones the fixes retargeted.
    expect(existsSync(join(REPO_ROOT, '.github', 'CODEOWNERS'))).toBe(false)
    expect(existsSync(join(REPO_ROOT, 'docs', 'security', 'SECURITY-AI.md'))).toBe(false)
    expect(existsSync(join(REPO_ROOT, 'scripts', 'cncf-projects.mjs'))).toBe(false)
  })

  it('extraction skips URLs, anchors and template fragments (no noise)', () => {
    const doc = [
      '[GitHub](https://github.com/kubestellar/console-kb)',
      '[section](#heading)',
      '[mail](mailto:someone@example.com)',
      '[tpl](docs/{slot}.md)',
      '[star](//example.com/x.md)',
    ].join(' and ')
    const noise = extractRelativeLinkTargets(doc).filter(isRelativeRepositoryPath)
    expect(noise).toEqual([])
  })
})
