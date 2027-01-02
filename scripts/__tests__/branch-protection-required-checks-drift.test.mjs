/**
 * branch-protection-required-checks-drift.test.mjs
 *
 * Drift guard for docs/BRANCH_PROTECTION.md's required-check list
 * against the workflow state it describes (issue #4565).
 *
 * The doc is the exact ruleset payload an org owner pastes (#4365's
 * decision), so a wrong factual claim in it becomes repository
 * settings. #4565 found it carrying the opposite of GitHub's
 * documented required-check semantics: it claimed "GitHub's
 * required-check semantics skip a check a path filter omits" while
 * GitHub documents (and this repository's own merged PR heads show)
 * that a workflow skipped by an `on.pull_request.paths` filter leaves
 * its checks Pending forever and blocks the merge - so the drafted
 * seven-check list would have deadlocked every scripts-only,
 * docs-only and runbooks-.md-only PR on four checks that never start
 * (verified on PR #4547's and PR #4562's real head check-runs: zero
 * reports for the four path-filtered names).
 *
 * Source of truth is the workflow YAML itself (the ruling shape on
 * kubestellar/kubestellar-mcp#1400, source-derived inventory gates):
 * the always-reporting set and the path-filtered set are derived from
 * .github/workflows/*.yml at test time, never from a hand-maintained
 * copy. Both directions are pinned:
 *
 * - every `context` in the payload's required_status_checks must
 *   belong to a workflow whose `on.pull_request` trigger carries no
 *   `paths` filter (an always-reporting check), so a future gate that
 *   gains a path filter fails here the moment it is added to the
 *   list, not the first time it deadlocks a PR;
 * - the blocking-semantics claim cannot return: the doc must not say
 *   a path filter makes a required check skip;
 * - the doc's `gh api` one-liners must not use `-R` (gh api has no
 *   `-R` flag in any released gh; run as instructed the commands
 *   fail before reporting anything - the second defect #4565
 *   filed).
 *
 * Pure filesystem reads: no network, no GitHub API calls, no
 * workflow changes.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const DOC = join(REPO_ROOT, 'docs', 'BRANCH_PROTECTION.md')
const WORKFLOWS = {
  'Run scripts/ unit tests': 'scripts-tests.yml',
  'verify': 'pr-verifier.yml',
  'Analyze JavaScript/TypeScript': 'codeql.yml',
  'safety-scan': 'mission-safety-scan.yml',
  'quality-check': 'kb-quality-enforcement.yml',
  'validate': 'validate-schema.yml',
  'validate-content': 'mission-content-validation.yml',
  'actionlint': 'actionlint.yml',
}

/** The doc's required_status_checks context list, parsed from the payload. */
function requiredContexts() {
  const doc = readFileSync(DOC, 'utf8')
  const match = doc.match(/"required_status_checks":\s*\[([\s\S]*?)\]/)
  if (!match) {
    throw new Error(
      'docs/BRANCH_PROTECTION.md no longer carries a required_status_checks array; ' +
        'update requiredContexts() in branch-protection-required-checks-drift.test.mjs',
    )
  }
  return [...match[1].matchAll(/"context":\s*"([^"]+)"/g)].map((m) => m[1])
}

/** A workflow's job-level `name:` values, derived from its YAML. */
function jobNames(file) {
  const body = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', file), 'utf8'))
  const jobs = body.jobs ?? {}
  const names = []
  for (const [id, job] of Object.entries(jobs)) {
    names.push(job.name ?? id)
  }
  return names
}

/** True when the workflow's on.pull_request trigger carries a paths filter. */
function pullRequestPathsFiltered(file) {
  const body = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', file), 'utf8'))
  const pr = body.on?.pull_request
  if (pr === undefined) return false
  // A bare `pull_request:` (null/true) or a types-only map has no path filter.
  return typeof pr === 'object' && Array.isArray(pr.paths)
}

describe('BRANCH_PROTECTION.md required-check list vs workflow state (issue #4565)', () => {
  const doc = readFileSync(DOC, 'utf8')

  it('the doc still carries a required_status_checks payload to guard', () => {
    expect(requiredContexts().length).toBeGreaterThan(0)
  })

  it('every required context names a real check-run of a real workflow (the names cannot rot)', () => {
    for (const context of requiredContexts()) {
      const file = WORKFLOWS[context]
      expect(
        file,
        `required context "${context}" has no workflow mapped in this suite; a check name that no workflow reports cannot be required - add the mapping or remove the context`,
      ).toBeDefined()
      expect(
        jobNames(file),
        `required context "${context}" is not a job name of ${file} (branch protection matches the reported check-run name, so a renamed job orphans the required-check entry)`,
      ).toContain(context)
    }
  })

  it('no required context belongs to a workflow whose pull_request trigger is path-filtered (GitHub blocks, not skips, those)', () => {
    for (const context of requiredContexts()) {
      const file = WORKFLOWS[context]
      expect(
        pullRequestPathsFiltered(file),
        `${file} ("${context}") filters on.pull_request by paths, so it does not report on every PR; a required check it never reports stays Pending and blocks the merge ("Waiting for status to be reported") - drop it from required_status_checks or fix the workflow in the same change (issue #4565)`,
      ).toBe(false)
    }
  })

  it('the always-reporting trio the doc names is exactly the payload (the prose and the payload cannot disagree)', () => {
    const contexts = requiredContexts().sort()
    expect(contexts).toEqual(['Analyze JavaScript/TypeScript', 'Run scripts/ unit tests', 'verify'])
  })

  it('the doc does not claim a path filter makes a required check skip (the #4565 defect cannot return)', () => {
    expect(
      doc.match(/required-check semantics\s+skip/i),
      'docs/BRANCH_PROTECTION.md claims GitHub skips path-filtered required checks; GitHub blocks merges on them (issue #4565)',
    ).toBeNull()
  })

  it('the doc names why the path-filtered gates are excluded (the rationale rides the list)', () => {
    expect(doc).toMatch(/deliberately not required[\s\S]{0,200}safety-scan/)
  })

  it('the doc carries no gh api -R one-liner (gh api has no -R flag)', () => {
    expect(
      doc.match(/gh api\s+-R\b/),
      'docs/BRANCH_PROTECTION.md uses "gh api -R"; gh api has no -R flag - use the fully-qualified repos/ path (issue #4565)',
    ).toBeNull()
  })
})
