import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as shim from '../../sources/llm-synthesizer.mjs';
import * as impl from '../../sources/llm-synthesizer/index.mjs';

const shimSource = readFileSync(
  fileURLToPath(new URL('../../sources/llm-synthesizer.mjs', import.meta.url)),
  'utf8',
);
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

describe('scripts/sources/llm-synthesizer.mjs re-export shim coverage wiring', () => {
  // Same shape as scripts/scanner.mjs (console-kb#3195): the shim is a
  // single `export * from './llm-synthesizer/index.mjs'` line whose v8
  // coverage is only attributed when the module body is evaluated inside
  // the instrumented process. Guard the wiring statically so the shim
  // cannot silently grow local logic or bypass the barrel.
  it('is exactly the re-export of llm-synthesizer/index.mjs', () => {
    expect(shimCodeLines()).toEqual(["export * from './llm-synthesizer/index.mjs';"]);
  });
});

describe('scripts/sources/llm-synthesizer.mjs re-export shim (console-kb#3196)', () => {
  it('re-exports every named export from llm-synthesizer/index.mjs by identity', () => {
    const implKeys = Object.keys(impl).sort();
    const shimKeys = Object.keys(shim).sort();

    expect(shimKeys).toEqual(implKeys);
    for (const key of implKeys) {
      expect(shim[key]).toBe(impl[key]);
    }
  });

  it('exposes the documented public surface consumed by base-source.mjs and tests', () => {
    expect(typeof shim.synthesizeMission).toBe('function');
    expect(typeof shim.sleep).toBe('function');
  });
});
