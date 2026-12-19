import { describe, expect, it } from "vitest";
import { CLI_EXIT_CODES } from "../../../apps/cli/src/exit-codes.js";
import {
  createDiagnostic,
  createPlanDiagnostic,
  createReconciliationDiagnostic,
  createResetDiagnostic,
  type ManifestResolverDiagnosticCode,
  type ManifestSchemaDiagnosticCode,
  type PlanDiagnosticCode,
  type ReconcilerDiagnosticCode,
  type ResetDiagnosticCode,
} from "../src/errors.js";

// Test-only, protocol-shaped canaries; never funded, committed, or logged.
const TEST_ONLY_SECRET = `S${"G".repeat(55)}`;
const TEST_ONLY_BEARER = "Bearer diagnostic-bearer-canary";
const TEST_ONLY_CREDENTIALED_URL =
  "https://diagnostic-user:diagnostic-pass@rpc.example.org/rpc" +
  "?apiKey=diagnostic-query-canary#diagnostic-fragment-canary";
const TEST_ONLY_HOSTILE = `${TEST_ONLY_SECRET} ${TEST_ONLY_BEARER} ${TEST_ONLY_CREDENTIALED_URL}`;
const TEST_ONLY_CANARIES: readonly string[] = [
  TEST_ONLY_SECRET,
  "diagnostic-bearer-canary",
  "diagnostic-user",
  "diagnostic-pass",
  "diagnostic-query-canary",
  "diagnostic-fragment-canary",
];

// `Record<Code, true>` makes these tables exhaustive in both directions:
// every union member is required, and no unknown code can be added.
const MANIFEST_SCHEMA_CODES: Record<ManifestSchemaDiagnosticCode, true> = {
  INVALID_MANIFEST: true,
  MISSING_REQUIRED_FIELD: true,
  UNKNOWN_FIELD: true,
  INVALID_TYPE: true,
  INVALID_ENUM: true,
  UNSUPPORTED_VERSION: true,
  MAINNET_REFUSED: true,
  UNSUPPORTED_NETWORK: true,
  INVALID_ALIAS: true,
  INVALID_SEED_CONFIG: true,
  SECRET_NOT_ALLOWED: true,
  INVALID_PUBLIC_KEY: true,
  INVALID_SIGNED_PAYLOAD: true,
  INVALID_HASH_HEX: true,
  INVALID_ASSET_CODE: true,
  INVALID_AMOUNT: true,
  INVALID_LIMIT: true,
  INVALID_THRESHOLD: true,
  INVALID_WEIGHT: true,
  INVALID_SIGNER: true,
  INVALID_FLAGS: true,
  OVERLAPPING_FLAGS: true,
  INVALID_HOME_DOMAIN: true,
  INVALID_DATA_ENTRY: true,
  INVALID_CLAIMABLE_BALANCE: true,
  INVALID_BUMP_SEQUENCE: true,
  INVALID_TRUSTLINE_FLAGS: true,
  INVALID_PATH_PAYMENT: true,
  INVALID_OFFER: true,
};

const MANIFEST_RESOLVER_CODES: Record<ManifestResolverDiagnosticCode, true> = {
  UNSUPPORTED_RESOURCE: true,
  MISSING_SEED_CONFIG: true,
  DUPLICATE_ALIAS: true,
  DUPLICATE_PUBLIC_KEY: true,
  DUPLICATE_ASSET_IDENTITY: true,
  DUPLICATE_TRUSTLINE: true,
  DUPLICATE_SAC_ASSET: true,
  DUPLICATE_DATA_ENTRY: true,
  DUPLICATE_CLAIMABLE_CLAIM: true,
  DUPLICATE_TRUSTLINE_FLAGS: true,
  DUPLICATE_OFFER_TARGET: true,
  DUPLICATE_SIGNER: true,
  MISSING_REFERENCE: true,
  WRONG_RESOURCE_TYPE: true,
  AMBIGUOUS_REFERENCE: true,
  INVALID_CLAWBACK_ISSUER: true,
  SELF_REFERENCE: true,
};

const PLAN_CODES: Record<PlanDiagnosticCode, true> = {
  PLAN_DEPENDENCY_CYCLE: true,
  PLAN_MISSING_DEPENDENCY: true,
  PLAN_INVALID_INPUT: true,
  PLAN_UNSUPPORTED_RESOURCE: true,
};

const RECONCILER_CODES: Record<ReconcilerDiagnosticCode, true> = {
  MISSING_ROOT_SEED: true,
  INVALID_ROOT_SEED: true,
  NETWORK_MISMATCH: true,
  RPC_OBSERVATION_FAILED: true,
  MISSING_EXTERNAL_FUNDING: true,
  UNOBSERVABLE_INFLATION_DEST: true,
  PAYMENT_UNVERIFIABLE: true,
  SAC_TARGET_MISMATCH: true,
  UNLISTED_SIGNER_PRESENT: true,
  SIGNER_LOCKOUT_RISK: true,
  INVALID_RESULTING_ACCOUNT_FLAGS: true,
  NON_ED25519_AUTHORIZATION_REQUIRED: true,
};

const RESET_CODES: Record<ResetDiagnosticCode, true> = {
  NO_BASELINE: true,
  CHECKPOINT_NETWORK_MISMATCH: true,
  LEDGER_HASH_DIVERGENCE: true,
  IDENTICAL_LEDGER_CHECKPOINT: true,
  SEQUENCE_REGRESSION_FORWARD_TIME: true,
  SEQUENCE_REGRESSION_POSSIBLE_LAG: true,
  NON_MONOTONIC_CLOSE_TIME: true,
  LEDGER_ADVANCED: true,
  RPC_HEALTH_UNAVAILABLE: true,
  RPC_OBSERVATION_INCOMPLETE: true,
  MISSING_RESOURCES_NOT_PROOF: true,
};

const RECONCILER_SEVERITIES = ["info", "warning", "error"] as const;
const RESET_SEVERITIES = ["info", "warning", "error"] as const;

// `Record<keyof typeof CLI_EXIT_CODES, number>` forces the expected table to
// cover every exported constant and to reject unknown names at compile time.
const EXPECTED_CLI_EXIT_CODES: Record<keyof typeof CLI_EXIT_CODES, number> = {
  SUCCESS: 0,
  INTERNAL_ERROR: 1,
  USAGE_ERROR: 2,
  VALIDATION_ERROR: 3,
  RPC_OR_IO_ERROR: 4,
  RECONCILIATION_MISMATCH: 5,
  RESET_DETECTED: 6,
  UNSUPPORTED_EXECUTION: 7,
};

function codesOf<TCode extends string>(table: Record<TCode, true>): readonly TCode[] {
  return Object.keys(table) as TCode[];
}

function expectSanitizedMessage(message: string): void {
  expect(message).toContain("[REDACTED_SECRET]");
  expect(message).toContain("Bearer [REDACTED_TOKEN]");
  expect(message).toContain("https://[REDACTED_USER]@rpc.example.org/rpc");
  for (const canary of TEST_ONLY_CANARIES) {
    expect(message).not.toContain(canary);
  }
  expect(message).not.toContain("?apiKey=");
}

describe("packages/core diagnostic code tables", () => {
  it("enumerates every code in all five diagnostic unions", () => {
    expect(codesOf(MANIFEST_SCHEMA_CODES)).toHaveLength(29);
    expect(codesOf(MANIFEST_RESOLVER_CODES)).toHaveLength(17);
    expect(codesOf(PLAN_CODES)).toHaveLength(4);
    expect(codesOf(RECONCILER_CODES)).toHaveLength(12);
    expect(codesOf(RESET_CODES)).toHaveLength(11);
  });

  it("creates schema- and resolver-phase manifest diagnostics with sanitized messages", () => {
    for (const code of codesOf(MANIFEST_SCHEMA_CODES)) {
      const diagnostic = createDiagnostic(
        "schema",
        code,
        "accounts[0].funding",
        TEST_ONLY_HOSTILE,
      );
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.phase).toBe("schema");
      expect(diagnostic.code).toBe(code);
      expect(diagnostic.path).toBe("accounts[0].funding");
      expectSanitizedMessage(diagnostic.message);
    }

    for (const code of codesOf(MANIFEST_RESOLVER_CODES)) {
      const diagnostic = createDiagnostic(
        "resolver",
        code,
        "trustlines[0].asset",
        TEST_ONLY_HOSTILE,
      );
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.phase).toBe("resolver");
      expect(diagnostic.code).toBe(code);
      expect(diagnostic.path).toBe("trustlines[0].asset");
      expectSanitizedMessage(diagnostic.message);
    }
  });

  it("creates planner diagnostics, preserving an optional cycle path", () => {
    for (const code of codesOf(PLAN_CODES)) {
      const diagnostic = createPlanDiagnostic(code, "steps[0]", TEST_ONLY_HOSTILE);
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.phase).toBe("planner");
      expect(diagnostic.code).toBe(code);
      expect(diagnostic.path).toBe("steps[0]");
      expect(diagnostic.cyclePath).toBeUndefined();
      expectSanitizedMessage(diagnostic.message);
    }

    const cycleDiagnostic = createPlanDiagnostic(
      "PLAN_DEPENDENCY_CYCLE",
      "steps",
      TEST_ONLY_HOSTILE,
      ["account:issuer", "trustline:issuer:USD", "account:issuer"],
    );
    expect(cycleDiagnostic.cyclePath).toEqual([
      "account:issuer",
      "trustline:issuer:USD",
      "account:issuer",
    ]);
    expectSanitizedMessage(cycleDiagnostic.message);
  });

  it("creates reconciler diagnostics with echoed severity, resource, and sanitized message", () => {
    for (const code of codesOf(RECONCILER_CODES)) {
      for (const severity of RECONCILER_SEVERITIES) {
        const diagnostic = createReconciliationDiagnostic(
          severity,
          code,
          "resource-1",
          "accounts.alice",
          TEST_ONLY_HOSTILE,
        );
        expect(diagnostic.severity).toBe(severity);
        expect(diagnostic.phase).toBe("reconciler");
        expect(diagnostic.code).toBe(code);
        expect(diagnostic.resourceId).toBe("resource-1");
        expect(diagnostic.path).toBe("accounts.alice");
        expectSanitizedMessage(diagnostic.message);
      }
    }
  });

  it("creates reset diagnostics with echoed severity and sanitized message", () => {
    for (const code of codesOf(RESET_CODES)) {
      for (const severity of RESET_SEVERITIES) {
        const diagnostic = createResetDiagnostic(severity, code, TEST_ONLY_HOSTILE);
        expect(diagnostic.severity).toBe(severity);
        expect(diagnostic.phase).toBe("reset");
        expect(diagnostic.code).toBe(code);
        expectSanitizedMessage(diagnostic.message);
      }
    }
  });
});

describe("apps/cli exit-code parity", () => {
  it("exposes distinct sequential integers 0..7 matching the documented constant names", () => {
    expect(CLI_EXIT_CODES).toEqual(EXPECTED_CLI_EXIT_CODES);

    const values = Object.values(CLI_EXIT_CODES);
    for (const value of values) {
      expect(Number.isInteger(value)).toBe(true);
    }
    expect(new Set(values).size).toBe(values.length);
    expect([...values].sort((left, right) => left - right)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });
});
