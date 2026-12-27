# Session: PR #4491 review fix - the dropped guard .catch and the docstring's exit-1 claim

Date: 2026-12-26 (~23:15-23:55Z). Branch
`quality/landscape-main-inprocess` (local pr4491), review-fix pass 1
of 6. Session note for THIS PR only, per the shared-notes-avoidance
rule.

## The findings (2 inline, one medium one low, plus a docs-currency
duplicate of the low)

1. [correctness/medium] The seam extraction dropped the
   script-invocation guard's `.catch()`: `runCli` only converts
   fetchImpl throws to exit codes, so a mid-pipeline throw
   (resp.text(), parse/render, or the write - an EACCES on the
   catalog is the most likely by-hand failure) escaped as an
   unhandled rejection: Node exits 1 but the structured
   `landscape_fetch_failed` record and the flattened stderr line were
   never emitted - the observability the pre-seam `main().catch()`
   carried, lost exactly where it existed. Reviewer reproduced with
   an injected throwing writeFile.
2. [correctness/low] + [docs-currency/low] (the same finding twice):
   the `runCli` docstring claimed it returns 1 on "a thrown pipeline
   error (after logging both)" - the code neither catches, logs, nor
   converts those.

## The fix

`scripts/fetch-cncf-landscape.mjs`:

- `reportFatalLandscapeError(err, {stderr, logger})` exported: the
  flattened stderr line then the structured
  `landscape_fetch_failed` record (the pre-seam order), shared by the
  guard's catch arm and runCli's fetch-throw arm so the two emission
  sites cannot drift. Stringifies non-Error throws (`String(err)`)
  so a string rejection cannot crash the handler itself.
- `runScriptGuard({run, exit, report})` exported: the guard body -
  `await run()`; non-zero resolved code -> `exit(code)` (the new
  return-code contract); rejection -> `report(err)` + `exit(1)` (the
  restored pre-seam catch). The argv[1] guard block reduces to
  `if (isMainModule) runScriptGuard()`.
- `runCli` docstring narrowed: returns 1 on a failed fetch; every
  other failure rejects to the guard handler. The fetch-throw arm now
  routes through the shared reporter.
- File-header note added describing the two-layer error contract.

Coverage motivated the guard extraction: leaving `.then(...).catch(...)`
inline in the un-instrumentable argv[1] block measured 94.11 against
the 93.91 floor (0.2 margin, below the ~2-point slack the floors
carry for CI/local drift; floors never move down). Extracting the
handler behind the same injectable-seam convention the PR itself
uses measured 97.14.

`__tests__/fetch-cncf-landscape-runcli.test.mjs` 7 -> 13 tests:
rejection-not-conversion on a throwing write (the reviewer's repro,
pinned so the docstring cannot claim it again), the guard's both arms
(non-zero code -> exit(code); zero -> no exit), the pipeline
rejection -> report -> exit(1) path with the structured record
asserted, the non-Error rejection shape, the reporter's stderr-then-
record order, and the guard wiring pinned as source text (the
doc-drift convention - the argv[1] block is the one part of the file
v8 cannot attribute).

`scripts/lib/ci-test-summary.mjs`:
`CLI_ENTRY_FLOORS['fetch-cncf-landscape.mjs']` 93.91 -> 95.14
(measured 97.14), provenance comment extended with the review-fix
record. Floor moves up per convention.

## Verification

- Suite: 13/13.
- Full scripts suite: 4096 passed + 1 expected fail (was 4089 + 1).
- `CI_COVERAGE=1 npm test`: pass, exit 0, floors gate green,
  `fetch-cncf-landscape.mjs` 97.14 stmts / 94.23 branches, aggregate
  statements 97.14.
- End-to-end spawn of a patched copy (write throws EACCES after a
  good fetch): exit 1, human error + structured
  `landscape_fetch_failed` record both on stderr. Dead-fetch spawn:
  unchanged (record, human error, exit 1).
- jscpd ratchet 5 = baseline; exec-sites ledger 14/0/0; slow-shaped
  gate green (file classifies unshaped).

## Notes

- The reviewer's suggested restoration kept the emission order
  stderr(err)-then-record; the original pre-seam catch printed the
  error before logging too, so the order is preserved as-was, not
  "record first" (my first draft had it backwards; fixed to match
  both the original and the reviewer's snippet).
- PR body updated with the review-fix paragraph, corrected test
  counts (13), floor (95.14), and measured numbers (97.14), since the
  body's claims had gone stale.
