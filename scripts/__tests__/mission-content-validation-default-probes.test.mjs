import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  defaultCheckUrl,
  defaultCheckImage,
  validateContainerImageRef,
  validateProbeUrl,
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

  it("returns '000' for internal targets without invoking curl (SSRF guard, #4008)", () => {
    // The probe URL is PR-controlled (metadata.helmRepoUrl verbatim; the
    // `helm repo add`/bare-URL regexes). Without the gate, a fork PR can
    // make the GitHub-hosted runner GET the cloud metadata endpoint or any
    // loopback/private service and read the status code back from the
    // PR-visible finding text. A stub `curl` records its argv: the
    // assertion is that the internal targets never reach it.
    const dir = mkdtempSync(join(tmpdir(), 'curl-ssrf-'))
    const argvFile = join(dir, 'argv.json')
    const stub = join(dir, 'curl')
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\necho 200\n`)
    chmodSync(stub, 0o755)
    process.env.PATH = dir
    try {
      for (const url of [
        'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
        'http://127.0.0.1:8080/healthz',
        'http://10.0.0.1/admin',
        'http://[::ffff:127.0.0.1]/',
        'http://localhost/',
        'ftp://example.com/',
      ]) {
        expect(defaultCheckUrl(url)).toBe('000')
      }
      // No probe ran at all: the stub was never invoked for these URLs.
      expect(existsSync(argvFile)).toBe(false)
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

  // ── registry-host arms (#4414, CWE-918) ─────────────────────────────────
  // The registry host of a PR-controlled containerImages entry is where
  // `crane digest` opens its TCP+TLS connection. The #4007 flag checks
  // never looked at the network destination, so a ref naming an internal
  // host (private RFC 1918, RFC 6598 CGNAT, link-local cloud metadata,
  // loopback, `localhost`) passed and the PR-triggered validation runner
  // dialed it, handing a fork PR a reachability oracle. These arms pin the
  // widened validator: the refs below must be rejected before any exec.
  it('rejects a registry host that is a private IPv4 literal with a port', () => {
    expect(validateContainerImageRef('10.0.0.1:5000/foo')).toBe(false)
  })

  it('rejects a registry host that is the cloud metadata address', () => {
    expect(validateContainerImageRef('169.254.169.254:80/steal')).toBe(false)
    expect(validateContainerImageRef('169.254.169.254/app')).toBe(false)
  })

  it('rejects a registry host that is loopback, in either spelling', () => {
    expect(validateContainerImageRef('127.0.0.1/foo')).toBe(false)
    expect(validateContainerImageRef('localhost:5000/foo')).toBe(false)
    expect(validateContainerImageRef('localhost/foo')).toBe(false)
  })

  it('rejects RFC 1918 and CGNAT registry literals', () => {
    expect(validateContainerImageRef('192.168.1.5/foo')).toBe(false)
    expect(validateContainerImageRef('172.16.3.4/foo')).toBe(false)
    expect(validateContainerImageRef('100.100.100.200/latest/meta-data')).toBe(false)
  })

  it('rejects IPv6 literal registry hosts, including the bracketed and mapped forms', () => {
    expect(validateContainerImageRef('[::1]:5000/foo')).toBe(false)
    expect(validateContainerImageRef('[::ffff:127.0.0.1]/foo')).toBe(false)
    expect(validateContainerImageRef('[fd00::1]/foo')).toBe(false)
  })

  it('rejects any literal-IP registry host, public included', () => {
    // A public IP literal at the registry position is still a runner
    // steering its connection at a specific address; every real mission
    // registry is a DNS name.
    expect(validateContainerImageRef('8.8.8.8/foo')).toBe(false)
  })

  it('still accepts DNS-named registries, with and without ports', () => {
    expect(validateContainerImageRef('ghcr.io/example/app:v1.0.0')).toBe(true)
    expect(validateContainerImageRef('myregistry.example.com:5000/app:v2')).toBe(true)
    expect(validateContainerImageRef('docker.io/library/nginx')).toBe(true)
  })

  it('still accepts registry-less refs (docker.io default) and rejects none of the #4007 arms', () => {
    expect(validateContainerImageRef('nginx:latest')).toBe(true)
    expect(validateContainerImageRef('library/alpine')).toBe(true)
    expect(validateContainerImageRef('--help')).toBe(false)
  })

  it('defaultCheckImage returns false for private-host refs without invoking crane', () => {
    // Same seam assertion as the flag-shaped arm below: a rejected ref
    // must never reach the exec.
    process.env.PATH = '/var/empty'
    expect(defaultCheckImage('169.254.169.254:80/steal')).toBe(false)
    expect(defaultCheckImage('10.0.0.1:5000/foo')).toBe(false)
  })

  it('runContentValidation reports a private-registry-host containerImages entry as a warning and never calls checkImage for it', () => {
    const seen = []
    const dir = mkdtempSync(join(tmpdir(), 'mcv-ssrf-'))
    try {
      const mission = {
        metadata: {
          name: 'ssrf-probe',
          containerImages: ['169.254.169.254:80/steal'],
        },
      }
      const missionPath = join(dir, 'ssrf-probe.json')
      writeFileSync(missionPath, JSON.stringify(mission))

      const { findings } = runContentValidation([missionPath], [], {
        checkImage: img => {
          seen.push(img)
          return true
        },
      })

      expect(seen).toEqual([])
      expect(findings).toEqual([
        {
          level: 'warning',
          filePath: missionPath,
          message: 'Container image not found in registry: 169.254.169.254:80/steal',
        },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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

describe('mission-content-validation validateProbeUrl (SSRF guard, #4008)', () => {
  // The URLs reaching defaultCheckUrl are PR-controlled strings placed at
  // the `curl <url>` argv position. The named validator must reject
  // internal targets and flag-shaped strings before any exec, mirroring
  // validateContainerImageRef for the crane site (#4007) and reusing the
  // shared literal check from lib/url-fetch-guard.mjs so the two sites
  // cannot drift.
  it('rejects the cloud metadata endpoint', () => {
    expect(validateProbeUrl('http://169.254.169.254/latest/meta-data/')).toBe(false)
  })

  it('rejects loopback, private and IPv4-mapped IPv6 literals', () => {
    expect(validateProbeUrl('http://127.0.0.1:8080/healthz')).toBe(false)
    expect(validateProbeUrl('http://10.0.0.1/admin')).toBe(false)
    expect(validateProbeUrl('http://[::ffff:127.0.0.1]/')).toBe(false)
  })

  it('rejects localhost and non-http(s) schemes', () => {
    expect(validateProbeUrl('http://localhost/')).toBe(false)
    expect(validateProbeUrl('ftp://example.com/')).toBe(false)
    expect(validateProbeUrl('file:///etc/passwd')).toBe(false)
  })

  it('rejects flag-shaped strings curl would parse as options', () => {
    expect(validateProbeUrl('-o /etc/passwd')).toBe(false)
    expect(validateProbeUrl('--config /home/runner/config')).toBe(false)
  })

  it('rejects non-strings and empty strings', () => {
    expect(validateProbeUrl(null)).toBe(false)
    expect(validateProbeUrl(undefined)).toBe(false)
    expect(validateProbeUrl(123)).toBe(false)
    expect(validateProbeUrl('')).toBe(false)
  })

  it('accepts public http(s) URLs, including public IP literals', () => {
    expect(validateProbeUrl('https://charts.example.com/index.yaml')).toBe(true)
    expect(validateProbeUrl('http://8.8.8.8/')).toBe(true)
  })
})

describe('mission-content-validation runContentValidation SSRF reporting (#4008)', () => {
  it('reports a metadata-endpoint helmRepoUrl as unreachable without probing it', () => {
    // With the default (unguarded) checkUrl this mission would make the
    // runner GET http://169.254.169.254/... and embed the response's
    // status code in the PR-visible finding. The injectable checkUrl seam
    // must never see the internal URL: with the gate in place the mission
    // is classified unreachable at the validator, before the probe.
    const seen = []
    const dir = mkdtempSync(join(tmpdir(), 'mcv-ssrf-'))
    try {
      const mission = {
        metadata: { helmRepoUrl: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/' },
      }
      const filePath = join(dir, 'mission.json')
      writeFileSync(filePath, JSON.stringify(mission))
      const result = runContentValidation([filePath], [], {
        checkUrl: url => {
          seen.push(url)
          return '200'
        },
        checkImage: () => true,
      })
      // The internal URL never reaches the probe seam.
      expect(seen).toEqual([])
      // ... and it is reported as an error finding, not a pass.
      const helmErrors = result.findings.filter(f =>
        f.message.startsWith('Helm repo URL unreachable or invalid')
      )
      expect(helmErrors.map(f => f.message)).toEqual([
        'Helm repo URL unreachable or invalid: http://169.254.169.254/latest/meta-data/iam/security-credentials/ (HTTP 000)',
      ])
      expect(result.errors).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
