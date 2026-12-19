# Phase 17 audit — Execution reporting

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Verdict** — Implemented on the feature branch, pending merge and CI.

The `--report` option creates a versioned, machine-readable report for live or dry-run apply and seed operations. It records overall duration, observed ledger metadata, step status, transaction references, funding, recovery observations and diagnostic codes. Failed runs also produce a report when the file can be written.

[Report schema](../../../schemas/execution-report-v1.schema.json) and [CLI guidance](../../cli-usage.md) describe the output and file handling. [Core tests](../../../packages/core/test/execution-report.test.ts) cover field allowlisting and [CLI tests](../../../apps/cli/test/execution-report.test.ts) cover failure, overwrite refusal and output consistency. The report is informational and does not replace the evidence store.
