#!/usr/bin/env node
/**
 * CLI entry point for the cncf-mission/* branch sweeper
 * (kubestellar/console-kb#4571).
 *
 * Every mission PR the auto-merge rejects leaves its `cncf-mission/*`
 * branch on origin forever - the merge path alone deletes branches, so
 * the 78-head closed-unmerged population (plus the 7 merged-but-present
 * heads whose `--delete-branch` failed or raced) grows by one ref per
 * rejected mission, and a dead ref's name collides with the next PR the
 * generator would cut for the same upstream issue (branch names are
 * deterministic from the upstream ID).
 *
 * This script enumerates the `cncf-mission/*` refs on origin, classifies
 * each against its PR record through the pulls API, and deletes the dead
 * ones. It is DRY-RUN BY DEFAULT: without `--apply` it lists the
 * candidates and exits 0 without touching a single ref. Deletion uses
 * `git push origin --delete` with execFileSync argument arrays (never a
 * string-interpolated shell line), so branch names can never be
 * interpreted as shell metacharacters.
 *
 * Classification and deletion safety live in `lib/mission-branch-sweep.mjs`
 * (pure, unit-tested). An unknown PR state, a failed pulls lookup, or an
 * unparsable close time NEVER deletes - the same never-delete-on-unknown
 * polarity the patrol modes carry.
 *
 * The workflow wiring for a scheduled run lives under `.github/workflows/`
 * (the workflow half, for a workflows-capable lane or a human); this
 * script answers both the standing sweep and #4557 finding 9's bulk-delete
 * motion with an auditable `--apply`.
 *
 * Usage:
 *   node scripts/sweep-mission-branches.mjs            # dry-run (default)
 *   node scripts/sweep-mission-branches.mjs --apply    # delete dead refs
 *
 * Env:
 *   SWEEP_GRACE_HOURS - grace window in hours (default 24); a branch whose
 *                       PR closed inside the window is left alone
 *   GITHUB_REPOSITORY - owner/repo, used for the pulls API lookup
 *   GH_TOKEN          - token for `gh api` (the pulls lookup only)
 */
import { execFileSync } from 'child_process'
import {
  classifyMissionBranch,
  parsePullsLookup,
  missionBranchNames,
  DEFAULT_GRACE_MS,
} from './lib/mission-branch-sweep.mjs'
import { createLogger } from './lib/logger.mjs'
const log = createLogger('sweep-mission-branches')

const APPLY = process.argv.includes('--apply')

function graceMsFromEnv() {
  const raw = process.env.SWEEP_GRACE_HOURS
  if (!raw) return DEFAULT_GRACE_MS
  const hours = Number(raw)
  if (!Number.isFinite(hours) || hours < 0) {
    console.error(`SWEEP_GRACE_HOURS must be a non-negative number, got: ${raw}`)
    process.exit(1)
  }
  return hours * 60 * 60 * 1000
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8' })
}

function lookUpPull(owner, repo, branch) {
  // state=all so a closed/merged PR is found exactly like an open one;
  // `gh api` throws on HTTP errors, which the caller treats as "unknown".
  const out = gh([
    'api',
    `repos/${owner}/${repo}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all&per_page=1`,
  ])
  return parsePullsLookup(out)
}

export async function main() {
  const startedAt = Date.now()
  const [owner, repo] = (process.env.GITHUB_REPOSITORY || '').split('/')
  if (!owner || !repo) {
    console.error('GITHUB_REPOSITORY must be set to owner/repo for the pulls lookup')
    process.exit(1)
  }
  const graceMs = graceMsFromEnv()

  const lsRemote = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/cncf-mission/*'], {
    encoding: 'utf8',
  })
  const branches = missionBranchNames(lsRemote)
  console.log(`Found ${branches.length} cncf-mission/* refs on origin`)

  const deletable = []
  const kept = {}
  for (const branch of branches) {
    let pr
    try {
      pr = lookUpPull(owner, repo, branch)
    } catch (err) {
      // A failed lookup is an unknown, never a deletion.
      kept[branch] = `lookup-failed:${err.message.slice(0, 80)}`
      continue
    }
    const verdict = classifyMissionBranch(branch, pr, Date.now(), graceMs)
    if (verdict.deletable) {
      deletable.push({ branch, reason: verdict.reason })
    } else {
      kept[branch] = verdict.reason
    }
  }

  const reasonCounts = {}
  for (const reason of Object.values(kept)) {
    reasonCounts[reason] = (reasonCounts[reason] || 0) + 1
  }

  console.log(`Deletable: ${deletable.length}`)
  for (const { branch, reason } of deletable) {
    console.log(`  [${reason}] ${branch}`)
  }
  console.log(`Kept: ${Object.keys(kept).length}`)
  for (const [reason, count] of Object.entries(reasonCounts)) {
    console.log(`  ${reason}: ${count}`)
  }

  if (!APPLY) {
    console.log('Dry run (default): no refs deleted. Re-run with --apply to delete the dead refs.')
    // deleted/failed ride the dry-run record too (both 0 - a dry run
    // deletes nothing) so the two modes share one record shape and the
    // KNOWN_EVENTS table renders no absent-field rows.
    log.summary('mission-branch-sweep-summary', {
      mode: 'dry-run',
      total: branches.length,
      deletable: deletable.length,
      deleted: 0,
      failed: 0,
      kept: Object.keys(kept).length,
      durationMs: Date.now() - startedAt,
    })
    return
  }

  let deleted = 0
  let failed = 0
  for (const { branch, reason } of deletable) {
    try {
      execFileSync('git', ['push', 'origin', '--delete', branch], { encoding: 'utf8' })
      console.log(`  deleted [${reason}] ${branch}`)
      deleted++
    } catch (err) {
      // A failed delete is reported, never retried in-run (the next run
      // re-classifies the ref from scratch).
      console.error(`  FAILED to delete ${branch}: ${err.message.slice(0, 120)}`)
      failed++
    }
  }
  console.log(`Applied: ${deleted} deleted, ${failed} failed, ${Object.keys(kept).length} kept`)
  log.summary('mission-branch-sweep-summary', {
    mode: 'apply',
    total: branches.length,
    deletable: deletable.length,
    deleted,
    failed,
    kept: Object.keys(kept).length,
    durationMs: Date.now() - startedAt,
  })
}

const invokedDirectly = import.meta.url === `file://${process.argv[1]}`
if (invokedDirectly) {
  main().catch((err) => {
    log.error(err)
    process.exit(1)
  })
}
