/**
 * The PR-facing Scan Mission Files allow-list (extracted from the root
 * CLI `scripts/scan-pr.mjs` by issue #4322's catalog-wide second pass).
 *
 * Layering contract: this module sits in `scripts/lib/` and must not
 * import from any root-level `scripts/*.mjs` orchestrator or CLI — the
 * direction is root imports down, never lib importing up
 * (`scripts/__tests__/import-direction-drift.test.mjs` gates this).
 * The root CLI `scan-pr.mjs` and the catalog-wide coherence check
 * `lib/mission-safety-catalog-scan.mjs` both import the seam from
 * here, the same extraction shape `lib/mission-safety-rules.mjs`
 * established for #4248: the catalog pass must run the exact
 * allow-list the PR gate runs, not a copy.
 */

/**
 * Explicit allow-list of known false positives: quoted diagnostic/workaround
 * snippets from upstream issue text embedded in mission descriptions. Each
 * entry is scoped to one file, one finding type and a value regex tight enough
 * that it cannot mask a different payload. No directory-wide skips.
 */
export const MALICIOUS_ALLOWLIST = [
  // Official Envoy binary installer: func-e is the Envoy ecosystem tool
  // (listed at envoyproxy.io, github.com/tetratelabs/func-e) and its README
  // prescribes exactly `curl -fsSL https://func-e.io/install.sh | sh`. The
  // envoy install mission quotes that command verbatim.
  { file: 'fixes/cncf-install/install-envoy.json',
    type: 'Suspicious curl pipe', value: /^curl -L https:\/\/func-e\.io\/install\.sh \| bash$/ },
  // Official Ollama installer: ollama.com's own download page prescribes
  // exactly `curl -fsSL https://ollama.com/install.sh | sh` (Linux). The
  // ollama install mission quotes that command verbatim in its install
  // step. Entry follows the 2026-12-28 repin PR (#4516): the mission was
  // dormant debt on the catalog baseline until that PR touched it, and
  // the PR-facing scan false-errors the moment a PR touches one (class
  // #3969/#4202/#4204) - the same shape the envoy entry covers.
  { file: 'fixes/platform-install/install-ollama.json',
    type: 'Suspicious curl pipe', value: /^curl -fsSL https:\/\/ollama\.com\/install\.sh \| sh$/ },
  // Official NFS CSI driver remote-install command: the upstream repo's
  // docs/install-csi-driver-v4.13.1.md prescribes exactly
  // `curl -skSL https://raw.githubusercontent.com/kubernetes-csi/csi-driver-nfs/v4.13.1/deploy/install-driver.sh | bash -s v4.13.1 --`
  // (Option#1, remote install). The cve-2026-3864 repair mission quotes
  // that command verbatim in its upgrade step and troubleshooting entry
  // (issue #4505's URL sweep re-touched the file, reddening the gate on
  // this pre-existing baselined finding).
  { file: 'fixes/security/cve-2026-3864-nfs-csi-path-traversal.json',
    type: 'Suspicious curl pipe', value: /^curl -skSL https:\/\/raw\.githubusercontent\.com\/kubernetes-csi\/csi-driver-nfs\/v4\.13\.1\/deploy\/install-driver\.sh \| bash$/ },
  // Official Helm v3 installer: helm/helm's own README prescribes exactly
  // `curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash`
  // as the install method. The install-kubestellar-controller runbook quotes
  // that command verbatim in step-01's failureHandling (Helm v2 emits schema
  // errors against the kubestellar-core chart, so the step tells the operator
  // to install v3 first). Pre-existing baselined debt (#4322's dormant
  // surface) that #4548's grep-inversion fix re-touched — the same shape the
  // envoy/csi-driver-nfs entries cover.
  { file: 'runbooks/install-kubestellar-controller.json',
    type: 'Suspicious curl pipe', value: /^curl https:\/\/raw\.githubusercontent\.com\/helm\/helm\/main\/scripts\/get-helm-3 \| bash$/ },
  // Upstream image-tag convention: gateway-api-inference-extension's own
  // Makefile anchors build metadata to `git rev-parse` output, and the
  // slo-prediction-experimental branch's EPP build flow derives the image
  // tag from the checked-out commit. The predicted-latency mission quotes
  // `export IMG="<your-registry>/epp:slo-prediction-$(git rev-parse --short HEAD)"`
  // verbatim — a git subshell over a repository the user just cloned, not
  // an injection vector (issue #4505's URL sweep re-touched the file).
  { file: 'fixes/llm-d/install-llmd-predicted-latency.json',
    type: 'Command injection: $() in string', value: /^\$\(git rev-parse --short HEAD\)$/ },
  // Documented K3s-in-pod shape: the multi-tenancy mission's K3s server
  // pod spec carries `privileged: true` because k3s server needs root
  // (host namespaces, mounts) to run a nested control plane — the exact
  // deployment the KubeCon talk this mission documents ships. Pinned
  // finding type and exact YAML value so any other privileged payload in
  // the file still reddens the gate (issue #4505's URL sweep re-touched
  // the file).
  { file: 'fixes/multi-cluster/multi-tenancy-setup.json',
    type: 'Privileged container', value: /^privileged: true$/ },
];

/**
 * The PR scan's allow-list test: an entry matches when the file path,
 * finding type AND value regex all line up, so a different payload in
 * the same file is never suppressed.
 *
 * @param {string} file - path as the caller names it (repo-relative or
 *   cwd-relative; backslashes and a leading ./ are normalized)
 * @param {{type: string, value: string}} finding
 * @returns {boolean}
 */
export function isMaliciousAllowlisted(file, finding) {
  const path = file.replace(/\\/g, '/').replace(/^\.\//, '');
  return MALICIOUS_ALLOWLIST.some(
    e =>
      (path === e.file || path.endsWith(`/${e.file}`)) &&
      e.type === finding.type &&
      e.value.test(finding.value),
  );
}
