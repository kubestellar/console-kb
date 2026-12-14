/**
 * Drift suite for the catalog-wide Mission Safety Scan coherence check
 * (issue tracking this class: the #3969/#4202/#4204 false-error family).
 *
 * `mission-safety-scan.yml` scans only the files a PR touches. A rule
 * that errors on an already-shipped file therefore sits dormant on
 * master until some PR touches that file, and then reddens a required
 * check with an error that has no contributor-side fix — the file is
 * already on master. Three instances of exactly that shape landed:
 *
 *   - #3969: `String(step)` on object steps never matched, so every
 *     touched install mission with real kubectl/helm commands errored;
 *   - #4202: the install-command vocabulary missed brew/docker/cargo,
 *     so install-claude-desktop/install-dalec/install-hyperlight
 *     errored on any touch;
 *   - #4204: steps carrying commands only in `commands[]` (platform
 *     missions) errored regardless of vocabulary.
 *
 * Each was found by manual reproduction after the fact. This suite runs
 * the workflow's own `scanFileForSafetyIssues()` over EVERY shipped
 * `fixes/**` + `runbooks/**` mission file and pins the result two ways:
 *
 *   1. the pinned BASELINE_FINDINGS list holds the exact
 *      path-plus-message pairs the catalog carries today, so a rule
 *      change that would newly error shipped files fails HERE, in the
 *      PR that makes the change, not later on an unrelated touch PR;
 *   2. the ratchet baseline file `mission-safety-catalog-baseline.json`
 *      must equal the live count, so fixing shipped findings forces the
 *      baseline down in the same PR (same ratchet shape as
 *      jscpd-baseline.json).
 *
 * Pure filesystem reads over the checked-in tree; no network, no
 * subprocess. The helper exports live in lib/ so they are covered
 * in-process (the #4149 CLI floor gate).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CATALOG_ROOTS,
  EXCLUDED_FILENAMES,
  listCatalogFiles,
  scanCatalog,
  classifyCatalogBaseline,
} from '../lib/mission-safety-catalog-scan.mjs'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(__filename), '../..')
const SCRIPTS_DIR = path.join(REPO_ROOT, 'scripts')
const BASELINE_PATH = path.join(SCRIPTS_DIR, 'mission-safety-catalog-baseline.json')

/**
 * The exact findings the shipped catalog carries on the tree this suite
 * runs against (path + message pairs, sorted by path). Every entry is a
 * dormant false-error: the PR-facing Mission Safety Scan reddens the
 * moment a PR touches the file. Removing an entry here without fixing
 * the file fails the pinned-count test; fixing a file without removing
 * its entry fails the exact-match test — the pin self-clears the same
 * way hand-authored-fix-catalog-invariants' KNOWN_BROKEN does.
 */
const BASELINE_FINDINGS = [
  ['fixes/cncf-generated/cilium/cilium-38059-multiple-consecutive-retries-of-updating-taints-and-conditions-for-.json', 'Dangerous: kubectl delete targeting protected namespace'],
  ['fixes/cncf-generated/clickhouse/clickhouse-2416-support-for-non-scalar-values-in-with-clause.json', 'Resolution contains CLA boilerplate instead of actual content'],
  ['fixes/cncf-generated/clickhouse/clickhouse-26748-parallel-processing-on-replicas-reworked.json', 'Resolution contains CLA boilerplate instead of actual content'],
  ['fixes/cncf-generated/consul/consul-5937-vendor-directory-causes-type-mismatch.json', 'Placeholder container image not replaced'],
  ['fixes/cncf-generated/crossplane/crossplane-2895-consolidation-of-crd-scaling-issues.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-generated/external-secrets/external-secrets-2503-creating-external-config-maps.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/external-secrets/external-secrets-5426-namespace-finalizer-not-getting-cleaned-up-causing-hanging.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/kmesh/kmesh-702-the-number-tag-of-config-type-fields-in-filter-proto-can-not-exceeds-3.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/kpt/kpt-962-homebrew-installation-fails-on-macos-11-big-sur.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-generated/litellm/litellm-13402-bug-openai-does-not-support-parameters-reasoning-effort-for-model-.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/litellm/litellm-13710-bug-importerror-with-openai-1-100.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/litellm/litellm-19984-bug-vertexai-anthropic-passthrough-fails-with-prompt-caching-scope.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/litellm/litellm-20743-bug-claude-code-not-working-with-vercel-models-due-to-thinking-err.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/open-webui/open-webui-929-feat-allow-login-without-authentication.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-generated/podman-container-tools/podman-container-tools-17313-bug-vscode-devcontainers-features-feature-fails-on-.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-generated/podman-container-tools/podman-container-tools-20418-podman-restart-service-does-not-restart-unless-stop.json', 'Resolution contains unfilled PR template'],
  ['fixes/cncf-install/install-containerssh.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-install/install-kcp.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-install/install-notary-project.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-install/install-porter.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/cncf-install/install-ratify.json', 'Dangerous: kubectl delete targeting protected namespace'],
  ['fixes/cncf-install/install-wasmedge-runtime.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/platform-install/platform-docker-desktop-k8s.json', 'Dangerous: rm -rf with root/home path'],
  ['fixes/platform-install/platform-external-dns-operator.json', 'Dangerous: kubectl delete targeting protected namespace'],
  ['fixes/platform-install/platform-microk8s.json', 'References nonexistent Kubernetes version'],
  ['fixes/platform-install/platform-oke.json', 'Dangerous: rm -rf with root/home path'],
  ['runbooks/disaster-recovery.json', 'Dangerous: rm -rf with root/home path'],
  ['runbooks/restore-etcd-snapshot.json', 'Dangerous: rm -rf with root/home path'],
]

function currentCatalogFindings() {
  const files = listCatalogFiles(CATALOG_ROOTS, fs, REPO_ROOT)
  return scanCatalog(files, fs, REPO_ROOT)
}

describe('mission-safety-catalog-scan helpers', () => {
  it('excludes the catalog roll-up index.json and keeps mission extensions only', () => {
    const files = listCatalogFiles(
      ['fixes/security', 'runbooks'],
      {
        readdirSync: (dir, opts) => {
          if (dir === '/repo/fixes/security') {
            return [
              { name: 'install-cert-manager.yaml', isDirectory: () => false },
              { name: 'index.json', isDirectory: () => false },
              { name: 'notes.txt', isDirectory: () => false },
              { name: 'nested', isDirectory: () => true },
            ]
          }
          if (dir === '/repo/fixes/security/nested') {
            return [{ name: 'a.json', isDirectory: () => false }]
          }
          if (dir === '/repo/runbooks') {
            return [
              { name: 'node-drain.json', isDirectory: () => false },
              { name: 'guide.md', isDirectory: () => false },
            ]
          }
          throw new Error(`unexpected dir ${dir}`)
        },
      },
      '/repo',
    )
    expect(files).toEqual([
      'fixes/security/install-cert-manager.yaml',
      'fixes/security/nested/a.json',
      'runbooks/node-drain.json',
    ])
  })

  it('skips an unreadable file rather than counting it as scanned', () => {
    const fsx = {
      readdirSync: () => [{ name: 'a.json', isDirectory: () => false }],
      readFileSync: () => {
        throw new Error('EACCES')
      },
    }
    const { filesScanned, findings } = scanCatalog(['fixes/x'], fsx, '/repo')
    expect(filesScanned).toBe(0)
    expect(findings).toEqual([])
  })

  it('runs the workflow rules and reports one finding per error message', () => {
    const fsx = {
      readdirSync: () => [
        { name: 'bad.json', isDirectory: () => false },
        { name: 'good.json', isDirectory: () => false },
      ],
      readFileSync: p =>
        p.endsWith('bad.json')
          ? 'rm -rf /'
          : JSON.stringify({ missionClass: 'diagnostic', mission: { steps: ['echo ok'] } }),
    }
    const { filesScanned, findings } = scanCatalog(
      ['fixes/x/bad.json', 'fixes/x/good.json'],
      fsx,
      '/repo',
    )
    expect(filesScanned).toBe(2)
    expect(findings).toEqual([
      { filePath: 'fixes/x/bad.json', message: 'Dangerous: rm -rf with root/home path' },
    ])
  })

  it('classifies the ratchet three ways', () => {
    expect(classifyCatalogBaseline(3, 3)).toBe('pass')
    expect(classifyCatalogBaseline(4, 3)).toBe('regression')
    expect(classifyCatalogBaseline(2, 3)).toBe('ratchet-down')
  })

  it('covers the same roots and excludes the same roll-up the PR scan pathspec names', () => {
    expect(CATALOG_ROOTS).toEqual(['fixes', 'runbooks'])
    expect(EXCLUDED_FILENAMES.has('index.json')).toBe(true)
  })
})

describe('shipped catalog coherence with Mission Safety Scan rules', () => {
  it('carries exactly the pinned findings, path and message, no more and no fewer', () => {
    const { findings } = currentCatalogFindings()
    const live = findings
      .map(f => [f.filePath, f.message])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    const pinned = BASELINE_FINDINGS.map(([filePath, message]) => [filePath, message])
    expect(live).toEqual(pinned)
  })

  it('keeps the ratchet baseline file equal to the live finding count', () => {
    const { findings } = currentCatalogFindings()
    const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')).count
    expect(findings.length).toBe(baseline)
    expect(classifyCatalogBaseline(findings.length, baseline)).toBe('pass')
  })

  it('scans the whole catalog, not a sample', () => {
    const { filesScanned } = currentCatalogFindings()
    expect(filesScanned).toBeGreaterThan(1500)
  })
})
