#!/usr/bin/env node
// Extracted from the "Review: Link validation" step of
// .github/workflows/cncf-install-gen.yml (issue #4402, the #3164
// extraction convention). Prints metadata.sourceUrls.repo for a single
// mission file when the URL is safe to probe from a CI runner, and
// prints nothing when it is not.
//
// The URL reaching the workflow's `curl -sL` is mission-controlled JSON
// (`fixes/cncf-install/*.json` is contributor and LLM-synthesized
// content, and the catalog already carries non-github values there
// today), so the unguarded inline read handed `curl` whatever the
// mission named - including loopback/private/link-local/cloud-metadata
// literals (CWE-918, the #3668/#3704/#4319 class). This script is the
// named validator for that argv element: it reuses the single shared
// scheme/localhost/literal-IP implementation from
// `scripts/lib/url-fetch-guard.mjs` (`assertSafeFetchUrlLiteral`, the
// same guard `mission-content-validation.mjs`'s `validateProbeUrl`
// applies to its own curl probe over the identical mission-content URL
// set), so this site cannot drift from the sibling guard. A URL
// rejected by the guard prints as empty, which the step's existing
// `[ -n "$REPO_URL" ]` test turns into a skipped link check - a
// refused probe, never a merge blocker and never an internal fetch.
//
// An argv element beginning with `-` is rejected the same way
// (`validateProbeUrl`'s rule: `curl` parses it as an option rather
// than a URL; a URL never begins with `-`).
//
// A hostname that only resolves to a private address at connect time
// is the tracked TOCTOU/DNS-rebinding gap, out of scope for this
// literal check - the same boundary `validateProbeUrl` draws.
//
// Reads the target file path from the FILE env var instead of
// interpolating it directly into inline JS source, removing a
// script-injection surface.
import { readFileSync } from 'fs';
import { createLogger } from '../lib/logger.mjs';
import { requireFileEnv } from '../lib/cli-file-env.mjs';
import { assertSafeFetchUrlLiteral } from '../lib/url-fetch-guard.mjs';

const log = createLogger('extract-source-repo-url');

const file = requireFileEnv(log);

const d = JSON.parse(readFileSync(file, 'utf-8'));
const repo = d.metadata?.sourceUrls?.repo || '';

// validateProbeUrl's rule set, applied to this site's URL: a string
// (never another JSON type), never empty, never flag-shaped, and
// within the shared literal-IP/scheme/localhost boundary.
if (typeof repo === 'string' && repo !== '' && !repo.startsWith('-')) {
  try {
    assertSafeFetchUrlLiteral(repo);
    console.log(repo);
  } catch {
    // Guard refusal: print nothing so the workflow's -n test skips the
    // check. The refusal is an audit-side safety boundary, not a
    // catalog verdict (the same polarity #4319's isSafeChartIndexUrl
    // established: a rejected URL is never reported as broken).
  }
}
