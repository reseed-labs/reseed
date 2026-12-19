# Compatibility and supply-chain security

## Supported environments

| Surface | Version | Verification |
|---|---|---|
| Packaged runtime | Node 22.12 or newer | Package engine requirement and isolated consumer smoke test |
| Repository development | Node 22.13 or newer | ESLint 10 requires 22.13 on the Node 22 line |
| CI runtime matrix | Node 22.13 and Node 24 | Typecheck, lint, unit tests and archive consumer verification |
| Stellar JavaScript SDK | Exact pin in `packages/stellar/package.json` | Boundary tests and disposable Quickstart integration |
| Stellar protocol | Reported by the connected RPC ledger | Quickstart exercises the pinned image; live network versions can change |

The SDK pin is the tested version. Other SDK versions and every live protocol version have not been independently certified. Review [SDK release policy](https://github.com/stellar/js-stellar-sdk/blob/main/RELEASE_POLICY.md) and [RPC ledger metadata](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger) when updating the pin. Re-run Quickstart and review XDR behavior.

## Dependency verification

```bash
npm ci
npm audit --audit-level=high
npm run security:test
npm run security:verify
```

Verification checks registry origins, SHA-512 lockfile integrity metadata and production license identifiers against the reviewed allowlist. Review new licenses before updating the allowlist. npm verifies downloaded package integrity during installation. The generated CycloneDX SBOM covers the production lockfile graph. Output is written to `artifacts/security` and existing files are protected from overwrite.

For prepared archives, run `npm run security:verify -- --release artifacts/packages` in a clean output location. The build-input report records the Git revision, dirty-tree status, lockfile and SBOM hashes, and verified archive hashes. It is unsigned metadata. SBOM timestamps and identifiers can vary. Release verification compares independently packed archive hashes from the same build inputs.

## Publication integrity

The manual preparation workflow uploads review artifacts and build inputs. It does not publish or generate signed provenance. A future approved publication must establish registry ownership, use a supported trusted publishing or provenance flow, and verify attestations after publication. See [npm provenance guidance](https://docs.npmjs.com/generating-provenance-statements/). Review [SECURITY.md](../SECURITY.md) for private vulnerability reporting.
