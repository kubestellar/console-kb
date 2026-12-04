/**
 * Prerequisites-consistency invariants for the machine-generated CNCF
 * install missions under `fixes/cncf-install/`.
 *
 * Scope: every `fixes/cncf-install/*.json` that declares a structured
 * `prerequisites.kubernetes` constraint. The hand-authored catalog has
 * scripts/__tests__/hand-authored-fix-catalog-invariants.test.mjs; the
 * cncf-install tree was excluded there (MACHINE_GENERATED_DIRS) because it
 * has its own generation pipeline — but nothing checked the *shipped*
 * generator output for the two drift classes that actually reached users
 * (kubestellar/console-kb#3953, #3960, #3961):
 *
 *   1. Constraint/description contradiction — `prerequisites.kubernetes`
 *      says one floor while `prerequisites.description` quotes a different
 *      "version X or higher". A user reading the prose picks the wrong
 *      cluster size; the console pre-flight gate reads the structured
 *      field and the two disagree (knative-eventing shipped ">=1.28" vs
 *      "1.24 or higher" for months).
 *   2. Phantom tool requirement — the description names Helm while the
 *      mission body contains no `helm` invocation and `tools` omits it
 *      (envoy, keylime, operator-framework, trickster, carina). Users
 *      without Helm abandon missions that never needed it.
 *
 * The generator writes these files once and the enrichment pass
 * (scripts/enrich-install-missions.mjs) rewrites them in place, so a
 * silent drift in either source propagates to 200+ shipped missions with
 * no CI signal. This suite is that signal.
 *
 * Failures list the offending file plus the extracted evidence so a red
 * run is actionable without re-running the audit by hand.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(__filename), '../..')
const INSTALL_DIR = path.join(REPO_ROOT, 'fixes/cncf-install')

const HELM_COMMAND_RE = /\bhelm\s+(install|uninstall|upgrade|repo|template|get|pull|show)\b/i

function discoverInstallMissions(dir, relRoot = '') {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relRoot ? `${relRoot}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...discoverInstallMissions(path.join(dir, entry.name), rel))
    } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'index.json') {
      out.push({
        absPath: path.join(dir, entry.name),
        repoRelPath: `fixes/cncf-install/${rel}`,
      })
    }
  }
  return out
}

describe('cncf-install prerequisites consistency', () => {
  const MISSIONS = discoverInstallMissions(INSTALL_DIR)

  it('discovers the cncf-install catalog', () => {
    expect(MISSIONS.length).toBeGreaterThan(100)
  })

  it('every mission with a structured kubernetes constraint quotes the same floor in its description', () => {
    const drift = []
    for (const m of MISSIONS) {
      let d
      try {
        d = JSON.parse(fs.readFileSync(m.absPath, 'utf8'))
      } catch {
        continue // malformed JSON is reported by the fuzz suites
      }
      const constraint = d?.prerequisites?.kubernetes
      const description = d?.prerequisites?.description
      if (typeof constraint !== 'string' || typeof description !== 'string') continue
      const match = constraint.match(/^>=\s*(\d+\.\d+)/)
      if (!match) continue
      const floor = match[1]
      // "version 1.24 or higher", "Kubernetes 1.24+", "1.24 or later" — but NOT
      // tool versions like "Helm 3.8+" or runtime versions like "containerd 2.0+".
      // Anchor the number to Kubernetes/cluster/version phrasing.
      const quoted = [
        ...description.matchAll(
          /(?:kubernetes|k8s|version)\s+(?:version\s+)?(\d+\.\d+)(?:\.\d+)?\s*(?:\+|or\s+(?:higher|later))/gi,
        ),
      ].map((x) => x[1])
      if (quoted.length > 0 && !quoted.includes(floor)) {
        drift.push({
          file: m.repoRelPath,
          constraint,
          quoted: [...new Set(quoted)],
        })
      }
    }
    expect(drift, JSON.stringify(drift, null, 2)).toEqual([])
  })

  it('no mission requires Helm in its description without using Helm or declaring it in tools', () => {
    const phantom = []
    for (const m of MISSIONS) {
      let d
      try {
        d = JSON.parse(fs.readFileSync(m.absPath, 'utf8'))
      } catch {
        continue
      }
      const description = d?.prerequisites?.description
      const tools = d?.prerequisites?.tools
      if (typeof description !== 'string' || !/\bhelm\b/i.test(description)) continue
      const declaresHelm = Array.isArray(tools) && tools.some((t) => t.toLowerCase() === 'helm')
      const usesHelm = HELM_COMMAND_RE.test(JSON.stringify(d?.mission ?? {}))
      if (!declaresHelm && !usesHelm) {
        phantom.push(m.repoRelPath)
      }
    }
    expect(phantom, JSON.stringify(phantom, null, 2)).toEqual([])
  })
})
