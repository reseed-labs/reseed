# @reseed-labs/core

Typed manifest validation, planning and ledger reconciliation for Reseed.

```ts
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";

const plan = validateAndBuildExecutionPlan({
  version: 1, network: "quickstart",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "alice", source: "derived" }],
});
```

The planner is offline. Reconciliation accepts a read-only ledger reader. See the Reseed repository for manifest and recovery guidance.
