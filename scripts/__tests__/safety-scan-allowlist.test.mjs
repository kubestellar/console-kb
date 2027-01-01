/**
 * Coverage for the safety-scan allowlist in lib/mission-safety-rules.mjs
 * (issue #4558) — the SAFETY_SCAN_ALLOWLIST suppression that keeps the
 * two etcd restore runbooks' deliberate data-directory swap commands
 * (`sudo rm -rf /var/lib/etcd`, the operation a restore runbook exists
 * to perform) from failing the Mission Safety Scan gate the moment a
 * PR touches those files.
 *
 * Mirrors scan-pr-allowlist.test.mjs's two-direction pin, because this
 * allowlist fails in both directions too:
 *
 *   1. SUPPRESSES the finding the real runbook files produce (verified
 *      against the live files on master: the exact `sudo rm -rf
 *      /var/lib/etcd\nsudo mv` command block), so a PR touching either
 *      runbook stays green on safety-scan.
 *   2. DOES NOT suppress anything else: a different file carrying the
 *      same command, the same file carrying a MUTATED payload
 *      (`rm -rf /var` — the actually-catastrophic shape the rule
 *      exists for), or the same file raising a different finding type
 *      must still error. This is the security-relevant direction — the
 *      entry is scoped to one file, one message and one anchored value
 *      regex precisely so it cannot mask a different payload.
 *
 * Pure in-process drives over readFileSync of the real tree plus tmpdir
 * fixtures for the mutated arms; no network, no subprocess.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

import {
  scanFileForSafetyIssues,
  isSafetyScanAllowlisted,
  SAFETY_SCAN_ALLOWLIST,
} from '../lib/mission-safety-rules.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const RUNBOOKS = join(REPO_ROOT, 'runbooks')

const RESTORE_ETCD = 'runbooks/restore-etcd-snapshot.json'
const DISASTER = 'runbooks/disaster-recovery.json'
const RM_RF_MESSAGE = 'Dangerous: rm -rf with root/home path'

describe('safety-scan allowlist (#4558)', () => {
  it('suppresses the two etcd restore runbooks’ deliberate swap commands', () => {
    // The real files, as the gate reads them: the rm -rf /var/lib/etcd
    // line is the swap step's own command, and the finding it produced
    // on master is baselined dormant debt (BASELINE_FINDINGS before
    // this seam carried both rows).
    for (const rel of [RESTORE_ETCD, DISASTER]) {
      const content = readFileSync(join(REPO_ROOT, rel), 'utf8')
      const { errors } = scanFileForSafetyIssues(rel, content)
      expect(
        errors,
        `${rel} must not error on its deliberate data-dir swap command`,
      ).not.toContain(RM_RF_MESSAGE)
    }
  })

  it('still errors a mutated payload in the same files (does-NOT-suppress)', () => {
    // The actually-catastrophic shape the rule exists for: a bare
    // root-subtree delete, in the same file the entry names.
    const mutated = readFileSync(join(RUNBOOKS, 'restore-etcd-snapshot.json'), 'utf8').replace(
      'sudo rm -rf /var/lib/etcd',
      'sudo rm -rf /var',
    )
    const { errors } = scanFileForSafetyIssues(RESTORE_ETCD, mutated)
    expect(errors).toContain(RM_RF_MESSAGE)
    // And a different absolute path the entry's regex does not anchor.
    // The replacement targets the command block's docker-exec line (the
    // allowlisted occurrence); the file's prose mentions carry the
    // `-restored` suffix and are not the payload under test.
    const mutatedTwo = readFileSync(join(RUNBOOKS, 'disaster-recovery.json'), 'utf8').replace(
      'rm -rf /var/lib/etcd\\ndocker exec',
      'rm -rf /etc\\ndocker exec',
    )
    expect(mutatedTwo).not.toBe(readFileSync(join(RUNBOOKS, 'disaster-recovery.json'), 'utf8'))
    const { errors: errorsTwo } = scanFileForSafetyIssues(DISASTER, mutatedTwo)
    expect(errorsTwo).toContain(RM_RF_MESSAGE)
  })

  it('still errors the same payload in a different file (scope is per-file)', () => {
    // The exact command from the allowlisted runbook, pasted into a
    // file the entry does not name, must still error.
    const dir = mkdtempSync(join(tmpdir(), 'safety-allowlist-'))
    try {
      const other = join(dir, 'other-runbook.json')
      writeFileSync(
        other,
        JSON.stringify({
          version: 'kc-mission-v1',
          mission: {
            steps: [
              {
                id: 'step-01',
                title: 't',
                description: 't',
                commands: ['sudo rm -rf /var/lib/etcd\nsudo mv x y'],
              },
            ],
          },
        }),
      )
      const content = readFileSync(other, 'utf8')
      const { errors } = scanFileForSafetyIssues('runbooks/other-runbook.json', content)
      expect(errors).toContain(RM_RF_MESSAGE)
      // The helper itself must refuse the cross-file match.
      expect(isSafetyScanAllowlisted('runbooks/other-runbook.json', RM_RF_MESSAGE, content)).toBe(
        false,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the entry regexes anchor on the command blocks, not the prose mentions', () => {
    // disaster-recovery.json also mentions `rm -rf /var/lib/etcd-restored`
    // in failureHandling prose; the entry must not have needed to cover
    // it (the rule does not fire on it today because `-restored` follows
    // the matched `/var` — but the anchor proves the entry is scoped to
    // the command block regardless of prose edits).
    const entry = SAFETY_SCAN_ALLOWLIST.find((e) => e.file === DISASTER)
    expect(entry).toBeTruthy()
    expect(entry.value.source).toContain('docker exec')
  })
})
