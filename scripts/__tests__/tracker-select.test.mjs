/**
 * tracker-select.test.mjs
 *
 * Unit tests for scripts/lib/tracker-select.mjs - the lib half of the
 * `select-tracker` mode (#4156, this repository's instance of the
 * accepted console-marketplace#1245 ruling): the dedup selection the
 * five alerting-workflow sites pasted inline, extracted so the copies
 * cannot drift.
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear or a silent sibling, the failure class the
 * extraction exists to prevent):
 *   - the argv shape the five sites' two variants collapse into
 *     (repo, state, label, json fields, and the jq program binding
 *     env.SEARCH_TITLE - never --arg, which gh's embedded --jq
 *     rejects, and never an interpolated title, the shell-injection
 *     shape console's #13720 fix hardened away);
 *   - the reduce-to-oldest projection emits a [number, warning] pair
 *     on a multi-match, a bare number on a single match, and [] on
 *     no match;
 *   - parseSelectResult splits the pair (number for stdout, warning
 *     for stderr) and refuses every shape the projection does not
 *     produce (a bare number is not the projection's output - the
 *     CLI exit-1 path depends on the distinction);
 *   - LABEL defaults to workflow-failure, the label every one of the
 *     five sites filtered by.
 */
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_LABEL,
  SELECT_JQ,
  buildSelectArgv,
  parseSelectResult,
} from '../lib/tracker-select.mjs'

describe('buildSelectArgv', () => {
  it('builds the exact gh issue list invocation the five sites collapsed from', () => {
    const argv = buildSelectArgv('kubestellar/console-kb')
    expect(argv).toEqual([
      'gh',
      'issue',
      'list',
      '--repo',
      'kubestellar/console-kb',
      '--state',
      'open',
      '--label',
      'workflow-failure',
      '--json',
      'number,title',
      '--jq',
      SELECT_JQ,
    ])
  })

  it('applies the LABEL override (the canary sites filter by the same default)', () => {
    const argv = buildSelectArgv('kubestellar/console-kb', 'alert-canary')
    expect(argv).toContain('--label')
    expect(argv[argv.indexOf('--label') + 1]).toBe('alert-canary')
  })

  it('defaults the label to workflow-failure, the label the five sites filtered by', () => {
    expect(DEFAULT_LABEL).toBe('workflow-failure')
  })

  it('binds the title through env.SEARCH_TITLE in the jq program, never --arg or interpolation', () => {
    expect(SELECT_JQ).toContain('select(.title == env.SEARCH_TITLE)')
    const argv = buildSelectArgv('kubestellar/console-kb')
    expect(argv).not.toContain('--arg')
    // No "$TITLE" interpolation into the program text (the variant-B
    // shape the alert canary sites carry today):
    expect(SELECT_JQ).not.toContain('"$TITLE"')
  })

  it('reduces a multi-match to the oldest with a warning naming every match', () => {
    expect(SELECT_JQ).toContain('if length > 1')
    expect(SELECT_JQ).toContain('sort_by(.number) | .[0].number')
    expect(SELECT_JQ).toContain('"::warning::title dedup matched "')
  })
})

describe('parseSelectResult', () => {
  it('returns null selection on the empty array (no open tracker)', () => {
    expect(parseSelectResult('[]')).toEqual({ number: null, warning: null })
  })

  it('returns the number on a single match', () => {
    expect(parseSelectResult('[4095]')).toEqual({ number: '4095', warning: null })
  })

  it('accepts the numeric-string form the projection may emit', () => {
    expect(parseSelectResult('["4095"]')).toEqual({ number: '4095', warning: null })
  })

  it('splits the multi-match pair: number for stdout, warning without the ::warning:: prefix for stderr', () => {
    const { number, warning } = parseSelectResult(
      '[4095, "::warning::title dedup matched 2 open issues (4095, 4131); acting on the oldest only - a second open tracker splits the alert record"]',
    )
    expect(number).toBe('4095')
    expect(warning).toBe(
      'title dedup matched 2 open issues (4095, 4131); acting on the oldest only - a second open tracker splits the alert record',
    )
  })

  it('refuses a non-JSON stdout (a corrupt read must not pass as an empty selection)', () => {
    expect(() => parseSelectResult('not json')).toThrow(/is not JSON/)
  })

  it('refuses a non-array shape', () => {
    expect(() => parseSelectResult('{"number": 4095}')).toThrow(/expected an array/)
  })

  it('refuses an object element (the projection never emits objects)', () => {
    expect(() => parseSelectResult('[{"number": 4095}]')).toThrow(/unexpected select result shape/)
  })

  it('refuses a warning element that does not start with the ::warning:: marker', () => {
    expect(() => parseSelectResult('[4095, "plain text"]')).toThrow(/unexpected select result shape/)
  })

  it('refuses a three-element array', () => {
    expect(() => parseSelectResult('[1, 2, 3]')).toThrow(/unexpected select result shape/)
  })
})
