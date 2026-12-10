# Incident Response: Scheduled/Publish Workflow Job Failure

This runbook was split into four section files (#4145, the merge-hotspot
remediation): it had grown to 2 105 lines while six PRs in seven days
touched it, three pairs concurrently. The content now lives in
[`runbooks/incident-response-scheduled-workflow-failure/`](./incident-response-scheduled-workflow-failure/):

| Former section | Now in |
|----------------|--------|
| Scope; Event-triggered reusable-workflow callers; Incident class: correlated `startup_failure` bursts | [`scope-and-incident-classes.md`](./incident-response-scheduled-workflow-failure/scope-and-incident-classes.md) |
| Incident class: push-triggered `Fuzzing`/`Scripts Tests` failures | [`push-triggered-incident-class.md`](./incident-response-scheduled-workflow-failure/push-triggered-incident-class.md) |
| Symptoms; Detection; Immediate mitigation; Root-cause follow-up; Prevention (fixed) | [`detection-and-response.md`](./incident-response-scheduled-workflow-failure/detection-and-response.md) |
| Prevention (specs tracked, not implemented by this runbook) | [`prevention-specs.md`](./incident-response-scheduled-workflow-failure/prevention-specs.md) |

Every former heading is preserved verbatim inside its part, so a former
deep link of the form
`.../incident-response-scheduled-workflow-failure.md#prevention-specs-tracked-not-implemented-by-this-runbook`
resolves by appending the same anchor to the part that carries the
heading (`prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook`).
The directory's [`README.md`](./incident-response-scheduled-workflow-failure/README.md)
indexes every section.
