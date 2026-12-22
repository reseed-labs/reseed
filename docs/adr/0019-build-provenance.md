# ADR 0019 · Bind release provenance to the reviewed main commit

Phase 16 proposal tracked in [#252](https://github.com/reseed-labs/reseed/issues/252). Merging the [manual workflow](../../.github/workflows/attest-candidate.yml) requires independent review of the attestation permissions. Each dispatch needs separate owner authorization and each deployment needs an independent reviewer.

## Decision

Allow a new manual run of the first-party workflow only for the reviewed protected main revision. Check the source and workflow revisions before checkout. Read the environment and its branch rules separately. Require exactly one JSON response object from each endpoint. A custom policy flag alone cannot prove that only the main branch can deploy. Require disabled administrator bypass, a required reviewer other than the initiating account or a reviewer team, and prevention of self-review.

Only the read-only build job checks out code and runs package tools. Pass the uploaded artifact ID to the isolated signing job. Refuse signing on a rerun, including a retry of the signing job alone. Verify the source commit and the signer workflow commit separately for every subject. Require every signed result to bind the complete six-file set to the independently approved run ID and first attempt through GitHub’s verified certificate. A reproducible tarball can have valid signatures from multiple runs at the same commit. The commit alone cannot identify the approved run. This workflow lives in the same repository and revision as the build. A reusable signer would require a new trust decision.

## Limitations

GitHub settings can change after preflight. A reviewer must confirm the controls and the exact build before approving the deployment. API metadata cannot establish a person's independence or a team's membership. Missing evidence stops the release. The [verification procedure](../supply-chain.md#signed-build-provenance) requires a fresh independent rebuild and valid GitHub attestations. No npm permission, release tag or signing operation is part of this decision.
