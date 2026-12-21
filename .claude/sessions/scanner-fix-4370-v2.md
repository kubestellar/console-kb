# Session: scanner fix-4370-v2 (auto-merge REQUIRED_CHECKS)

- Issue kubestellar/console-kb#4370: gate named workflow names, gh pr checks
  reports job ids (safety-scan, validate).
- Rebuilt the earlier verified branch scanner/fix-4370 (6cfa51f) on current
  master (c87e09c3e7) with the two residues closed:
  - exec-sites ledger entry moved :47 -> :49 in the same change (the 8-line
    comment shrunk to 2 lines so the shift is minimal; the ledger's own
    contract says a moved site fails until the entry moves with it);
  - rebased past #4371's pin-hardening so the branch no longer carries a
    stale slo-ga4-adoption-signals-drift.test.mjs.
- PR request refused by the relay: the issue carries the filed-for-help
  marker, so it stays open for the next contributor cycle. Branch
  scanner/fix-4370-v2 (head a82042166c) is pushed and ready; the marker's
  removal is the unlock, or a contributor can follow the body's fix
  direction directly.
