/**
 * Drift suite for the single `isGarbageSnippet()` filter (issue #4542).
 *
 * `scripts/sources/llm-synthesizer/prompt.mjs` carried a same-named,
 * same-docstring subset copy of `lib/text-utils.mjs`'s
 * `isGarbageSnippet()` (11 lines / 5 detection arms vs the lib copy's
 * 26 lines / 16 arms). The two copies filtered the same kind of mined
 * snippet content on two paths, and the drift was proven: the #2636
 * CodeQL CWE-020 fix (URL parsing for the api.github.com check,
 * d25cfd9e) landed in the lib copy only, while the subset copy kept
 * letting CLA/DCO text, api.github.com JSON and bot chatter reach the
 * LLM synthesizer's prompt. jscpd never saw the pair (43 tokens /
 * 12 lines, under the per-clone floor), so the duplication gate could
 * not hold this class.
 *
 * The consolidation (issue #4542, option 1) deletes the subset copy and
 * imports the full filter from `lib/text-utils.mjs`, the same shape as
 * the `sanitizeInfraDetails` consolidation the
 * `sanitize-infra-details-drift.test.mjs` suite pins. These tests lock
 * the invariant so the pair cannot silently regrow.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const scriptsDir = join(__dirname, '..', '..')

const SHARED_FILTER_FILE = 'lib/text-utils.mjs'
const PROMPT_FILE = 'sources/llm-synthesizer/prompt.mjs'

describe('isGarbageSnippet single-filter invariant (post #4542)', () => {
  it('prompt.mjs imports isGarbageSnippet from lib/text-utils.mjs (no local duplicate)', () => {
    const src = readFileSync(join(scriptsDir, PROMPT_FILE), 'utf8')
    // Must import from the shared module
    expect(src).toMatch(/import\s*\{[^}]*isGarbageSnippet[^}]*\}\s*from\s*['"][^'"]*lib\/text-utils\.mjs['"]/)
    // Must NOT define its own local copy
    expect(src).not.toMatch(/function\s+isGarbageSnippet\s*\(/)
  })

  it('the shared filter keeps the full detection-arm set the subset copy lacked', () => {
    // Arms that existed only in the lib copy while the prompt.mjs subset
    // let their inputs through: CLA/DCO markers, CI log markers, the
    // api.github.com URL-hostname check (#2636), bot chatter and GitHub
    // JSON keys. A regrown subset (or a pruned lib copy) drops one of
    // these probes and fails here.
    const src = readFileSync(join(scriptsDir, SHARED_FILTER_FILE), 'utf8')
    const body = extractFunctionBody(src, 'isGarbageSnippet')
    expect(body, `isGarbageSnippet not found in ${SHARED_FILTER_FILE}`).not.toBeNull()
    const probes = [
      "signed the cla",
      'developer certificate',
      'run actions/',
      '##[error]',
      '"tag_name"',
      'api.github.com',
      'yay thanks',
      'for first time contributors',
    ]
    for (const probe of probes) {
      expect(body, `isGarbageSnippet must keep the '${probe}' arm`).toContain(probe)
    }
  })

  it('the prompt path filters what the subset copy let through (CLA text, api.github.com JSON, bot chatter)', async () => {
    // Behavior-level pin on the consolidated path: buildPrompt's
    // Relevant Code/Config filter must now reject the three input
    // classes the finding verified passed through the subset copy.
    const { buildPrompt } = await import('../../sources/llm-synthesizer/prompt.mjs')
    const keep = 'helm upgrade --install my-release ./charts/app --set image.tag=v1.2.3'
    const prompt = buildPrompt({
      projectName: 'p',
      issueTitle: 't',
      codeSnippets: [
        keep,
        'I have signed the CLA and the Developer Certificate of Origin for this repository.',
        'curl https://api.github.com/repos/o/r\n"html_url": "https://example.com", "tag_name": "v1"',
        'yay thanks for the merge, sorry about the delay btw',
      ],
    })
    expect(prompt).toContain('Relevant Code/Config')
    expect(prompt).toContain(keep)
    expect(prompt).not.toContain('signed the CLA')
    expect(prompt).not.toContain('"html_url"')
    expect(prompt).not.toContain('yay thanks')
  })
})

/**
 * Extract the body of a named `function name(...) { ... }` block from a
 * source text (same helper shape as sanitize-infra-details-drift.test.mjs).
 * Returns null if not found.
 */
function extractFunctionBody(source, funcName) {
  const re = new RegExp(`function\\s+${funcName}\\s*\\([^)]*\\)\\s*\\{`)
  const m = re.exec(source)
  if (!m) return null
  const start = m.index + m[0].length
  let depth = 1
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return source.slice(start, i)
    }
  }
  return null
}
