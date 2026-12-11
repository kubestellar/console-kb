# scripts/catalogs/

Project-catalog data modules used by the mission generators and outreach
tooling. These are data, not CLI entrypoints or library code, and are kept
separate from the rest of `scripts/` for that reason (console-kb#3637).

| file | provenance |
| --- | --- |
| `cncf-projects.mjs` | **Regenerated.** Written by [`scripts/fetch-cncf-landscape.mjs`](../fetch-cncf-landscape.mjs). Do not hand-edit — rerun the fetch script instead. |
| `k8s-platforms.mjs` | Hand-maintained. |
| `other-projects.mjs` | Hand-maintained. |

These modules live here, not at the old flat `scripts/` paths; the
back-compat re-export shims that once bridged the move were removed in
#3835 together with the last flat-path import.
