# Integrate Reseed

## Plan from TypeScript or JavaScript

The core package validates and plans without signing or reading environment variables. Build the workspace and run the [planning example](../examples/integrations/plan.mjs).

```bash
npm ci
npm run build
node examples/integrations/plan.mjs examples/tutorials/local-fixture.json
```

The example prints only network, step identifiers and waves. Consumers can import `validateAndBuildExecutionPlan` from `@reseed-labs/core` and handle validation errors at their application boundary. Package installation and compatibility are covered in the [distribution guide](package-distribution.md).

## Run in CI

Use the [GitHub Actions guide](github-actions-integration-design.md) for offline validation or the explicitly approved testnet fixture workflow. Pin reviewed revisions and protect test-only seeds using a restricted environment.

## Read execution results

Use `--json --report <new-file>` with `apply` to capture a [versioned report](../schemas/execution-report-v1.schema.json). Check the exit code and step status. Keep the evidence store for recovery. A report cannot authorize a retry.

## Compatibility

The [supply-chain guide](supply-chain.md) lists the tested runtime and SDK versions and the limits of protocol verification. The [manifest specification](manifest-specification.md) describes supported operations and constraints.
