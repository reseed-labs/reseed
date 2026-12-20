# Security assessment

The review covers test-network isolation, key handling, untrusted input, execution evidence and candidate production. Severity reflects potential impact within the permitted development networks. No funded production account or signing credential was used.

| Severity | Finding and evidence | Resolution |
|---|---|---|
| High | A direct SDK-wrapper caller could sign a claimable creation without the opt-in required at the CLI. The previously failing test reproduced this before any RPC send. | #246 applies the independent operation guard at batch construction, signing, executor handoff and both RPC send methods. A claim receipt is intentionally different. |
| Medium | Shared imports and memoized parent chains could exceed intended limits. | #247 counts expanded visits and full inherited depth. It bounds JSON nesting and cumulative variable replacement. The negative suite includes both declaration orders. |
| Medium | A plan could hide a changed reserve pair or understate the operations in a sponsored window. | #248 makes these visible. A preview remains an estimate. |

No Critical finding was identified in this review. This is not a guarantee that other defects are absent. The [full finding register](09-remediation-report.md) includes reliability and release issues. No medium-risk exception was accepted on behalf of a maintainer.

## Trust boundaries and residual risk

* **Keys and logs.** Test-only entropy enters via the CLI environment. Deterministic derivation and signing stay inside Stellar. Inline seeds are rejected for project resolution and export. Error and report tests cover redaction, secret-shaped keys and URL credentials. A JavaScript runtime cannot promise physical memory erasure. Avoid tracing and protect local workspaces.
* **Network.** Network-name, RPC URL, passphrase, signing and submission tests reject prohibited identities. Plain HTTP is confined to local Quickstart. A passphrase alone cannot make an arbitrary RPC provider trustworthy. Testnet and Futurenet use HTTPS. No prohibited network calls were made.
* **Files.** Import resolution uses canonical paths within the project root. Evidence locks and validation prevent concurrent or corrupt histories from authorizing sends. The checksum is unsigned. A writer who controls the directory can replace content. Protect the directory against concurrent untrusted writers and retain evidence after ambiguous outcomes. Large standalone inputs still consume parsing memory.
* **Execution.** Review covered integer stroop conversion, rational price bounds, source sequence exclusion, terminal evidence matching, pending observations, stale signer sets and lockout. A receipt, an asset balance or a successful RPC enqueue is insufficient proof of a specific transfer. Expired RPC history requires investigation. Durable checks cannot compensate for an operator discarding evidence.
* **Dependencies.** Lockfile, license allowlist, production CycloneDX SBOM, SHA-256 build inputs and registry advisory checks passed on the recorded candidate. No open code scanning alerts were returned at inspection time. The workflow uses pinned actions. Dependency checks are point-in-time observations.
* **Automation.** Pull requests have no reason to receive signing secrets. The reusable Testnet workflow needs explicit invocation, a reviewed commit, constrained fixtures, prior evidence or initialization and a protected environment. The repository returned no configured environments during inspection. Do not enable hosted signing until owners confirm protections and secret placement. Evidence exports contain public metadata and need appropriate retention.

See [reporting policy](../../../../SECURITY.md), [execution model](../../../security-model.md) and [supply chain](../../../supply-chain.md).
