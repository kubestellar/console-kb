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
