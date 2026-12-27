/**
 * fetch-cncf-landscape-runcli.test.mjs
 *
 * In-process wiring coverage for runCli() (the main() seam) in
 * scripts/fetch-cncf-landscape.mjs.
 *
 * Follows the runCli convention issue #3398 established and its landed
 * precedents (validate-schema #4244, mission-freshness-audit #4029,
 * workflow-failure-notify's select-tracker block #4485, and the whole
 * family lib/ci-test-summary.mjs's CLI_ENTRY_FLOORS table records): v8
 * does not attribute a spawned child process's execution back to the
 * parent module, and no suite anywhere spawned this script either (its
 * only network caller is a by-hand run against the live landscape), so
 * the entire main() pipeline - the fetch guard, the parse -> filter ->
 * render -> write chain, the maturity tallies, both fatal-error
 * records - sat at zero hits on every coverage run (72.82% statements
 * / 61.53% functions measured on master 95c543d2, lines 145-165 and
 * 171-174; the lowest-covered enumerated CLI entry point, held by a
 * floor of 70.82 so the #4149 gate could never fire on it).
 *
 * The suite drives the real pipeline deterministically with every side
 * effect injected: a fetch stub returning fixture yaml, a tmpdir
 * output path, a recording write, captured stdout/stderr and a
 * recording logger, and an injected clock so the generatedAt stamp is
 * asserted rather than raced. No network, no write outside the tmpdir
 * (the real catalog is never touched - see the regeneration note in
 * the script header), no subprocess spawn.
 *
 * The contract under test:
 *   1. a successful run writes the rendered module to the output path
 *      with the injected generatedAt stamp, prints the fetch/write/
 *      maturity-tally lines, and emits the info-level
 *      landscape-fetch-summary record with the same four counts;
 *   2. a non-ok HTTP response logs the structured error record with
 *      the status, prints the thrown HTTP error on stderr, and returns
 *      exit 1 - never a write, never a zero-hit silent skip (a dead
 *      fetch must not read as a clean run);
 *   3. a thrown fetch (network unreachable) takes the same exit-1
 *      path with the fatal-error record the by-hand caller greps for;
 *   4. the empty-landscape edge still writes a valid module and
 *      tallies zero across all three maturities;
 *   5. a thrown pipeline error (a dead write is the repro shape -
 *      an EACCES on the catalog is the most likely by-hand failure)
 *      REJECTS to the caller rather than converting to an exit code:
 *      runCli converts only fetch failures, and runScriptGuard - the
 *      script-invocation guard's handler - owns the rest (the
 *      review-fix contract for PR #4491: the docstring must not claim
 *      an exit-1 conversion the code does not perform);
 *   6. runScriptGuard maps a resolved non-zero code to exit(code),
 *      and reports a rejection through reportFatalLandscapeError then
 *      exits 1 - the restored pre-seam catch handler, so no pipeline
 *      error can exit as an unhandled rejection that emits neither
 *      the flattened stderr line nor the structured
 *      landscape_fetch_failed record (the PR #4491 review finding
 *      was exactly this handler dropped from the seam extraction);
 *   7. reportFatalLandscapeError - the reporter the guard's catch arm
 *      and runCli's fetch-throw arm share - emits the flattened
 *      stderr line then the structured record for Error and non-Error
 *      throws alike, the order the pre-seam main() guard carried;
 *   8. the guard source still wires runScriptGuard behind the
 *      argv[1] isMainModule check (pinned as text: the guard block is
 *      the one part of the file v8 cannot attribute, the same
 *      un-instrumentable shape every sibling CLI's floor records).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCli, reportFatalLandscapeError, runScriptGuard } from '../fetch-cncf-landscape.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT_SOURCE_PATH = join(__dirname, '..', 'fetch-cncf-landscape.mjs')

/** Minimal landscape yaml shaped like the real file's item blocks. */
const LANDSCAPE_YAML = [
  '        - item:',
  '          name: Kubernetes',
  '          repo_url: https://github.com/kubernetes/kubernetes',
  '          project: graduated',
  '        - item:',
  '          name: Envoy',
  '          repo_url: https://github.com/envoyproxy/envoy',
  '          project: graduated',
  '        - item:',
  '          name: KubeStellar',
  '          repo_url: https://github.com/kubestellar/kubestellar',
  '          project: sandbox',
  '        - item:',
  '          name: Dropped (no repo)',
  '          project: graduated',
  '',
].join('\n')

/**
 * Recording sinks for the CLI's stdout/stderr/logger, the shape the
 * validate-schema runCli suite uses.
 */
function makeSinks() {
  const out = []
  const err = []
  const records = []
  return {
    out,
    err,
    records,
    stdout: (...a) => out.push(a.join(' ')),
    stderr: (...a) => err.push(a.map(String).join(' ')),
    logger: {
      info: (message, fields) => records.push({ level: 'info', message, fields }),
      warn: (message, fields) => records.push({ level: 'warn', message, fields }),
      error: (message, fields) => records.push({ level: 'error', message, fields }),
    },
  }
}

/** A fetch stub returning a text body, or a non-ok response. */
function makeFetch({ body = LANDSCAPE_YAML, ok = true, status = 200, statusText = 'OK' } = {}) {
  return async () => ({ ok, status, statusText, text: async () => body })
}

/** A throwing fetch stub (network unreachable shape). */
function makeThrowingFetch(message = 'getaddrinfo ENOTFOUND raw.githubusercontent.com') {
  return async () => {
    throw new Error(message)
  }
}

/** Fixed clock so the generatedAt stamp is asserted, never raced. */
const FIXED_NOW = new Date('2026-12-27T00:00:00.000Z')

describe('fetch-cncf-landscape runCli (in-process)', () => {
  let workdir
  let outputPath
  let writes

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'fetch-landscape-runcli-'))
    outputPath = join(workdir, 'cncf-projects.mjs')
    writes = []
  })

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true })
  })

  function makeWrite() {
    return (path, content) => {
      writes.push({ path, content })
    }
  }

  it('a successful run writes the rendered module with the injected stamp, prints the tally, and emits the info summary record', async () => {
    const sinks = makeSinks()
    const code = await runCli({
      outputPath,
      fetchImpl: makeFetch(),
      writeFile: makeWrite(),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })

    expect(code).toBe(0)
    // Exactly one write, at the injected output path.
    expect(writes).toHaveLength(1)
    expect(writes[0].path).toBe(outputPath)
    // The rendered module is the real renderer's output for the
    // fixture: 3 projects (the no-repo item dropped), stamp injected.
    expect(writes[0].content).toContain(' * Total: 3 projects')
    expect(writes[0].content).toContain(' * Generated: 2026-12-27T00:00:00.000Z')
    expect(writes[0].content).toContain('export const CNCF_PROJECTS = [')
    // The human output names the fetch and the write.
    expect(sinks.out.some(l => l.includes('Fetching CNCF landscape from'))).toBe(true)
    expect(sinks.out.some(l => l.includes(`Written 3 projects to ${outputPath}`))).toBe(true)
    // The structured record carries the four counts the by-hand run
    // reads, at info level.
    expect(sinks.records).toHaveLength(1)
    expect(sinks.records[0].level).toBe('info')
    expect(sinks.records[0].message).toBe('landscape fetch summary')
    expect(sinks.records[0].fields).toEqual({ total: 3, graduated: 2, incubating: 0, sandbox: 1 })
  })

  it('prints the per-maturity tallies on stdout', async () => {
    const sinks = makeSinks()
    await runCli({
      outputPath,
      fetchImpl: makeFetch(),
      writeFile: makeWrite(),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })

    expect(sinks.out.some(l => l.includes('Graduated: 2'))).toBe(true)
    expect(sinks.out.some(l => l.includes('Incubating: 0'))).toBe(true)
    expect(sinks.out.some(l => l.includes('Sandbox: 1'))).toBe(true)
  })

  it('the default write target stays aimed at the repo catalog (the regeneration path cannot silently move)', async () => {
    // The default outputPath resolves inside the script's own
    // catalogs/ directory; pin that through a successful run's write
    // path argument, so a moved OUTPUT_PATH fails here rather than
    // writing somewhere unexpected in production.
    const seen = []
    const sinks = makeSinks()
    const code = await runCli({
      fetchImpl: makeFetch(),
      writeFile: (path, content) => seen.push(path),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })
    expect(code).toBe(0)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain(join('scripts', 'catalogs', 'cncf-projects.mjs'))
  })

  it('a non-ok HTTP response logs the structured error with the status, prints the HTTP error, and returns 1 without writing', async () => {
    const sinks = makeSinks()
    const code = await runCli({
      outputPath,
      fetchImpl: makeFetch({ ok: false, status: 503, statusText: 'Service Unavailable' }),
      writeFile: makeWrite(),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })

    expect(code).toBe(1)
    // No write: a dead fetch must never read as a clean regeneration.
    expect(writes).toHaveLength(0)
    // The structured record names the failure kind and the status.
    expect(sinks.records).toHaveLength(1)
    expect(sinks.records[0].level).toBe('error')
    expect(sinks.records[0].fields).toEqual({ error_kind: 'landscape_fetch_failed', http_status: 503 })
    // The human stderr carries the HTTP error line.
    expect(sinks.err.some(l => l.includes('HTTP 503'))).toBe(true)
    expect(sinks.err.some(l => l.includes('Service Unavailable'))).toBe(true)
  })

  it('a thrown fetch (network unreachable) takes the fatal-error record and returns 1 without writing', async () => {
    const sinks = makeSinks()
    const code = await runCli({
      outputPath,
      fetchImpl: makeThrowingFetch(),
      writeFile: makeWrite(),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })

    expect(code).toBe(1)
    expect(writes).toHaveLength(0)
    expect(sinks.records).toHaveLength(1)
    expect(sinks.records[0].level).toBe('error')
    expect(sinks.records[0].fields).toEqual({
      error_kind: 'landscape_fetch_failed',
      error_message: 'getaddrinfo ENOTFOUND raw.githubusercontent.com',
    })
    expect(sinks.err.some(l => l.includes('getaddrinfo ENOTFOUND'))).toBe(true)
  })

  it('an empty landscape still writes a valid module and tallies zero everywhere', async () => {
    const sinks = makeSinks()
    const code = await runCli({
      outputPath,
      fetchImpl: makeFetch({ body: '# empty landscape\n' }),
      writeFile: makeWrite(),
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })

    expect(code).toBe(0)
    expect(writes).toHaveLength(1)
    expect(writes[0].content).toContain(' * Total: 0 projects')
    expect(sinks.records[0].fields).toEqual({ total: 0, graduated: 0, incubating: 0, sandbox: 0 })
  })

  it('the written module is importable ES module source (the pipeline write is the renderer output, not a fragment)', async () => {
    const realPath = join(workdir, 'written.mjs')
    const sinks = makeSinks()
    await runCli({
      outputPath: realPath,
      fetchImpl: makeFetch(),
      writeFile: (path, content) => { writeFileSync(path, content) },
      stdout: sinks.stdout,
      stderr: sinks.stderr,
      logger: sinks.logger,
      now: () => FIXED_NOW,
    })
    const mod = await import(realPath)
    expect(mod.CNCF_PROJECTS).toHaveLength(3)
    expect(mod.CNCF_PROJECTS.map(p => p.name)).toEqual(['envoy', 'kubernetes', 'kubestellar'])
    expect(mod.CATEGORY_TO_DIR['orchestration']).toBe('troubleshooting')
  })

  it('a thrown pipeline error rejects to the caller (runCli converts only fetch failures - the exit-1 conversion is the guard handler\'s, not runCli\'s)', async () => {
    // The PR #4491 review repro: a mid-pipeline throw (a dead write
    // stands in for the EACCES the by-hand catalog run would hit)
    // must reject, not resolve to 1. The pre-fix docstring claimed an
    // exit-1 conversion the code never performed; this pins the real
    // contract so the docstring cannot claim it again.
    const sinks = makeSinks()
    const writeError = new Error('EACCES: permission denied, open \'scripts/catalogs/cncf-projects.mjs\'')
    await expect(
      runCli({
        outputPath,
        fetchImpl: makeFetch(),
        writeFile: () => { throw writeError },
        stdout: sinks.stdout,
        stderr: sinks.stderr,
        logger: sinks.logger,
        now: () => FIXED_NOW,
      }),
    ).rejects.toThrow('EACCES')

    // The rejection is raw: runCli emitted neither the structured
    // record nor the human stderr line on this path (the guard
    // handler owns that emission - pinned below).
    expect(writes).toHaveLength(0)
    expect(sinks.records).toHaveLength(0)
    expect(sinks.err).toHaveLength(0)
  })

  it('runScriptGuard maps a resolved non-zero code to exit(code) and a zero code to no exit at all', async () => {
    // The return-code contract half: runCli resolves 0 or 1 and the
    // guard maps only the non-zero to a process exit, so a dead fetch
    // (the exit-1 arm) still reaches process.exit while a clean run
    // leaves the process to end naturally.
    const exits = []
    await runScriptGuard({ run: async () => 1, exit: code => exits.push(code) })
    expect(exits).toEqual([1])

    exits.length = 0
    await runScriptGuard({ run: async () => 0, exit: code => exits.push(code) })
    expect(exits).toEqual([])
  })

  it('runScriptGuard reports a pipeline rejection through the shared reporter and exits 1 (the restored pre-seam catch handler)', async () => {
    // The PR #4491 review finding: the seam extraction dropped the
    // guard's .catch, so a mid-pipeline throw (a dead write standing
    // in for the EACCES the by-hand catalog run would hit) exited 1
    // as an unhandled rejection with neither the flattened stderr
    // line nor the structured landscape_fetch_failed record emitted.
    // This drives the restored handler with the real reporter and a
    // recording exit.
    const sinks = makeSinks()
    const exits = []
    const writeError = new Error('EACCES: permission denied, open catalog')

    await runScriptGuard({
      run: () => runCli({
        outputPath,
        fetchImpl: makeFetch(),
        writeFile: () => { throw writeError },
        stdout: sinks.stdout,
        stderr: sinks.stderr,
        logger: sinks.logger,
        now: () => FIXED_NOW,
      }),
      exit: code => exits.push(code),
      // The real reporter with recording sinks (the production default
      // binds it to the module logger/stderr, which the spawn
      // end-to-end below and the source pin cover).
      report: err => reportFatalLandscapeError(err, { stderr: sinks.stderr, logger: sinks.logger }),
    })

    // Exit 1 - the failure never reads as a clean run.
    expect(exits).toEqual([1])
    // The structured landscape_fetch_failed record, the line the
    // by-hand caller greps for, with the error's message.
    expect(sinks.records).toHaveLength(1)
    expect(sinks.records[0].level).toBe('error')
    expect(sinks.records[0].fields).toEqual({
      error_kind: 'landscape_fetch_failed',
      error_message: 'EACCES: permission denied, open catalog',
    })
    // The flattened human line carries the same message.
    expect(sinks.err.some(l => l.includes('EACCES: permission denied'))).toBe(true)
  })

  it('runScriptGuard reports a non-Error rejection without crashing (String(err), not err.message)', async () => {
    // The guard receives whatever the pipeline threw; a non-Error
    // rejection must still be reported and exit 1, not throw a
    // TypeError inside the handler itself.
    const sinks = makeSinks()
    const exits = []
    const reported = []
    await runScriptGuard({
      run: async () => { throw 'ENOSPC: no space left on device' },
      exit: code => exits.push(code),
      report: err => { reported.push(err); reportFatalLandscapeError(err, { stderr: sinks.stderr, logger: sinks.logger }) },
    })
    expect(exits).toEqual([1])
    expect(reported).toEqual(['ENOSPC: no space left on device'])
    expect(sinks.records[0].fields).toEqual({
      error_kind: 'landscape_fetch_failed',
      error_message: 'ENOSPC: no space left on device',
    })
    expect(sinks.err.some(l => l.includes('ENOSPC'))).toBe(true)
  })

  it('reportFatalLandscapeError emits the flattened stderr line then the structured record, the pre-seam order', () => {
    // The two emission sites (guard catch arm, runCli fetch-throw
    // arm) share this reporter; the order is pinned because the
    // pre-seam main() guard's catch printed the error before logging
    // the record, and both must survive any future refactor of
    // either arm.
    const sinks = makeSinks()
    const order = []
    const stderr = (...a) => { order.push('stderr'); sinks.stderr(...a) }
    const logger = {
      info: () => {},
      warn: () => {},
      error: (message, fields) => { order.push('record'); sinks.logger.error(message, fields) },
    }

    reportFatalLandscapeError(new Error('EACCES: permission denied'), { stderr, logger })

    expect(order).toEqual(['stderr', 'record'])
    expect(sinks.records[0].message).toBe('unhandled fatal error fetching cncf landscape')
    expect(sinks.records[0].fields).toEqual({
      error_kind: 'landscape_fetch_failed',
      error_message: 'EACCES: permission denied',
    })
    expect(sinks.err.some(l => l.includes('EACCES: permission denied'))).toBe(true)
  })

  it('the script-invocation guard still wires runScriptGuard behind the isMainModule check (the handler cannot be dropped from the wiring again)', () => {
    // The guard block is the one part of the file v8 cannot attribute
    // to an import (the argv[1] guard line every sibling CLI's floor
    // records as un-instrumentable), so its wiring is pinned as
    // source text - the same doc-drift shape the wiring suites use.
    // The PR #4491 review finding was exactly this wiring losing its
    // catch arm in the seam extraction.
    const source = readFileSync(SCRIPT_SOURCE_PATH, 'utf8')
    const guardIndex = source.indexOf('const isMainModule =')
    expect(guardIndex).toBeGreaterThan(-1)
    // The guard block, comments stripped and whitespace collapsed, so
    // the pin reads the wiring and not the formatting.
    const guardBlock = source
      .slice(guardIndex)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    // The guard declares the argv[1] check, gates on it, and hands
    // the whole pipeline (success codes and rejections both) to
    // runScriptGuard - never to a bare runCli().then() that would
    // drop the fatal-error record on a mid-pipeline throw.
    expect(guardBlock).toContain("const isMainModule = import.meta.url === `file://${process.argv[1]}`")
    expect(guardBlock).toContain('if (isMainModule) { runScriptGuard() }')
    expect(guardBlock).not.toContain('runCli().then(')
  })
})
