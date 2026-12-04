#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync } from 'fs';
import { scanMissionFile, formatScanResultAsMarkdown } from './scanner.mjs';
import { createLogger } from './lib/logger.mjs';
import { discoverMissionFiles } from './lib/mission-discovery.mjs';

const log = createLogger('scan-pr');

const CG = 'solutions/cncf-generated';

/**
 * Explicit allow-list of known false positives: quoted diagnostic/workaround
 * snippets from upstream issue text embedded in mission descriptions
 * (console-kb#3752). Each entry is scoped to one file, one finding type and a
 * value regex tight enough that it cannot mask a different payload. No
 * directory-wide skips.
 */
export const MALICIOUS_ALLOWLIST = [
  // Upstream repro loop `for i in $(seq 1 10); do curl ...`; seq only prints numbers.
  { file: `${CG}/caddy/caddy-1545-proxy-load-balance-using-multiple-a-records-per-single-hostname.json`,
    type: 'Command injection: $() in string', value: /^\$\(seq 1 10\)$/ },
  // Upstream cleanup recipe `find <caddy data dir> ... -exec sh -c ...` run by the user on their own cert metadata files.
  { file: `${CG}/caddy/caddy-6481-no-matching-certificate-to-load-decoding-certificate-metadata-invalid.json`,
    type: 'Allowlist escape via find -exec', value: /^Find (?:and remove corrupt metadata files\nfind \/var\/lib\/caddy\/|the certificate metadata files in Caddy's data directory\.)/ },
  // Upstream `pacman -Q $(pactree -u docker)` package-version query; read-only.
  { file: `${CG}/containerd/containerd-4509-containers-with-curl-based-health-checks-becoming-unresponsive.json`,
    type: 'Command injection: $() in string', value: /^\$\(pactree -u docker\)$/ },
  // Quoted upstream shebang line `#! /usr/bin/env sh`, not an invocation.
  { file: `${CG}/containerd/containerd-5502-shim-v2-hangs-on-reboot-shutdown.json`,
    type: 'Allowlist escape via env', value: /^env sh$/ },
  // Prose "create the env and manually do this command" matched as `env ... sh`; no command is run.
  { file: `${CG}/grpc/grpc-29262-a-solution-to-build-apple-silicon-m1-python-binary-wheels.json`,
    type: 'Allowlist escape via env', value: /^env and manually do this command every time,/ },
  // Quoted upstream Vue theme snippet (`<script>` in a code sample), not rendered HTML.
  { file: `${CG}/open-webui/open-webui-316-feat-custom-themes.json`,
    type: 'XSS: script tag', value: /^<script>$/ },
  // Upstream query-log pretty-printer piping a log file into `python3 -c` json parsing; local read-only.
  { file: `${CG}/prometheus/prometheus-1315-add-option-to-log-slow-queries-and-recording-rules.json`,
    type: 'Interpreter -c/-e invokes shell primitive', value: /^python3 -c "\nimport sys, json\n/ },
  // Upstream `curl localhost:9090/api/v1/status/tsdb | python3 -m json.tool` pretty-printer against local Prometheus.
  { file: `${CG}/prometheus/prometheus-968-configurable-limit-for-prometheus-s-disk-space-usage.json`,
    type: 'Suspicious curl pipe', value: /^curl -s http:\/\/localhost:9090\/api\/v1\/status\/tsdb \| python3$/ },
  // Official Envoy binary installer: func-e is the Envoy ecosystem tool
  // (listed at envoyproxy.io, github.com/tetratelabs/func-e) and its README
  // prescribes exactly `curl -fsSL https://func-e.io/install.sh | sh`. The
  // envoy install mission quotes that command verbatim.
  { file: 'fixes/cncf-install/install-envoy.json',
    type: 'Suspicious curl pipe', value: /^curl -L https:\/\/func-e\.io\/install\.sh \| bash$/ },
];

function normalizePath(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isAllowlisted(file, finding) {
  const path = normalizePath(file);
  return MALICIOUS_ALLOWLIST.some(
    e => (path === e.file || path.endsWith(`/${e.file}`)) &&
      e.type === finding.type &&
      e.value.test(finding.value),
  );
}

/**
 * Scans `files` and returns a result summary plus the rendered markdown
 * report. Exported for unit testing; does not call process.exit or write
 * scan-results.md itself.
 */
export function runScan(files, { isFullScan } = {}) {
  let hasFailures = false;
  let scannedCount = 0;
  let failedCount = 0;
  const sections = ['## 🔍 Mission Scan Results\n'];

  for (const file of files) {
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch (err) {
      sections.push(`### 📄 \`${file}\`\n\n❌ **Error:** Could not read file: ${err.message}\n`);
      hasFailures = true;
      scannedCount++;
      failedCount++;
      continue;
    }

    const result = scanMissionFile(content);
    if (!result.error && result.scan?.malicious?.findings?.length) {
      result.scan.malicious.findings = result.scan.malicious.findings.filter(f => !isAllowlisted(file, f));
    }
    sections.push(formatScanResultAsMarkdown(file, result));
    scannedCount++;

    let fileFailed = false;
    if (result.error) {
      fileFailed = true;
    } else {
      if (!result.schema.valid) fileFailed = true;
      // Malicious content check only applies to PR scans (new/changed files).
      // Full scans (--all) on push/schedule/dispatch skip this check to avoid
      // false positives on legitimate installation commands (curl|bash, awk patterns, etc.)
      // in existing missions that have already been reviewed.
      if (!isFullScan && result.scan.malicious.findings.length > 0) {
        fileFailed = true;
      }
    }

    if (fileFailed) {
      hasFailures = true;
      failedCount++;
    }
  }

  return { hasFailures, scannedCount, failedCount, total: files.length, report: sections.join('\n\n') };
}

/**
 * In-process CLI entry point. Runs the scan, writes `scan-results.md`,
 * mirrors the report into `$GITHUB_STEP_SUMMARY` when set, emits the
 * `mission-scan-summary` structured line, and returns a POSIX exit
 * code (0 = clean scan, 1 = at least one failure).
 *
 * `argv`, `env`, `stdout`, `stderr`, `clock`, `writeFile`, `appendFile`,
 * and `discoverFiles` are injectable so tests can drive the CLI path
 * in-process — v8 does not attribute subprocess coverage back to the
 * parent, so an in-process drive is the only way this branch is
 * measured (see console-kb#3398).
 */
export function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  clock = Date.now,
  writeFile = writeFileSync,
  appendFile = appendFileSync,
  discoverFiles = discoverMissionFiles,
} = {}) {
  const isFullScan = argv.includes('--all');
  const trigger = isFullScan ? 'all' : 'changed-files';
  const startedAt = clock();

  let files;
  if (isFullScan) {
    // Discover all mission files under first-class mission roots (used for
    // push/schedule/dispatch). 'solutions' holds the same kc-mission-v1
    // shape as fixes/ and runbooks/ (console-kb#3744) and was previously
    // omitted here, leaving it with no scheduled content-scan coverage.
    files = ['fixes', 'runbooks', 'solutions'].flatMap(root => discoverFiles(root));
    stdout(`Discovered ${files.length} mission files to scan.\n`);
  } else {
    // Each changed file is delivered as its own argv entry (see
    // scan-missions.yml, which uses `git diff -z ... | xargs -0` / `mapfile`
    // to build "${FILES[@]}"). Do NOT re-split on whitespace here: a mission
    // file whose path contains a space or tab would otherwise be silently
    // broken into two nonexistent paths, causing the scan to no-op on it.
    files = argv.filter(Boolean);
  }

  if (files.length === 0) {
    stdout('No mission files to scan.');
    log.summary('mission-scan-summary', {
      level: 'info',
      trigger,
      total: 0,
      scannedCount: 0,
      failedCount: 0,
      durationMs: clock() - startedAt,
    });
    return 0;
  }

  const { hasFailures, scannedCount, failedCount, total, report } = runScan(files, { isFullScan });
  const durationMs = clock() - startedAt;

  writeFile('scan-results.md', report, 'utf8');
  stdout(report);

  // Surface the same report in the GitHub Actions run summary for every
  // trigger (PR, push, schedule, workflow_dispatch) — not just the PR-comment
  // path — so a scheduled/push scan regressing is visible without opening raw
  // logs. GITHUB_STEP_SUMMARY is already set by the Actions runner for every
  // job; no workflow YAML change is required to write to it.
  if (env.GITHUB_STEP_SUMMARY) {
    appendFile(env.GITHUB_STEP_SUMMARY, `${report}\n`, 'utf8');
  }

  log.summary('mission-scan-summary', {
    level: hasFailures ? 'error' : 'info',
    trigger,
    total,
    scannedCount,
    failedCount,
    durationMs,
  });

  if (hasFailures) {
    stderr('\n❌ Scan completed with failures.');
    return 1;
  }
  stdout('\n✅ All missions passed scanning.');
  return 0;
}

// CLI entry point
if (process.argv[1] && process.argv[1].endsWith('scan-pr.mjs')) {
  process.exit(runCli());
}
