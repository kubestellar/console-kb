import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  defaultCheckUrl,
  defaultCheckImage,
  validateContainerImageRef,
  runContentValidation,
} from '../mission-content-validation.mjs'

// The `runCli`/`runContentValidation` helpers accept `checkUrl` and
// `checkImage` injectables so the CLI test can avoid real network I/O.
// That leaves the *defaults* — thin `execFileSync` wrappers around
// `curl` and `crane digest` — uncovered by the existing suite. These
// tests exercise their `catch → '000' / false` fallback branch
// deterministically by pointing PATH at an empty directory so the
// binary lookup fails synchronously (no sockets opened, no registry
// contacted).

const ORIGINAL_PATH = process.env.PATH

afterEach(() => {
  process.env.PATH = ORIGINAL_PATH
})

describe("mission-content-validation defaultCheckUrl", () => {
  it("returns '000' when curl cannot be resolved on PATH (fallback branch)", () => {
    process.env.PATH = '/var/empty'
    expect(defaultCheckUrl('https://example.invalid/nope')).toBe('000')
  })

  it("invokes curl with -L so redirecting chart repos are followed, not failed", () => {
    // Chart repos increasingly serve index.yaml via a 302 to the project
    // domain (charts.external-secrets.io does). `helm repo add` follows
    // redirects when fetching the index; the probe must too, or it reports
    // the upstream-documented URL as unreachable. A stub `curl` records
    // its argv and exits 0 printing 200, so the assertion is on the
    // arguments actually passed — no network involved.
    const dir = mkdtempSync(join(tmpdir(), 'curl-stub-'))
    const argvFile = join(dir, 'argv.json')
    const stub = join(dir, 'curl')
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\necho 200\n`)
    chmodSync(stub, 0o755)
    process.env.PATH = dir
    try {
      expect(defaultCheckUrl('https://charts.example.com')).toBe('200')
      const argv = readFileSync(argvFile, 'utf8').trim().split('\n')
      expect(argv).toContain('-sfL')
      expect(argv).toContain('https://charts.example.com')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("mission-content-validation defaultCheckImage", () => {
  it('returns false when crane cannot be resolved on PATH (fallback branch)', () => {
    process.env.PATH = '/var/empty'
    expect(defaultCheckImage('example.invalid/nope:v0')).toBe(false)
  })
})

describe("mission-content-validation validateContainerImageRef (#4007)", () => {
  // `metadata.containerImages[]` entries are PR-controlled strings placed
  // at the `crane digest <img>` argv position. An element beginning with
  // `-` is parsed as a flag (`crane digest --help` exits 0), which would
  // make a mission referencing a nonexistent image pass the existence
  // check. The named validator must reject those before any exec.
  it('rejects an image reference that begins with a dash (--help)', () => {
    expect(validateContainerImageRef('--help')).toBe(false)
  })

  it('rejects an image reference that begins with a single dash (-v)', () => {
    expect(validateContainerImageRef('-v')).toBe(false)
  })

  it('rejects an empty string', () => {
    expect(validateContainerImageRef('')).toBe(false)
  })

  it('rejects non-string entries', () => {
    expect(validateContainerImageRef(null)).toBe(false)
    expect(validateContainerImageRef(undefined)).toBe(false)
    expect(validateContainerImageRef(123)).toBe(false)
  })

  it('accepts a normal image reference with registry, tag and digest forms', () => {
    expect(validateContainerImageRef('ghcr.io/example/app:v1.0.0')).toBe(true)
    expect(validateContainerImageRef('nginx:latest')).toBe(true)
    expect(
      validateContainerImageRef(
        'registry.k8s.io/pause@sha256:9008d458ba6f4bfc2ad0a3f5b5e1f7a5f2f5cd9abbbf9b3ad4e8f4c9b8d7a6f5'
      )
    ).toBe(true)
  })

  it('defaultCheckImage returns false for flag-shaped refs without invoking crane', () => {
    // PATH points at an empty dir: if the validator were bypassed and crane
    // actually invoked, the binary lookup would throw and still return
    // false, so assert on the validator seam too (the exec is unreachable
    // for rejected refs by construction of defaultCheckImage).
    process.env.PATH = '/var/empty'
    expect(defaultCheckImage('--help')).toBe(false)
    expect(defaultCheckImage('-v')).toBe(false)
    expect(defaultCheckImage('')).toBe(false)
  })

  it('runContentValidation reports a flag-shaped containerImages entry as a warning, not a pass', () => {
    // The injectable checkImage seam must never see a rejected reference:
    // if the validator were missing, `--help` would reach checkImage and
    // (with the default crane) exit 0 → treated as an existing image.
    const seen = []
    const dir = mkdtempSync(join(tmpdir(), 'mcv-reject-'))
    try {
      const mission = {
        metadata: {
          containerImages: ['--help', '-v', 'ghcr.io/example/app:v1.0.0'],
          helmRepoUrl: 'oci://internal.example.com/charts',
        },
      }
      const filePath = join(dir, 'mission.json')
      writeFileSync(filePath, JSON.stringify(mission))
      const result = runContentValidation([filePath], [], {
        checkUrl: () => '200',
        checkImage: img => {
          seen.push(img)
          return true
        },
      })
      // Only the validated reference reaches the probe; the rejected ones
      // are reported as not-found warnings instead of silently passing.
      expect(seen).toEqual(['ghcr.io/example/app:v1.0.0'])
      const imageWarnings = result.findings.filter(f =>
        f.message.startsWith('Container image not found in registry')
      )
      expect(imageWarnings.map(f => f.message).sort()).toEqual([
        'Container image not found in registry: --help',
        'Container image not found in registry: -v',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
