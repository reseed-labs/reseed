# Phase 13 audit — Project tooling

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Verdict** — Implemented on the feature branch, pending merge and CI.

| Command | Implementation |
|---|---|
| init | Creates a new project directory and valid default profile without overwriting existing files |
| validate, plan, apply | Existing validated execution pipeline |
| inspect, recover | Existing Phase 12 evidence inspection and explicit recovery |
| diff | Compares a standalone manifest or two profiles on the same network |
| status | Read-only ledger reconciliation through the verify pipeline |
| export | Emits a validated resolved manifest and refuses inline test seeds |
| doctor | Checks the Node version and optionally verifies an explicitly selected RPC network |

[CLI documentation](../../cli-usage.md) describes input, output and exit behavior. [Tooling tests](../../../apps/cli/test/project-tooling.test.ts) cover initialization, overwrite refusal, profile comparison, export, read-only status and network checks. RPC checks never submit transactions.
