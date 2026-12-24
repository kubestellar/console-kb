/**
 * Shared read-once constants for the mission-generator scripts.
 *
 * Extracted from the five top-level scripts that used to re-declare the
 * same three env-var parsers at the top of their file — see
 * kubestellar/console-kb#3500. Values are captured at module load, matching
 * the previous behaviour of the inline `const DRY_RUN = ...` etc.
 *
 * Consumers can still override per-suite via the standard vitest pattern
 * (mutate `process.env.<VAR>`, `vi.resetModules()`, dynamic-import the
 * consumer script — the fresh module graph re-imports this file and
 * re-evaluates the constants against the current env).
 *
 * Scope note (#4420 completion): only `DRY_RUN` lives here. The batch
 * constants (BATCH_INDEX/BATCH_SIZE) were removed once the last of their
 * consumers moved to runGeneration's injected-env inline parsing
 * (#4040/#4058/#4084, then #4420/#4426 dropped the two surviving
 * imports): read-once module constants are incompatible with the
 * env-injection seam the in-process tests drive, and the module's
 * unguarded `BATCH_INDEX` parser (`parseInt('')` is NaN, which passes
 * the `!= null` batch arm and silently processes zero items) is the
 * exact divergence shape those issues documented. A generator that
 * needs batch parsing parses `env.BATCH_INDEX` inline with the
 * empty-string refusal — see generate-cncf-missions.mjs's
 * parseBatchIndex() and the runGeneration suites' empty-string arms.
 * lib-batch-env-dead-exports-drift.test.mjs pins this export set.
 */

// True when DRY_RUN=true (case-sensitive). Anything else — including
// undefined, empty string, '1', 'yes' — is false. Match this exactly to
// preserve behaviour of the five previous inline copies.
export const DRY_RUN = process.env.DRY_RUN === 'true'
