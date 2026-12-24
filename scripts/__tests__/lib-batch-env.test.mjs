/**
 * Unit tests for scripts/lib/batch-env.mjs — the shared read-once
 * constant extracted in kubestellar/console-kb#3500.
 *
 * Because the module captures process.env at load time, each test uses
 * vi.resetModules() + dynamic import to re-read env under the current
 * suite's mutations. This matches the pattern the existing generator
 * tests (mission-executor-composition.test.mjs, ...) already rely on.
 *
 * The module's export set (DRY_RUN only — the batch constants were
 * removed with their last consumer, see the scope note in the module
 * and issue #4420's completion) is pinned by the sibling
 * lib-batch-env-dead-exports-drift.test.mjs; this suite covers the
 * DRY_RUN parsing contract itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEYS = ['DRY_RUN']
const ORIGINAL_ENV = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))

function restoreEnv() {
  for (const k of KEYS) {
    if (ORIGINAL_ENV[k] === undefined) delete process.env[k]
    else process.env[k] = ORIGINAL_ENV[k]
  }
}

async function loadModule() {
  vi.resetModules()
  return await import('../lib/batch-env.mjs')
}

describe('scripts/lib/batch-env.mjs — DRY_RUN', () => {
  beforeEach(() => {
    for (const k of KEYS) delete process.env[k]
  })
  afterEach(restoreEnv)

  it('is true only when DRY_RUN is exactly "true"', async () => {
    process.env.DRY_RUN = 'true'
    const mod = await loadModule()
    expect(mod.DRY_RUN).toBe(true)
  })

  it('is false when DRY_RUN is unset', async () => {
    const mod = await loadModule()
    expect(mod.DRY_RUN).toBe(false)
  })

  it('is false for any non-"true" string, including "1", "yes", "TRUE"', async () => {
    for (const truthyish of ['1', 'yes', 'TRUE', 'True', '']) {
      process.env.DRY_RUN = truthyish
      const mod = await loadModule()
      expect(mod.DRY_RUN, `DRY_RUN=${JSON.stringify(truthyish)}`).toBe(false)
    }
  })
})
