#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync } from 'fs';
import { scanMissionFile, formatScanResultAsMarkdown } from './scanner.mjs';
import { createLogger } from './lib/logger.mjs';
import { discoverMissionFiles } from './lib/mission-discovery.mjs';

const log = createLogger('scan-pr');

/**
 * Explicit allow-list of known false positives: quoted diagnostic/workaround
 * snippets from upstream issue text embedded in mission descriptions. Each
 * entry is scoped to one file, one finding type and a value regex tight enough
 * that it cannot mask a different payload. No directory-wide skips.
 */
// The allow-list seam lives in lib/ (issue #4322's extraction, the
// #4248 layering shape): the catalog-wide coherence check must run the
// exact allow-list this PR gate runs, not a copy, and lib/ may not
// import up to a root CLI. Re-exported here so existing imports
// (workflows, generators, and tests) keep working.
import { isMaliciousAllowlisted as isAllowlisted } from './lib/malicious-allowlist.mjs';
export { MALICIOUS_ALLOWLIST } from './lib/malicious-allowlist.mjs';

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
 * The maximum number of bytes of the rendered report ONE stdout call may
 * carry (issue #4338, the giant-write loss class).
 *
 * `runCli` used to hand the whole per-file Markdown report to a single
 * `stdout(report)` call - ~452KB on the 1,747-file catalog. The Actions
 * runner stores only the first 64 KiB (65,536 bytes) of one oversized
 * stdout write, cutting mid-line, and every subsequent stream event from
 * that write is silently absent from the stored log. Verified live on six
 * `--all` runs (2026-10-03 through 2026-12-18): all cut at the same
 * content point, all carrying zero `mission-scan-summary` lines - the
 * record PR #3324 landed for issue #3252 never survived the majority
 * path it was filed for. The counterexample that pins the mechanism:
 * `validate-schema.mjs` logs the same-size catalog one line per file and
 * its record survives the same workflow shape, so the loss is a property
 * of the single oversized write, not of the total output size.
 *
 * 16 KiB is comfortably under the 64 KiB threshold while keeping the
 * chunk count small (a full-catalog report is ~28 chunks, not thousands
 * of per-line calls). The bound is exported so the drift suite can pin
 * it below the measured threshold.
 */
export const REPORT_WRITE_CHUNK_BYTES = 16 * 1024;

/**
 * Splits `text` into ordered chunks of at most `chunkBytes` UTF-8 bytes
 * (issue #4338's chunker): every byte is delivered exactly once, in
 * order, and every chunk except the last is exactly the bound. Slicing
 * by UTF-16 code units could split a surrogate pair or a multi-byte
 * character at the boundary, so the split walks the string and only
 * closes a chunk at a code-unit boundary whose accumulated UTF-8 byte
 * length fits the bound (a trailing partial character rolls into the
 * next chunk).
 *
 * The byte-length check alone cannot see a boundary landing between
 * the high and low halves of a surrogate pair, because a lone high
 * surrogate encodes as the 3-byte replacement character U+FFFD: the
 * shrink loop accepts a chunk ending on a dangling high surrogate, and
 * the runner's stdout path UTF-8 encodes each call independently, so
 * the stream receives two U+FFFD where the original 4-byte character
 * belonged (issue #4364). The surrogate-coherence step after the
 * shrink loop closes that gap: a boundary splitting a pair rolls the
 * whole pair into the next chunk, and a pair larger than the bound
 * (only when chunkBytes < 4) is delivered whole in one chunk.
 *
 * @param {string} text - the report string to chunk
 * @param {number} [chunkBytes] - the per-chunk byte bound
 * @returns {string[]} ordered chunks whose concatenation is `text`
 */
export function chunkReportForStream(text, chunkBytes = REPORT_WRITE_CHUNK_BYTES) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + chunkBytes, text.length);
    // Shrink until the slice's UTF-8 byte length fits the bound: a
    // multi-byte character straddling the boundary belongs to the next
    // chunk, never to a truncated one.
    while (end > start && Buffer.byteLength(text.slice(start, end), 'utf8') > chunkBytes) {
      end--;
    }
    if (end === start) end = start + 1; // single char larger than the bound: deliver it whole
    // Surrogate coherence (issue #4364): if the boundary sits between
    // the halves of a surrogate pair, move it back one code unit so the
    // pair rolls into the next chunk together - per-call UTF-8 encoding
    // of a dangling half produces U+FFFD, silently corrupting the
    // stored report. If the whole pair still does not fit (possible
    // only with a sub-4-byte bound), deliver it whole in one chunk.
    if (end > start && end < text.length) {
      const prev = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      if (prev >= 0xD800 && prev <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) {
        end--;
        if (end === start) end = start + 2;
      }
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

// Back-compat alias for the drift suite's import surface: the chunk
// count helper name the suite pins (`countReportChunks`) reads better
// at the assertion site than the chunker's own name.
export { chunkReportForStream as countReportChunks };

/**
 * In-process CLI entry point. Runs the scan, writes `scan-results.md`,
 * mirrors the report into `$GITHUB_STEP_SUMMARY` when set, emits the
 * `mission-scan-summary` structured line, and returns a POSIX exit
 * code (0 = clean scan, 1 = at least one failure).
 *
 * Emission ORDER (issue #4338): the structured summary line is emitted
 * BEFORE the report reaches stdout, and the report itself is written in
 * bounded chunks (REPORT_WRITE_CHUNK_BYTES), never as one oversized
 * string - the runner drops everything past the first 64 KiB of a
 * single write, which silently swallowed this record on every `--all`
 * run since PR #3324 landed it. The file destinations
 * (`scan-results.md`, `$GITHUB_STEP_SUMMARY`) keep their single-write
 * shape: they do not ride the runner's stdout log stream.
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
    // Discover all mission files under the indexed mission roots (used for
    // push/schedule/dispatch).
    files = ['fixes', 'runbooks'].flatMap(root => discoverFiles(root));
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

  // Emit the structured record BEFORE any report byte reaches stdout
  // (issue #4338): the record is one bounded line, and emitting it first
  // means no oversized report write can push it past what the runner
  // stores of the stream. The verdict banners below still come last, but
  // they are one-line bounded writes, so they survive on their own.
  log.summary('mission-scan-summary', {
    level: hasFailures ? 'error' : 'info',
    trigger,
    total,
    scannedCount,
    failedCount,
    durationMs,
  });

  // Write the report in bounded chunks, never as one oversized string:
  // the Actions runner stores only the first 64 KiB of a single stdout
  // write (see REPORT_WRITE_CHUNK_BYTES), so the pre-fix single
  // `stdout(report)` call delivered 65,536 bytes of a ~452KB report and
  // silently dropped the rest - the tail file sections, this record, and
  // the verdict. Chunked writes are the shape validate-schema.mjs's
  // surviving per-line logging already proved works at this output size.
  for (const chunk of chunkReportForStream(report)) {
    stdout(chunk);
  }

  // Surface the same report in the GitHub Actions run summary for every
  // trigger (PR, push, schedule, workflow_dispatch) — not just the PR-comment
  // path — so a scheduled/push scan regressing is visible without opening raw
  // logs. GITHUB_STEP_SUMMARY is already set by the Actions runner for every
  // job; no workflow YAML change is required to write to it. The append
  // stays a single write: it targets a file, not the runner's stdout log
  // stream, so the 64 KiB single-write loss does not apply to it.
  if (env.GITHUB_STEP_SUMMARY) {
    appendFile(env.GITHUB_STEP_SUMMARY, `${report}\n`, 'utf8');
  }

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
