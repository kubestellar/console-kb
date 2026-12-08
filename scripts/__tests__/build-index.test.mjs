import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdir, writeFile, rm, readFile } from 'fs/promises';
import { join } from 'path';
import { buildIndex, computeIndex } from '../build-index.mjs';
import { readFileSync } from 'fs';

const TEST_DIR = join(process.cwd(), 'solutions', '_test-build-index');

describe('buildIndex', () => {
  beforeAll(async () => {
    await mkdir(join(TEST_DIR, 'troubleshooting'), { recursive: true });
    await mkdir(join(TEST_DIR, 'security'), { recursive: true });
    
    await writeFile(join(TEST_DIR, 'troubleshooting', 'fix-crash.yaml'), `
title: Fix CrashLoopBackOff
description: Resolve pods stuck in CrashLoopBackOff
type: troubleshoot
tags:
  - pod
  - restart
  - crashloop
metadata:
  targetResourceKinds:
    - Pod
  difficulty: beginner
  issueTypes:
    - CrashLoopBackOff
`);
    
    await writeFile(join(TEST_DIR, 'security', 'rbac-fix.json'), JSON.stringify({
      title: 'Fix RBAC Denied Errors',
      description: 'Resolve RBAC permission issues',
      type: 'troubleshoot',
      tags: ['rbac', 'security'],
      metadata: {
        targetResourceKinds: ['ClusterRole', 'RoleBinding'],
        cncfProjects: [],
        difficulty: 'advanced',
        maturity: 'graduated',
        qualityScore: 85,
        projectVersion: '2.1.0',
      }
    }));

    await writeFile(join(TEST_DIR, 'troubleshooting', 'invalid.yaml'), 'not: valid: yaml: {{{}}}');
  });

  afterAll(async () => {
    await rm(TEST_DIR, { recursive: true, force: true });
  });

  it('should generate index with valid missions', async () => {
    const index = await buildIndex(TEST_DIR);
    expect(index.version).toBe(1);
    expect(index.generatedAt).toBeTruthy();
    expect(index.missions.length).toBeGreaterThanOrEqual(2);
  });

  it('should extract metadata from YAML missions', async () => {
    const index = await buildIndex(TEST_DIR);
    const crash = index.missions.find(m => m.title === 'Fix CrashLoopBackOff');
    expect(crash).toBeDefined();
    expect(crash.tags).toContain('pod');
    expect(crash.targetResourceKinds).toContain('Pod');
    expect(crash.difficulty).toBe('beginner');
    expect(crash.issueTypes).toContain('CrashLoopBackOff');
  });

  it('should extract metadata from JSON missions', async () => {
    const index = await buildIndex(TEST_DIR);
    const rbac = index.missions.find(m => m.title === 'Fix RBAC Denied Errors');
    expect(rbac).toBeDefined();
    expect(rbac.tags).toContain('rbac');
    expect(rbac.targetResourceKinds).toContain('ClusterRole');
    expect(rbac.difficulty).toBe('advanced');
  });

  it('should skip invalid files gracefully', async () => {
    const index = await buildIndex(TEST_DIR);
    const invalid = index.missions.find(m => m.path?.includes('invalid'));
    expect(invalid).toBeUndefined();
  });

  it('should sort missions by title', async () => {
    const index = await buildIndex(TEST_DIR);
    for (let i = 1; i < index.missions.length; i++) {
      expect(index.missions[i].title.localeCompare(index.missions[i-1].title)).toBeGreaterThanOrEqual(0);
    }
  });

  it('should include count in index', async () => {
    const index = await buildIndex(TEST_DIR);
    expect(index.count).toBe(index.missions.length);
  });

  it('should include versioning metadata when present', async () => {
    const index = await buildIndex(TEST_DIR);
    const rbac = index.missions.find(m => m.title === 'Fix RBAC Denied Errors');
    expect(rbac).toBeDefined();
    expect(rbac.maturity).toBe('graduated');
    expect(rbac.projectVersion).toBe('2.1.0');
    // qualityScore: 85 is hand-curated in the fixture JSON and must be preserved.
    // The scorer runs but its computed result (58) is NOT used when a curated value exists.
    expect(rbac.qualityScore).toBe(85);
    expect(rbac.qualityPass).toBe(true); // 85 >= 60 (MIN_SCORE)
    // Breakdown is always from the live scorer (structural metadata, not the stored score)
    expect(rbac.qualityBreakdown).toBeDefined();
    // Arrays capped to max 5 entries
    expect(Array.isArray(rbac.qualityIssues)).toBe(true);
    expect(rbac.qualityIssues.length).toBeLessThanOrEqual(5);
    expect(Array.isArray(rbac.qualitySuggestions)).toBe(true);
    expect(rbac.qualitySuggestions.length).toBeLessThanOrEqual(5);
  });

  it('should omit versioning metadata when absent', async () => {
    const index = await buildIndex(TEST_DIR);
    const crash = index.missions.find(m => m.title === 'Fix CrashLoopBackOff');
    expect(crash).toBeDefined();
    expect(crash.maturity).toBeUndefined();
    expect(crash.projectVersion).toBeUndefined();
    // No hand-curated qualityScore in the YAML fixture, so the scorer's result is used.
    // Score is deterministic: five weighted dimensions on a fixed-content fixture = 58.
    expect(crash.qualityScore).toBe(58);
    expect(crash.qualityPass).toBe(false); // 58 < 60 (MIN_SCORE)
  });

  // Category derivation precedence (#4086): top-level category wins,
  // metadata.category is read second, directory-name fallback is last.
  // Before the fix, metadata.category was never read, so a runbook-shaped
  // fixture published its filename ("runbook-fixture.json") as category.
  it('derives category from metadata.category when top-level is absent', async () => {
    await mkdir(join(TEST_DIR, 'runbook-fixture'), { recursive: true });
    await writeFile(
      join(TEST_DIR, 'runbook-fixture', 'runbook-fixture.json'),
      JSON.stringify({
        title: 'Runbook Fixture Category',
        description: 'Fixture declaring its category under metadata, like every runbooks/*.json',
        type: 'maintain',
        tags: ['fixture'],
        metadata: { category: 'runbook' },
      }),
    );
    try {
      const index = await buildIndex(TEST_DIR);
      const mission = index.missions.find(m => m.title === 'Runbook Fixture Category');
      expect(mission).toBeDefined();
      expect(mission.category).toBe('runbook');
    } finally {
      await rm(join(TEST_DIR, 'runbook-fixture'), { recursive: true, force: true });
    }
  });

  it('keeps top-level category winning over metadata.category', async () => {
    await mkdir(join(TEST_DIR, 'mixed-fixture'), { recursive: true });
    await writeFile(
      join(TEST_DIR, 'mixed-fixture', 'mixed-fixture.json'),
      JSON.stringify({
        title: 'Mixed Fixture Category',
        description: 'Fixture declaring both category placements; top-level must win',
        type: 'troubleshoot',
        tags: ['fixture'],
        category: 'top-level-wins',
        metadata: { category: 'metadata-loses' },
      }),
    );
    try {
      const index = await buildIndex(TEST_DIR);
      const mission = index.missions.find(m => m.title === 'Mixed Fixture Category');
      expect(mission).toBeDefined();
      expect(mission.category).toBe('top-level-wins');
    } finally {
      await rm(join(TEST_DIR, 'mixed-fixture'), { recursive: true, force: true });
    }
  });

  it('falls back to the second path segment when no category is declared', async () => {
    // fix-crash.yaml declares no category in either placement, so the
    // fallback fires: relPath is solutions/_test-build-index/troubleshooting/
    // fix-crash.yaml and pathParts[1] ('_test-build-index') is the derived
    // category - unchanged behavior for the ~1725 missions that declare no
    // category anywhere (in the real tree that segment is the fixes/
    // subdirectory).
    const index = await buildIndex(TEST_DIR);
    const crash = index.missions.find(m => m.title === 'Fix CrashLoopBackOff');
    expect(crash).toBeDefined();
    expect(crash.category).toBe('_test-build-index');
  });

  describe('CI-observability summary', () => {
    const SUMMARY_FILE = join(TEST_DIR, '_step-summary.md');

    afterAll(async () => {
      await rm(SUMMARY_FILE, { force: true });
      delete process.env.GITHUB_STEP_SUMMARY;
    });

    it('appends a markdown summary table to $GITHUB_STEP_SUMMARY when it is set', async () => {
      await writeFile(SUMMARY_FILE, '');
      process.env.GITHUB_STEP_SUMMARY = SUMMARY_FILE;

      const index = await buildIndex(TEST_DIR);

      const summaryContent = readFileSync(SUMMARY_FILE, 'utf8');
      expect(summaryContent).toContain('Mission Index Build Summary');
      expect(summaryContent).toContain('Files scanned');
      expect(summaryContent).toContain('Missions indexed');
      expect(summaryContent).toContain(`| Missions indexed | ${index.missions.length} |`);
    });

    it('does not touch $GITHUB_STEP_SUMMARY when it is unset', async () => {
      delete process.env.GITHUB_STEP_SUMMARY;
      // Should not throw even though no summary file is configured.
      await expect(buildIndex(TEST_DIR)).resolves.toBeDefined();
    });
  });
});

// The read-only projections used by runbook-catalog-invariants.test.mjs's
// orphan-index race discriminator: computeIndex() must return exactly the
// index buildIndex() writes (minus the generatedAt build timestamp), and
// must not write any file - the discriminator's whole value is that a test
// can compare "what would a fresh build index" against the checked-in
// artifact without mutating the tree.
describe('computeIndex (read-only projection)', () => {
  // Own fixture: the first describe's afterAll removes TEST_DIR before
  // this block's tests run, so recreate a minimal tree here.
  const PROJ_DIR = join(TEST_DIR, 'troubleshooting');

  beforeAll(async () => {
    await mkdir(PROJ_DIR, { recursive: true });
    await writeFile(join(PROJ_DIR, 'compute-probe.json'), JSON.stringify({
      title: 'Compute Probe',
      description: 'Fixture for the read-only projection tests.',
      type: 'troubleshoot',
    }));
    await writeFile(join(PROJ_DIR, 'compute-invalid.json'), 'not: valid: json: {{{}}}');
    await writeFile(join(TEST_DIR, 'index.json'), '');
  });

  afterAll(async () => {
    await rm(TEST_DIR, { recursive: true, force: true });
  });

  it('returns the same missions buildIndex writes, plus skipped/totalFiles, without writing', async () => {
    const built = await buildIndex(TEST_DIR);
    const computed = await computeIndex(TEST_DIR);

    expect(computed.version).toBe(1);
    expect(computed.count).toBe(built.count);
    expect(computed.missions).toEqual(built.missions);
    expect(computed.skipped).toBeGreaterThan(0); // the compute-invalid.json fixture
    expect(computed.totalFiles).toBe(computed.missions.length + computed.skipped);
    expect(computed.generatedAt).toBeUndefined();
  });

  it('leaves the on-disk index byte-identical when only computeIndex runs', async () => {
    const before = await readFile(join(TEST_DIR, 'index.json'), 'utf8');
    await computeIndex(TEST_DIR);
    const after = await readFile(join(TEST_DIR, 'index.json'), 'utf8');
    expect(after).toBe(before);
  });

  it('does not touch $GITHUB_STEP_SUMMARY', async () => {
    const SUMMARY_FILE = join(TEST_DIR, '_compute-summary.md');
    await writeFile(SUMMARY_FILE, '');
    process.env.GITHUB_STEP_SUMMARY = SUMMARY_FILE;
    try {
      await computeIndex(TEST_DIR);
      const content = readFileSync(SUMMARY_FILE, 'utf8');
      expect(content).toBe('');
    } finally {
      delete process.env.GITHUB_STEP_SUMMARY;
      await rm(SUMMARY_FILE, { force: true });
    }
  });
});
