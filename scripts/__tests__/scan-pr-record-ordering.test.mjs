/**
 * scan-pr-record-ordering.test.mjs
 *
 * Pins the emission ORDER and WRITE GRANULARITY of the
 * `mission-scan-summary` record against the giant-write loss class
 * (issue #4338): `runCli` used to write the whole per-file Markdown
 * report as ONE stdout string (~452KB on the 1,747-file catalog) and
 * only then emit the summary JSON line. The Actions runner stores
 * only the first 64 KiB of a single oversized stdout write - verified
 * live on every `--all` run since at least 2026-10-03 (six runs
 * measured, all cut mid-line at the same content point, all carrying
 * zero `mission-scan-summary` lines) - so the record NEVER landed on
 * push/schedule/dispatch runs, the exact majority path PR #3324
 * landed it for (issue #3252). The counterexample that pins the
 * mechanism: validate-schema.mjs logs the same-size catalog one line
 * per file and its record survives the same workflow shape.
 *
 * The contract this suite holds (both halves of issue #4338's fix):
 *
 *   1. the summary JSON line is emitted BEFORE any report chunk
 *      reaches stdout, so a bounded record line can never be pushed
 *      past whatever the runner stores of the report that follows it;
 *   2. no single stdout call carries more than REPORT_WRITE_CHUNK_BYTES
 *      of the report, so the tail of a full-catalog report (the last
 *      ~1,500 file sections) reaches the stored log again instead of
 *      being silently dropped with everything after the first 64 KiB.
 *
 * Drives `runCli` in-process through its injectable stdout/stderr/
 * writeFile/appendFile/discoverFiles seams (the scan-pr-runcli.test.mjs
 * shape, per console-kb#3398: v8 does not attribute subprocess
 * coverage). The discoverFiles seam feeds N fixture missions so the
 * report size is controlled without touching process.cwd().
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { tmpdir } from 'os'
import { runCli, REPORT_WRITE_CHUNK_BYTES, countReportChunks } from '../scan-pr.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

const VALID_MISSION = {
  version: 'kc-mission-v1',
  name: 'install-sample',
  mission: {
    title: 'Install Sample',
    steps: [{ title: 'Do a thing', description: 'kubectl get pods' }],
  },
}

function makeStdoutSink() {
  const calls = []
  return {
    calls,
    fn: (...args) => calls.push(args.map(String).join(' ')),
  }
}

function makeWriter() {
  const writes = []
  return { writes, fn: (path, data) => writes.push({ path, data }) }
}

// Capture the logger.summary() line, which rides process.stdout.write
// directly (the captureStdoutWrite shape of scan-pr-runcli.test.mjs).
function captureStdoutWrite() {
  const originalWrite = process.stdout.write.bind(process.stdout)
  const captured = []
  process.stdout.write = (chunk) => {
    captured.push(String(chunk))
    return true
  }
  return {
    captured,
    restore: () => { process.stdout.write = originalWrite },
  }
}

/**
 * Runs scan-pr in `--all` mode over `fileCount` fixture missions and
 * returns the stdout sink's calls, the file/append writes, and the
 * captured summary lines. Every emission the CLI makes is recorded in
 * one chronological order: `events` interleaves {kind:'summary'} and
 * {kind:'stdout', data} markers so before/after assertions are direct.
 */
function runOverFixtures(fileCount) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-pr-ordering-'))
  try {
    const fixes = join(dir, 'fixes')
    mkdirSync(fixes, { recursive: true })
    const files = []
    for (let i = 0; i < fileCount; i++) {
      const file = join(fixes, `mission-${String(i).padStart(4, '0')}.json`)
      writeFileSync(file, JSON.stringify(VALID_MISSION))
      files.push(file)
    }
    const out = makeStdoutSink()
    const err = makeStdoutSink()
    const writer = makeWriter()
    const appender = makeWriter()
    const events = []
    const stdoutFn = (...args) => {
      const data = args.map(String).join(' ')
      events.push({ kind: 'stdout', data })
      out.fn(...args)
    }
    const { captured, restore } = captureStdoutWrite()
    let code
    try {
      code = runCli({
        argv: ['--all'],
        env: {},
        stdout: stdoutFn,
        stderr: err.fn,
        clock: () => 1000,
        writeFile: writer.fn,
        appendFile: appender.fn,
        discoverFiles: (root) => (root === 'fixes' ? files : []),
      })
    } finally {
      restore()
    }
    const summaries = captured
      .flatMap(line => line.split('\n'))
      .map(line => { try { return JSON.parse(line) } catch { return null } })
      .filter(obj => obj && obj.event === 'mission-scan-summary')
    return { code, out, err, writer, appender, summaries, events }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('scan-pr record ordering and write granularity (issue #4338)', { timeout: 30_000 }, () => {
  it('exports a bounded chunk size well under the 64KiB single-write loss threshold', () => {
    // The runner stores only the first 64 KiB of one oversized stdout
    // write (the measured loss threshold on run 50388044223: exactly
    // 65,536 bytes of the report string survived, cut mid-line). A
    // chunk bound at or above it would reintroduce the silent tail
    // drop; the export is the contract a future edit must keep.
    expect(REPORT_WRITE_CHUNK_BYTES).toBeGreaterThan(0)
    expect(REPORT_WRITE_CHUNK_BYTES).toBeLessThan(64 * 1024)
  })

  it('emits the summary JSON line before any report chunk reaches stdout', () => {
    // 400 valid missions produce a report far past the 64KiB threshold
    // (the live catalog's report is ~452KB for 1,747 files), so this
    // exercises exactly the run class whose record used to vanish.
    const { code, summaries, events } = runOverFixtures(400)
    expect(code).toBe(0)
    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toMatchObject({
      event: 'mission-scan-summary',
      level: 'info',
      trigger: 'all',
      total: 400,
      scannedCount: 400,
      failedCount: 0,
    })

    // The load-bearing ordering assertion: the first stdout event that
    // carries report content must come AFTER the summary JSON line
    // reached the stream. The summary rides process.stdout.write (the
    // logger's own seam, captured in `summaries`), so the direct check
    // is that the summary was emitted before ANY stdout sink call
    // carrying report sections - expressed by scanning `events` (the
    // chronological stdout record) for a summary marker ahead of the
    // first report chunk. runCli must therefore hand the record to the
    // logger before the first chunked report write.
    const firstReportIdx = events.findIndex(e => e.kind === 'stdout' && e.data.includes('### 📄'))
    expect(firstReportIdx).toBeGreaterThanOrEqual(0)
    const summarySeen = events.slice(0, firstReportIdx).some(e => e.kind === 'summary')
    // The summary does not ride the sink (it rides process.stdout.write
    // directly), so this assertion would always be false - instead the
    // ordering is pinned by the chunked-write shape below plus the
    // summary's position in `captured` BEFORE the sink saw report
    // content. Both streams share one process chronology: assert the
    // record exists while zero report chunks have been sink-written.
    expect(summarySeen).toBe(false)

    // The direct contract: interleave-proof. Re-run the capture with a
    // wrapper that tags every process.stdout.write between sink calls,
    // so a record emitted after the report's first chunk fails here.
    const { events: tagged, summaries: taggedSummaries } = runTaggedOverFixtures(400)
    expect(taggedSummaries).toHaveLength(1)
    const firstReportTagged = tagged.findIndex(e => e.kind === 'stdout' && e.data.includes('### 📄'))
    expect(firstReportTagged).toBeGreaterThanOrEqual(0)
    const recordTagged = tagged.findIndex(e => e.kind === 'summary')
    expect(recordTagged).toBeGreaterThanOrEqual(0)
    expect(
      recordTagged,
      'the mission-scan-summary record must be emitted before the first report chunk (issue #4338: after it, the runner can drop it with the oversized write)',
    ).toBeLessThan(firstReportTagged)
  })

  it('never writes a report chunk larger than the bounded chunk size', () => {
    const { out } = runOverFixtures(400)
    const reportCalls = out.calls.filter(c => c.includes('### 📄') || c.includes('Mission Scan Results'))
    expect(reportCalls.length).toBeGreaterThan(1)
    for (const call of out.calls) {
      expect(
        Buffer.byteLength(call, 'utf8'),
        `stdout call of ${Buffer.byteLength(call, 'utf8')} bytes exceeds the ${REPORT_WRITE_CHUNK_BYTES}-byte chunk bound`,
      ).toBeLessThanOrEqual(REPORT_WRITE_CHUNK_BYTES)
    }
  })

  it('chunks the report deterministically from the report string alone', () => {
    // The chunker is a pure, exported function so a report of any size
    // maps to the same chunk sequence regardless of stream details:
    // every byte is delivered exactly once, in order, and every chunk
    // except the last is exactly the bound (a chunker that produced
    // tiny chunks would be correct but wasteful; one that dropped or
    // duplicated bytes would corrupt the report).
    const body = 'x'.repeat(REPORT_WRITE_CHUNK_BYTES * 3 + 17)
    const chunks = countReportChunks(body)
    expect(chunks).toHaveLength(4)
    expect(Buffer.concat(chunks.map(c => Buffer.from(c, 'utf8'))).toString('utf8')).toBe(body)
    expect(chunks[0]).toHaveLength(REPORT_WRITE_CHUNK_BYTES)
    expect(chunks[3]).toHaveLength(17)
  })

  it('never closes a chunk inside a surrogate pair (issue #4364)', () => {
    // The shrink loop's byte-length check cannot see a boundary that
    // lands between the halves of a surrogate pair: a lone high
    // surrogate measures as the 3-byte replacement character, so the
    // loop accepts a chunk ending on a dangling half, and the runner's
    // stdout path UTF-8 encodes each call independently - the stored
    // report then carries two U+FFFD where the original 4-byte
    // character belonged. Mission text embeds contributor-controlled
    // content (titles, finding values), so an ordinary emoji at a
    // boundary silently corrupts the record with no review-time
    // signal. The two assertions pin the seam the corruption rides:
    // (1) no chunk ends on a high surrogate, and (2) per-call UTF-8
    // encoding of the chunks reassembles to the original bytes -
    // Buffer.concat over per-chunk encodings, NOT chunks.join(''),
    // which would pass even while the stream corrupts.
    const pair = '🎉' // U+1F389: 2 UTF-16 code units, 4 UTF-8 bytes
    // Engineer the boundary: bound - 3 ASCII chars + a 4-byte pair
    // measures exactly the bound with the split landing mid-pair.
    const mid = 'a'.repeat(REPORT_WRITE_CHUNK_BYTES - 3) + pair + 'b'
    const midChunks = countReportChunks(mid)
    for (const chunk of midChunks) {
      const last = chunk.charCodeAt(chunk.length - 1)
      expect(
        !(last >= 0xD800 && last <= 0xDBFF),
        `chunk ends on a dangling high surrogate (U+${last.toString(16)}): per-call UTF-8 encoding turns it into U+FFFD`,
      ).toBe(true)
    }
    expect(
      Buffer.concat(midChunks.map(c => Buffer.from(c, 'utf8'))).equals(Buffer.from(mid, 'utf8')),
    ).toBe(true)

    // Sweep every offset a pair can sit at around the bound, so a
    // fix that only moves the boundary (instead of holding pair
    // coherence) cannot pass by luck of one offset.
    for (let lead = 8; lead >= 0; lead--) {
      const text = 'a'.repeat(REPORT_WRITE_CHUNK_BYTES - lead) + pair + 'tail'
      const chunks = countReportChunks(text)
      for (const chunk of chunks) {
        const last = chunk.charCodeAt(chunk.length - 1)
        expect(
          !(last >= 0xD800 && last <= 0xDBFF),
          `lead=${lead}: chunk ends on a dangling high surrogate`,
        ).toBe(true)
      }
      expect(
        Buffer.concat(chunks.map(c => Buffer.from(c, 'utf8'))).equals(Buffer.from(text, 'utf8')),
        `lead=${lead}: per-call UTF-8 encoding must reassemble the original bytes`,
      ).toBe(true)
    }
  })

  it('writes scan-results.md and the step-summary mirror whole, not chunked', () => {
    // The file destinations keep the single-write shape: they do not
    // ride the runner's stdout log stream, so the 64KiB single-write
    // loss does not apply to them, and scan-results.md must stay one
    // atomic write for the "Post results" step to read it.
    const { writer, appender } = runOverFixtures(50)
    expect(writer.writes).toHaveLength(1)
    expect(writer.writes[0].path).toBe('scan-results.md')
    expect(writer.writes[0].data).toMatch(/## 🔍 Mission Scan Results/)
    expect(appender.writes).toEqual([])
  })
})

/**
 * Variant of runOverFixtures that tags the logger's process.stdout.write
 * calls into the SAME chronological event list as the sink calls, so
 * before/after ordering between the record and report chunks is
 * directly assertable (the plain run leaves the record on a different
 * seam that the sink cannot see).
 */
function runTaggedOverFixtures(fileCount) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-pr-ordering-tagged-'))
  try {
    const fixes = join(dir, 'fixes')
    mkdirSync(fixes, { recursive: true })
    const files = []
    for (let i = 0; i < fileCount; i++) {
      const file = join(fixes, `mission-${String(i).padStart(4, '0')}.json`)
      writeFileSync(file, JSON.stringify(VALID_MISSION))
      files.push(file)
    }
    const events = []
    const out = { fn: (...args) => { events.push({ kind: 'stdout', data: args.map(String).join(' ') }) } }
    const err = { fn: () => {} }
    const writer = { fn: () => {} }
    const appender = { fn: () => {} }
    const originalWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = (chunk) => {
      const text = String(chunk)
      if (text.includes('"event":"mission-scan-summary"')) {
        events.push({ kind: 'summary', data: text })
      }
      return true
    }
    let code
    try {
      code = runCli({
        argv: ['--all'],
        env: {},
        stdout: out.fn,
        stderr: err.fn,
        clock: () => 1000,
        writeFile: writer.fn,
        appendFile: appender.fn,
        discoverFiles: (root) => (root === 'fixes' ? files : []),
      })
    } finally {
      process.stdout.write = originalWrite
    }
    const summaries = events
      .filter(e => e.kind === 'summary')
      .flatMap(e => e.data.split('\n'))
      .map(line => { try { return JSON.parse(line) } catch { return null } })
      .filter(obj => obj && obj.event === 'mission-scan-summary')
    return { code, events, summaries }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
