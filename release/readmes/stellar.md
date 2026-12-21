# @reseed-labs/stellar

Stellar RPC, deterministic test identities and transaction tooling for Quickstart, Testnet and Futurenet. Mainnet is refused.

```ts
import { deriveAccountPublicKey } from "@reseed-labs/stellar";

// Supply test-only entropy from your own secure environment.
const account = deriveAccountPublicKey({ rootSeed: process.env.RESEED_TEST_SEED!, network: "quickstart", alias: "alice" });
```

Keep seeds out of source control and logs. See the Reseed repository for the security model and full API guidance.
