#!/usr/bin/env node
// Extracted from the "Review: Security scan" step of
// .github/workflows/cncf-install-gen.yml (see kubestellar/console-kb#3164).
// Scans a single mission file for sensitive/malicious content findings.
//
// Reads the target file path from the FILE env var instead of interpolating
// it directly into inline JS source, removing a script-injection surface.
import { readFileSync } from 'fs';
// Points at scripts/scanner/index.mjs (the implementation), not the
// root-level scripts/scanner.mjs re-export shim: a module in a
// subdirectory must not name a root-level scripts/*.mjs specifier,
// the layering rule scripts/__tests__/import-direction-drift.test.mjs
// enforces (issue #4248).
import { scanMissionFile } from '../scanner/index.mjs';
import { createLogger } from '../lib/logger.mjs';
import { requireFileEnv } from '../lib/cli-file-env.mjs';

const log = createLogger('security-scan-check');

const file = requireFileEnv(log);

const r = scanMissionFile(readFileSync(file, 'utf-8'));
const s = r.scan?.sensitive?.findings?.length || 0;
const m = r.scan?.malicious?.findings?.length || 0;

if (s + m > 0) {
  console.log(`FAIL:${s} sensitive, ${m} malicious`);
  process.exit(1);
} else {
  console.log('PASS');
}
