import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as shim from '../scanner.mjs';
import * as impl from '../scanner/index.mjs';

const shimSource = readFileSync(fileURLToPath(new URL('../scanner.mjs', import.meta.url)), 'utf8');
const shimCodeLines = () =>
  shimSource
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith('//') &&
        !line.startsWith('/*') &&
        !line.startsWith('*'),
    );

describe('scripts/scanner.mjs re-export shim coverage wiring', () => {
  // The shim is a single `export * from './scanner/index.mjs'` line. v8
  // coverage attributes that line to the shim only when the module body is
  // evaluated inside the instrumented process, so guard the wiring
  // statically too: the shim must stay exactly the re-export, with no local
  // logic that could drift away from the barrel, and must not bypass it.
  it('is exactly the re-export of scanner/index.mjs', () => {
    expect(shimCodeLines()).toEqual(["export * from './scanner/index.mjs';"]);
  });
});

describe('scripts/scanner.mjs re-export shim (console-kb#3195)', () => {
  it('re-exports every named export from scanner/index.mjs by identity', () => {
    const implKeys = Object.keys(impl).sort();
    const shimKeys = Object.keys(shim).sort();

    expect(shimKeys).toEqual(implKeys);
    for (const key of implKeys) {
      expect(shim[key]).toBe(impl[key]);
    }
  });

  it('exposes the documented public surface used by workflows, generators and tests', () => {
    for (const name of [
      'validateMissionExport',
      'scanForSensitiveData',
      'scanForMaliciousContent',
      'formatScanResultAsMarkdown',
      'fullScan',
      'scanMissionFile',
    ]) {
      expect(typeof shim[name]).toBe('function');
    }
  });
});
