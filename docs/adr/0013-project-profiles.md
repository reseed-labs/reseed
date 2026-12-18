# ADR-0013 — Project profiles and reusable manifests

**Status:** Implemented for Phase 10, pending merge

## Context

The roadmap calls for reusable manifests, explicit environment selection and inspectable resolution. Existing standalone manifests remain valid without a project file.

## Decision

A project is a JSON object with `kind: "reseed-project"`, `version: 1`, a relative `base` path and named `profiles`. Each profile selects one of `quickstart`, `testnet` or `futurenet` explicitly. A profile may select an overlay and public string variables. Select it with `--profile` on every command. The offline `resolve` command prints the validated manifest.

Documents may import relative JSON fragments through `imports`. Paths are resolved relative to the importing document and confined to the project directory, including symlinks. Cycles and excessive import depth or count are rejected.

Imports are merged in declaration order. Resource arrays concatenate, and conflicting scalar fields fail. Identical scalar fields may repeat. Normal manifest validation rejects duplicate resource identities and invalid references. The overlay replaces each root field it supplies, including complete resource arrays. It cannot change the manifest version or conflict with the selected network. Keep shared arrays in the base when an overlay should retain them.

Variables use `${NAME}` in string values. Profile values override project values. Names must be uppercase identifiers and values must be public literals. Undefined variables and substitutions in keys or seed configuration fail. Project documents reject inline seeds and secret-shaped Stellar keys. Resolution never reads environment variables. The existing seed configuration can name an environment variable for execution-time seed retrieval.

## Consequences

Resolution uses the existing strict manifest validator and reference resolver before planning or execution. A profile cannot select mainnet. Use a separate manifest version when introducing new manifest fields. Variable values are intended for public configuration and appear in resolved output. Never put credentials or other secrets in project files.

## Profile inheritance

A profile may extend one named parent with `extends`. Root profiles select a network. Descendants inherit it and may repeat the same network. Cross-network inheritance, missing parents and cycles are rejected, including in unselected profiles. Chains are limited to 32 profiles.

Overlays apply from root to child using the same root-field replacement rules. Variables apply in the same order after project variables. All paths remain relative to the project root. Seed restrictions and document validation apply after inheritance.
