/**
 * sweep-mission-branches-runcli.test.mjs
 *
 * In-process CLI coverage for `main()` in
 * scripts/sweep-mission-branches.mjs (issue #4571).
 *
 * The companion mission-branch-sweep.test.mjs drives the pure lib
 * (classifyMissionBranch / parsePullsLookup / missionBranchNames) in
 * isolation but never imports the CLI, so every line of the entry
 * point sat at zero hits — the exact shape the CLI_ENTRY_FLOORS
 * un-enumerated arm (#4149) exists to catch. This file closes that
 * gap the score-and-merge-mission-prs-main-inprocess way: import the
 * module directly and call `main()` in-process with the bare
 * `child_process.execFileSync` import mocked via vi.mock, so v8
 * attributes coverage to main()'s own frame while the argv/env
 * guards, the dry-run/apply split, the lookup-failure polarity and
 * the two structured-summary records all run deterministically.
 *
 * The three exec sites the CLI carries stay pinned by
 * .github/exec-sites.txt (landed with the script in the same PR):
 *   - gh api (the pulls lookup, guarded by the env-bounded
 *     GITHUB_REPOSITORY owner/repo parse and encodeURIComponent),
 *   - git ls-remote (const argv, cncf-mission glob),
 *   - git push --delete (only reached with --apply, on branches the
 *     pure classifier already approved).
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

const execFileSyncMock = vi.fn()

// Mocks the bare 'child_process' specifier the CLI imports (the
// score-and-merge-mission-prs-main-inprocess target shape), swapping
// only execFileSync, so no case can ever run a real git/gh child.
vi.mock('child_process', () => ({
  execFileSync: (...args) => execFileSyncMock(...args),
}))

/** One closed-unmerged PR record, closed far outside any grace window. */
const closedOldPull = JSON.stringify([
  { state: 'closed', closed_at: '2025-12-01T00:00:00Z', merged_at: null },
])

/** One open PR record. */
const openPull = JSON.stringify([{ state: 'open', closed_at: null, merged_at: null }])

/**
 * Build an execFileSync stub keyed on the argv shapes the CLI issues.
 * `lsRemote` is raw git ls-remote stdout; `pulls` maps branch name to
 * either a raw gh api stdout string or an Error to throw (the failed
 * lookup); `deletes` maps branch name to '' or an Error.
 */
function makeExecStub({ lsRemote = '', pulls = {}, deletes = {} } = {}) {
  return (binary, args) => {
    if (binary === 'git' && args[0] === 'ls-remote') {
      expect(args).toEqual(['ls-remote', 'origin', 'refs/heads/cncf-mission/*'])
      return lsRemote
    }
    if (binary === 'git' && args[0] === 'push' && args[2] === '--delete') {
      const branch = args[3]
      if (!(branch in deletes)) throw new Error(`unexpected delete: ${branch}`)
      const outcome = deletes[branch]
      if (outcome instanceof Error) throw outcome
      return outcome
    }
    if (binary === 'gh' && args[0] === 'api') {
      const path = args[1]
      const match = /^repos\/([^/]+)\/([^/]+)\/pulls\?head=([^&]+)&state=all&per_page=1$/.exec(path)
      if (!match) throw new Error(`unexpected gh api path: ${path}`)
      const branch = decodeURIComponent(match[3]).split(':')[1]
      if (!(branch in pulls)) throw new Error(`unexpected pulls lookup: ${branch}`)
      const outcome = pulls[branch]
      if (outcome instanceof Error) throw outcome
      return outcome
    }
    throw new Error(`unexpected exec: ${binary} ${args.join(' ')}`)
  }
}

/** Two cncf-mission heads plus noise refs, as ls-remote stdout. */
const LS_REMOTE_TWO = [
  'c0ffee1111111111111111111111111111111111\trefs/heads/cncf-mission/clickhouse-1-a',
  'c0ffee2222222222222222222222222222222222\trefs/heads/main',
  'c0ffee3333333333333333333333333333333333\trefs/heads/cncf-mission/caddy-2-b',
  'c0ffee4444444444444444444444444444444444\trefs/tags/v1.0.0',
].join('\n')

describe('sweep-mission-branches.mjs main() — in-process CLI (issue #4571)', { timeout: 30_000 }, () => {
  let consoleLogSpy
  let consoleErrorSpy
  let stdoutWriteSpy
  let prevRepo
  let prevGrace
  let prevArgv

  beforeEach(() => {
    vi.resetModules()
    execFileSyncMock.mockReset()
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // log.summary() writes the structured mission-branch-sweep-summary
    // line directly to process.stdout (scripts/lib/logger.mjs); stderr
    // carries the logger's per-event lines.
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    // The two argv/env guard failures call process.exit(1); a real exit
    // would kill the vitest worker, so the spy converts it into a
    // rejection the case asserts on.
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit:${code}`)
    })
    prevRepo = process.env.GITHUB_REPOSITORY
    prevGrace = process.env.SWEEP_GRACE_HOURS
    prevArgv = process.argv.slice()
    process.env.GITHUB_REPOSITORY = 'kubestellar/console-kb'
    delete process.env.SWEEP_GRACE_HOURS
  })

  afterEach(() => {
    if (prevRepo === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = prevRepo
    if (prevGrace === undefined) delete process.env.SWEEP_GRACE_HOURS
    else process.env.SWEEP_GRACE_HOURS = prevGrace
    process.argv.length = 0
    process.argv.push(...prevArgv)
    vi.restoreAllMocks()
  })

  async function loadMain() {
    const mod = await import('../sweep-mission-branches.mjs')
    return mod.main
  }

  /** Captures the structured summary record log.summary() emitted. */
  function emittedSummary() {
    const calls = stdoutWriteSpy.mock.calls.map((c) => String(c[0]))
    const lines = calls.filter((l) => l.startsWith('{"event":"mission-branch-sweep-summary"'))
    return lines.map((l) => JSON.parse(l))
  }

  it('exits 1 with a usage error when GITHUB_REPOSITORY is unset', async () => {
    delete process.env.GITHUB_REPOSITORY
    const main = await loadMain()
    await expect(main()).rejects.toThrow('process.exit:1')
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'GITHUB_REPOSITORY must be set to owner/repo for the pulls lookup',
    )
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('exits 1 when SWEEP_GRACE_HOURS is not a non-negative number', async () => {
    process.env.SWEEP_GRACE_HOURS = 'soon'
    const main = await loadMain()
    await expect(main()).rejects.toThrow('process.exit:1')
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'SWEEP_GRACE_HOURS must be a non-negative number, got: soon',
    )
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('rejects a negative SWEEP_GRACE_HOURS before any exec', async () => {
    process.env.SWEEP_GRACE_HOURS = '-3'
    const main = await loadMain()
    await expect(main()).rejects.toThrow('process.exit:1')
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'SWEEP_GRACE_HOURS must be a non-negative number, got: -3',
    )
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('dry-run (default) lists the deletable refs and never pushes a delete', async () => {
    execFileSyncMock.mockImplementation(
      makeExecStub({
        lsRemote: LS_REMOTE_TWO,
        pulls: {
          'cncf-mission/clickhouse-1-a': closedOldPull,
          'cncf-mission/caddy-2-b': openPull,
        },
      }),
    )

    const main = await loadMain()
    await main()

    expect(consoleLogSpy).toHaveBeenCalledWith('Found 2 cncf-mission/* refs on origin')
    expect(consoleLogSpy).toHaveBeenCalledWith('Deletable: 1')
    expect(consoleLogSpy).toHaveBeenCalledWith(
      '  [closed-unmerged-pr] cncf-mission/clickhouse-1-a',
    )
    expect(consoleLogSpy).toHaveBeenCalledWith('Dry run (default): no refs deleted. Re-run with --apply to delete the dead refs.')
    // No git push --delete argv was ever issued.
    const pushes = execFileSyncMock.mock.calls.filter((c) => c[1][0] === 'push')
    expect(pushes).toEqual([])
    const records = emittedSummary()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      event: 'mission-branch-sweep-summary',
      mode: 'dry-run',
      total: 2,
      deletable: 1,
      deleted: 0,
      failed: 0,
      kept: 1,
    })
  })

  it('deletes the classified refs under --apply and records deleted counts', async () => {
    process.argv.push('--apply')
    try {
      execFileSyncMock.mockImplementation(
        makeExecStub({
          lsRemote: LS_REMOTE_TWO,
          pulls: {
            'cncf-mission/clickhouse-1-a': closedOldPull,
            'cncf-mission/caddy-2-b': openPull,
          },
          deletes: { 'cncf-mission/clickhouse-1-a': '' },
        }),
      )

      const main = await loadMain()
      await main()

      const pushes = execFileSyncMock.mock.calls.filter((c) => c[1][0] === 'push')
      expect(pushes).toHaveLength(1)
      expect(pushes[0][1]).toEqual(['push', 'origin', '--delete', 'cncf-mission/clickhouse-1-a'])
      expect(consoleLogSpy).toHaveBeenCalledWith(
        '  deleted [closed-unmerged-pr] cncf-mission/clickhouse-1-a',
      )
      expect(consoleLogSpy).toHaveBeenCalledWith('Applied: 1 deleted, 0 failed, 1 kept')
      const records = emittedSummary()
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({
        event: 'mission-branch-sweep-summary',
        mode: 'apply',
        total: 2,
        deletable: 1,
        deleted: 1,
        failed: 0,
        kept: 1,
      })
    } finally {
      process.argv.pop()
    }
  })

  it('reports a failed delete and keeps counting (never retried in-run)', async () => {
    process.argv.push('--apply')
    try {
      execFileSyncMock.mockImplementation(
        makeExecStub({
          lsRemote: LS_REMOTE_TWO,
          pulls: {
            'cncf-mission/clickhouse-1-a': closedOldPull,
            'cncf-mission/caddy-2-b': openPull,
          },
          deletes: {
            'cncf-mission/clickhouse-1-a': new Error('remote ref lock held'),
          },
        }),
      )

      const main = await loadMain()
      await main()

      expect(consoleLogSpy).toHaveBeenCalledWith('Applied: 0 deleted, 1 failed, 1 kept')
      const records = emittedSummary()
      expect(records[0]).toMatchObject({
        mode: 'apply',
        deleted: 0,
        failed: 1,
        kept: 1,
      })
    } finally {
      process.argv.pop()
    }
  })

  it('keeps a branch whose pulls lookup fails (never deletes on unknown)', async () => {
    execFileSyncMock.mockImplementation(
      makeExecStub({
        lsRemote: LS_REMOTE_TWO,
        pulls: {
          'cncf-mission/clickhouse-1-a': closedOldPull,
          'cncf-mission/caddy-2-b': new Error('gh: rate limit'),
        },
      }),
    )

    const main = await loadMain()
    await main()

    expect(consoleLogSpy).toHaveBeenCalledWith('Kept: 1')
    expect(consoleLogSpy).toHaveBeenCalledWith('  lookup-failed:gh: rate limit: 1')
    const records = emittedSummary()
    expect(records[0]).toMatchObject({ mode: 'dry-run', total: 2, deletable: 1, kept: 1 })
  })

  it('honors SWEEP_GRACE_HOURS as a wider window that keeps a fresh close', async () => {
    // Closed 1h ago: inside the default 24h window, and still inside a
    // 168h (one-week) window.
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    process.env.SWEEP_GRACE_HOURS = '168'
    execFileSyncMock.mockImplementation(
      makeExecStub({
        lsRemote: LS_REMOTE_TWO,
        pulls: {
          'cncf-mission/clickhouse-1-a': JSON.stringify([
            { state: 'closed', closed_at: oneHourAgo, merged_at: null },
          ]),
          'cncf-mission/caddy-2-b': openPull,
        },
      }),
    )

    const main = await loadMain()
    await main()

    expect(consoleLogSpy).toHaveBeenCalledWith('Deletable: 0')
    expect(consoleLogSpy).toHaveBeenCalledWith('Kept: 2')
  })
})
