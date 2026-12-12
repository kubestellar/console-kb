# Incident Response: Scheduled/Publish Workflow Job Failure — index

This directory is the split form of the former single-file runbook
`runbooks/incident-response-scheduled-workflow-failure.md` (2 105 lines,
a measured merge hotspot: six distinct PRs touched it in seven days,
three pairs open concurrently — #4145). Each part is a self-contained
section group; every former heading anchor is preserved inside its part,
so a former deep link resolves by appending the same anchor to the part
that now carries the heading. The former monolithic path remains as a
short index page pointing here.

| Part | Former sections |
|------|-----------------|
| [`scope-and-incident-classes.md`](./scope-and-incident-classes.md) | Scope; Event-triggered reusable-workflow callers (same gap, different trigger); Incident class: correlated `startup_failure` bursts across all four `pull_request_target` workflows |
| [`push-triggered-incident-class.md`](./push-triggered-incident-class.md) | Incident class: push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert (three causes: the merge-race red flash, the coverage-threshold dip, and the exec-site ledger line drift) |
| [`detection-and-response.md`](./detection-and-response.md) | Symptoms; Detection; Immediate mitigation; Root-cause follow-up; Prevention (fixed for every workflow in the table above; one workflow outside it remains tracked separately) |
| [`prevention-specs.md`](./prevention-specs.md) | Prevention (specs tracked, not implemented by this runbook), specs 1-12 |

Split rules honoured (#4145): four content files (plus this index), each
at least 150 lines; no behaviour change — no code, workflow, or test
content moved, only this document; every heading anchor reachable from
this index; the former monolithic path remains a generated index so the
doc-drift suites and every in-repo link keep resolving.
