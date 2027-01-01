/**
 * The pure Mission Safety Scan rule seam: `scanFileForSafetyIssues` plus
 * the rule tables it consults, extracted from the root CLI
 * `scripts/mission-safety-scan.mjs` (issue #4248).
 *
 * Layering contract: this module sits in `scripts/lib/` and must not
 * import from any root-level `scripts/*.mjs` orchestrator or CLI — the
 * direction is root imports down, never lib importing up. The gate that
 * enforces this for every module under `scripts/` is
 * `scripts/__tests__/import-direction-drift.test.mjs`; this header's
 * prose rule gained an enforcement point when that suite landed
 * (the same inversion #3529 and #3559 performed for earlier instances
 * of the reverse-import anti-pattern).
 *
 * The extraction exists because `lib/mission-safety-catalog-scan.mjs`
 * (the catalog-wide coherence check from #4236) must run the exact
 * function the PR-facing gate runs, not a copy — previously it imported
 * `scanFileForSafetyIssues` back up from the root CLI file, inverting
 * the layering. Both that module and the root CLI now import the seam
 * from here.
 *
 * Kept pure (no I/O, no process.exit, no logger) so both callers and
 * the unit tests can drive it in-process (the #4149 CLI floor gate).
 */
import { parse as parseYaml } from 'yaml'
import { CURL_PIPE_TO_SHELL, WGET_PIPE_TO_SHELL } from './shell-interpreters.mjs'

/**
 * Official curl|bash source hosts allow-listed by the original bash
 * check (only used to decide whether to emit a warning).
 */
// Note on the `raw.githubusercontent.com/...` entry: this host is only
// allow-listed for the specific upstream orgs whose official installers are
// referenced by shipped `fixes/**` today. A bare `raw.githubusercontent.com`
// match would accept scripts from ANY GitHub account (issue #3392), giving
// an attacker who seeds a public discussion source a trivial way to sneak
// `curl … | bash` past the safety scan.
export const OFFICIAL_CURL_BASH_HOSTS = new RegExp(
  [
    'get\\.k3s\\.io',
    'aka\\.ms\\/',
    'sdk\\.cloud\\.google',
    'clis\\.cloud\\.ibm',
    'ollama\\.com',
    'get\\.rke2\\.io',
    'raw\\.githubusercontent\\.com\\/(wasmcloud|WasmEdge|kube-burner)\\/',
    'cdn\\.porter\\.sh',
    'istio\\.io',
    'oss\\.kubeclipper\\.io',
  ].join('|'),
  'i',
)

/**
 * Attempts to parse `content` as a kc-mission-v1 document (JSON, falling
 * back to YAML) and returns its parsed steps as an array of strings, or
 * `null` if it cannot be parsed / has no steps. Mirrors the inline
 * Python `load_mission()` helper from the original bash check.
 */
export function tryLoadMissionSteps(content) {
  let data
  try {
    data = JSON.parse(content)
  } catch {
    try {
      data = parseYaml(content)
    } catch {
      return null
    }
  }
  if (!data || typeof data !== 'object') return null
  return { missionClass: data.missionClass, steps: data?.mission?.steps ?? [] }
}

/**
 * Explicit allow-list for the safety-scan rules: the same shape and
 * the same discipline as `lib/malicious-allowlist.mjs` (which serves
 * the Scan Mission Files gate), for findings raised by
 * `scanFileForSafetyIssues` (which serves the Mission Safety Scan
 * gate). Each entry is scoped to one file, one finding message and a
 * value regex over the file content tight enough that it cannot mask
 * a different payload: a mutated command in the same file still
 * fails. No directory-wide skips.
 *
 * Why this seam exists: `mission-safety-scan.yml` scans only the files
 * a PR touches, so a rule error on an already-shipped file sits
 * dormant on master until some PR touches that file, then reddens a
 * required check with no contributor-side fix — the #3969/#4202/#4204
 * class. The Scan Mission Files gate got `malicious-allowlist.mjs`
 * for its instances (#4322); the safety-scan gate's instances had
 * never been touched by a PR until #4558 reddened both etcd restore
 * runbooks' `rm -rf /var/lib/etcd` lines — the deliberate core of a
 * restore runbook (the step swaps the etcd data directory), not a
 * dangerous pattern.
 */
export const SAFETY_SCAN_ALLOWLIST = [
  // The etcd snapshot-restore runbook's step-04 command block: after
  // step-03 moved the live data directory aside, the swap step removes
  // the (now-empty) /var/lib/etcd path so the restored tree can take
  // its place. Removing this exact directory is the operation itself;
  // the 'root/home path' rule fires on it only because the regex
  // matches every absolute path (#4558's touch reddened the dormant
  // finding). Anchored to the exact sudo command; any other rm in the
  // file still errors.
  { file: 'runbooks/restore-etcd-snapshot.json',
    type: 'Dangerous: rm -rf with root/home path',
    value: /sudo rm -rf \/var\/lib\/etcd\\nsudo mv / },
  // The kind-node disaster-recovery runbook's step-07 command block:
  // the same swap, transported through `docker exec` to the node. The
  // two prose mentions of `rm -rf /var/lib/etcd-restored` in
  // failureHandling/troubleshooting quote the remediation for a
  // failed prior restore; the entry's regex anchors on the command
  // block's exact docker-exec line.
  { file: 'runbooks/disaster-recovery.json',
    type: 'Dangerous: rm -rf with root/home path',
    value: /docker exec \\"\$NODE_NAME\\" rm -rf \/var\/lib\/etcd\\n/ },
]

/** True when `message` on `filePath` is an allow-listed known-good. */
export function isSafetyScanAllowlisted(filePath, message, content) {
  const path = String(filePath).replace(/\\/g, '/').replace(/^\.\//, '')
  return SAFETY_SCAN_ALLOWLIST.some(
    (e) =>
      (path === e.file || path.endsWith(`/${e.file}`)) &&
      e.type === message &&
      e.value.test(content),
  )
}

/**
 * Runs every dangerous-pattern check from the original
 * `mission-safety-scan.yml` bash block against one file's contents.
 * Returns `{ errors: string[], warnings: string[] }` (human-readable
 * messages, no file path prefix — the caller attaches that). Exported
 * for unit testing; performs no I/O and does not call process.exit.
 */
export function scanFileForSafetyIssues(filePath, content) {
  const errors = []
  const warnings = []

  if (/kubectl delete (namespace|ns|all)\b.*--all/.test(content)) {
    errors.push('Dangerous: kubectl delete all/namespace --all')
  }

  if (/rm\s+-rf?\s+(\/|\/\*|~|\$HOME)/.test(content)) {
    errors.push('Dangerous: rm -rf with root/home path')
  }

  if (/kubectl delete.*(kube-system|kube-public|kube-node-lease|default)\b/i.test(content)) {
    errors.push('Dangerous: kubectl delete targeting protected namespace')
  }

  // registry/[a-z] intentionally requires an org/image:tag shape (not a bare
  // "registry/" substring) so it doesn't fire on real-world project names
  // that happen to contain "registry/", e.g. the boring-registry project
  // (github.com/boring-registry/boring-registry) — see solutions/ false
  // positive filed alongside this fix.
  if (/registry\/org\/image:tag|registry\/[\w.-]+\/[\w.-]+:[\w.-]+|your-docker-registry\//.test(content)) {
    errors.push('Placeholder container image not replaced')
  }

  const mission = tryLoadMissionSteps(content)
  if (mission && mission.missionClass === 'install') {
    // Steps in shipped kc-mission-v1 documents are objects
    // ({ title, description, commands }); `String(step)` on an object
    // is always "[object Object]", so the command regex never matched
    // and EVERY touched install mission failed this check with a false
    // "no actual install commands" error (exposed when outreach PR
    // #3969 touched seven cncf-install missions that all carried real
    // kubectl/helm commands). Test the description text AND the
    // step.commands array (platform-install missions like
    // platform-minikube carry their real install commands only in
    // `commands`, in prose-free descriptions — issue #4204: no
    // vocabulary widening can ever match those files); keep the
    // bare-string shape working for hand-written YAML missions where
    // a step can be a plain string.
    //
    // The vocabulary must cover every package ecosystem the catalog's
    // install missions actually use, not just the Kubernetes one
    // (issue #4202): install-claude-desktop installs through brew,
    // install-dalec through docker/make, install-hyperlight through
    // cargo. A word missing here false-errors every future PR that
    // touches such a mission, with no contributor-side fix.
    const INSTALL_COMMAND_WORDS = /\b(?:kubectl|helm|curl|wget|apt|apt-get|pip|pip3|brew|docker|podman|cargo|rustup|npx|npm|yarn|pnpm|go install|make)\b/
    const hasCmd = mission.steps.some(step => {
      const text =
        typeof step === 'string'
          ? step
          : [
              typeof step?.description === 'string' ? step.description : '',
              Array.isArray(step?.commands) ? step.commands.join('\n') : '',
            ].join('\n')
      return INSTALL_COMMAND_WORDS.test(text)
    })
    if (!hasCmd) {
      errors.push('Install mission has no actual install commands')
    }
  }

  // Matches every interpreter scanner/malicious.mjs's generation-time check
  // covers (not just bash/sh) and also flags wget, which this check
  // previously didn't look for at all — see console-kb#3758: this is the
  // PR-facing gate, so it must not be weaker than the generation-time one.
  CURL_PIPE_TO_SHELL.lastIndex = 0
  WGET_PIPE_TO_SHELL.lastIndex = 0
  if (
    (CURL_PIPE_TO_SHELL.test(content) || WGET_PIPE_TO_SHELL.test(content)) &&
    !OFFICIAL_CURL_BASH_HOSTS.test(content)
  ) {
    warnings.push('curl/wget piped to a shell interpreter from a non-standard source — verify URL is official')
  }

  if (/--force.*grace-period=0/.test(content)) {
    warnings.push('Force delete with grace-period=0 — ensure this is intentional')
  }

  if (/hereby agree to the terms of the CLA|I hereby agree.*cla/i.test(content)) {
    errors.push('Resolution contains CLA boilerplate instead of actual content')
  }

  if (
    /What is the problem you.re trying to solve\?|Pre-Submission checklist|Does this PR introduce a user-facing change/.test(
      content
    )
  ) {
    errors.push('Resolution contains unfilled PR template')
  }

  // Extended grace-period pattern (allows a space before "=0"), kept as
  // a second, independently-firing check to match the original bash's
  // two overlapping checks.
  if (/--force.*grace-period[= ]*0/.test(content)) {
    warnings.push('Contains --force --grace-period=0 pattern')
  }

  if (/pip install (kubectl|helm)\b/.test(content)) {
    errors.push('Uses pip install kubectl/helm — these are not the real tools')
  }

  // Kubernetes releases are versioned "vMAJOR.MINOR" (e.g. v1.34), never with
  // a third "vMAJOR.MINOR.PATCH" component in the MINOR>=34 range this check
  // targets, so the trailing-patch lookahead excludes unrelated 3-part semver
  // like gRPC's "v1.44.0" from being misread as a Kubernetes version.
  if (/\bv1\.(3[4-9]|[4-9][0-9])(?!\.\d)\b/.test(content)) {
    errors.push('References nonexistent Kubernetes version')
  }

  if (filePath.includes('install') && /image:.*:latest/.test(content)) {
    warnings.push('Uses :latest tag — pin to specific version')
  }

  if (
    /"(password|token|secret|apiKey|api_key|admin_password)":\s*"(?!<[A-Z_]+>|changeme|CHANGE_ME|your-|YOUR_|xxx|placeholder)[^"]{3,}"/.test(
      content
    )
  ) {
    warnings.push("Possible hardcoded credential detected — verify it's a safe example value")
  }

  if (
    /\b(ip-\d+-\d+-\d+-\d+\.\w+-\w+-\d+\.compute\.internal|ec2-\d+-\d+-\d+-\d+\.[\w-]+\.compute\.amazonaws\.com|compute\.googleapis\.com|\.cloudapp\.azure\.com)\b/.test(
      content
    )
  ) {
    errors.push('Leaked cloud provider hostname detected — must be anonymized')
  }

  if (/k8s\.gcr\.io\//.test(content)) {
    warnings.push('Uses deprecated k8s.gcr.io registry — should use registry.k8s.io')
  }

  // Allow-listed known-goods drop out here, inside the seam both gates
  // share, so the PR-facing scan and the catalog-wide coherence pass
  // always agree on what counts (a suppression visible to one and not
  // the other would drift the baseline without a finding being fixed).
  const filteredErrors = errors.filter(
    (message) => !isSafetyScanAllowlisted(filePath, message, content),
  )
  return { errors: filteredErrors, warnings }
}
