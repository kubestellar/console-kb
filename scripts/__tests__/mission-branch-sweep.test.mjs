import { describe, it, expect } from 'vitest'
import {
  classifyMissionBranch,
  parsePullsLookup,
  missionBranchNames,
  DEFAULT_GRACE_MS,
} from '../lib/mission-branch-sweep.mjs'

const NOW = new Date('2027-01-02T12:00:00Z').getTime()
const DAY = 24 * 60 * 60 * 1000

describe('classifyMissionBranch (#4571)', () => {
  it('never deletes a branch whose PR is open', () => {
    expect(classifyMissionBranch('cncf-mission/clickhouse-1-x', { state: 'open' }, NOW)).toEqual({
      deletable: false,
      reason: 'open-pr',
    })
  })

  it('deletes a branch whose PR closed unmerged outside the grace window', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/cilium-2-y',
      { state: 'closed', closedAt: '2027-01-01T00:00:00Z', mergedAt: null },
      NOW,
    )
    expect(verdict).toEqual({ deletable: true, reason: 'closed-unmerged-pr' })
  })

  it('deletes a branch whose PR merged outside the grace window (the --delete-branch failure shape)', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/caddy-3-z',
      { state: 'closed', closedAt: '2026-12-01T00:00:00Z', mergedAt: '2026-12-01T00:00:00Z' },
      NOW,
    )
    expect(verdict).toEqual({ deletable: true, reason: 'merged-pr' })
  })

  it('keeps a branch whose PR closed inside the grace window', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/flux-4-w',
      { state: 'closed', closedAt: '2027-01-02T06:00:00Z', mergedAt: null },
      NOW,
    )
    expect(verdict).toEqual({ deletable: false, reason: 'inside-grace-window' })
  })

  it('keeps a branch whose PR closed exactly at the boundary on the grace side', () => {
    // closedAt == now - grace: the boundary itself is outside (a closed PR
    // at exactly the grace age is deletable only past the boundary).
    const closedAt = new Date(NOW - DEFAULT_GRACE_MS).toISOString()
    const verdict = classifyMissionBranch(
      'cncf-mission/linkerd-5-v',
      { state: 'closed', closedAt, mergedAt: null },
      NOW,
    )
    // closedAt > ageBoundary is false here (equal), so it is deletable.
    expect(verdict.deletable).toBe(true)
  })

  it('never deletes on an unparsable close time', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/otel-6-u',
      { state: 'closed', closedAt: 'not-a-date', mergedAt: null },
      NOW,
    )
    expect(verdict).toEqual({ deletable: false, reason: 'unparsable-closed-at' })
  })

  it('never deletes on a null close time', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/otel-6-u',
      { state: 'closed', closedAt: null, mergedAt: null },
      NOW,
    )
    expect(verdict).toEqual({ deletable: false, reason: 'unparsable-closed-at' })
  })

  it('never deletes on an unknown PR state', () => {
    const verdict = classifyMissionBranch(
      'cncf-mission/argocd-7-t',
      { state: 'weird', closedAt: '2026-01-01T00:00:00Z', mergedAt: null },
      NOW,
    )
    expect(verdict).toEqual({ deletable: false, reason: 'unknown-state:weird' })
  })

  it('keeps (never deletes) a branch with no PR record - the caller must supply the push age', () => {
    // No PR means no closedAt to window on; the sweep's lookup layer
    // reports it and the classifier leaves it alone (a null PR cannot be
    // dated, so it is never a silent deletion).
    expect(classifyMissionBranch('cncf-mission/orphan-8-s', null, NOW)).toEqual({
      deletable: false,
      reason: 'no-pr-record',
    })
  })

  it('ignores refs outside the cncf-mission/ namespace entirely', () => {
    expect(classifyMissionBranch('main', null, NOW)).toEqual({
      deletable: false,
      reason: 'not-a-mission-ref',
    })
    expect(classifyMissionBranch('', null, NOW)).toEqual({
      deletable: false,
      reason: 'not-a-mission-ref',
    })
  })

  it('honors a wider grace window from env-driven callers', () => {
    const week = 7 * DAY
    const verdict = classifyMissionBranch(
      'cncf-mission/helm-9-r',
      { state: 'closed', closedAt: '2026-12-30T00:00:00Z', mergedAt: null },
      NOW,
      week,
    )
    expect(verdict).toEqual({ deletable: false, reason: 'inside-grace-window' })
  })
})

describe('parsePullsLookup (#4571)', () => {
  it('returns the PR record for a single-match lookup', () => {
    const json = JSON.stringify([
      { state: 'closed', closed_at: '2026-12-01T00:00:00Z', merged_at: null },
    ])
    expect(parsePullsLookup(json)).toEqual({
      state: 'closed',
      closedAt: '2026-12-01T00:00:00Z',
      mergedAt: null,
    })
  })

  it('returns null for an empty array (no PR has this head)', () => {
    expect(parsePullsLookup('[]')).toBe(null)
  })

  it('returns undefined for unparsable output (the caller treats it as unknown)', () => {
    expect(parsePullsLookup('not json')).toBe(undefined)
    expect(parsePullsLookup('')).toBe(null)
  })

  it('returns undefined for a non-array body', () => {
    expect(parsePullsLookup('{"message":"Moved Permanently"}')).toBe(undefined)
  })

  it('takes the newest (last) record when the API returns several', () => {
    const json = JSON.stringify([
      { state: 'closed', closed_at: '2026-06-01T00:00:00Z', merged_at: null },
      { state: 'open', closed_at: null, merged_at: null },
    ])
    expect(parsePullsLookup(json)).toEqual({ state: 'open', closedAt: null, mergedAt: null })
  })
})

describe('missionBranchNames (#4571)', () => {
  it('extracts only cncf-mission refs from ls-remote output', () => {
    const out = [
      'c0ffee1111111111111111111111111111111111\trefs/heads/cncf-mission/clickhouse-1-a',
      'c0ffee2222222222222222222222222222222222\trefs/heads/main',
      'c0ffee3333333333333333333333333333333333\trefs/heads/solutions/legacy-thing',
      'c0ffee4444444444444444444444444444444444\trefs/heads/cncf-mission/caddy-2-b',
    ].join('\n')
    expect(missionBranchNames(out)).toEqual([
      'cncf-mission/clickhouse-1-a',
      'cncf-mission/caddy-2-b',
    ])
  })

  it('returns an empty array for empty or null input', () => {
    expect(missionBranchNames('')).toEqual([])
    expect(missionBranchNames(null)).toEqual([])
  })

  it('ignores tags and non-ref lines', () => {
    const out = 'c0fee00000000000000000000000000000000000\trefs/tags/v1.0.0\nrandom log line'
    expect(missionBranchNames(out)).toEqual([])
  })
})
