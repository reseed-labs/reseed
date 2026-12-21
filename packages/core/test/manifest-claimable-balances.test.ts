import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import type { ManifestDiagnostic } from "../src/errors.js";
import {
  resolveManifestReferences,
  validateAndBuildExecutionPlan,
  validateManifestSchema,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const PK_A = deriveAccountPublicKey({
  rootSeed: "reseed-manifest-claimable-test-seed",
  network: "testnet",
  alias: "claim-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-manifest-claimable-test-seed",
  network: "testnet",
  alias: "claim-holder",
}).publicKey;

const BALANCE_ID_HEX = `00000000${"ab".repeat(32)}`;

type Obj = Record<string, unknown>;

function ext(alias = "admin", publicKey: string = PK_A): Obj {
  return { alias, source: "external", publicKey };
}

function createWith(overrides: Obj = {}): Obj {
  return {
    asset: "native",
    amount: "10",
    claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
    ...overrides,
  };
}

function base(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [ext()],
    assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
    ...overrides,
  };
}

function schemaDiag(manifest: unknown, path: string): ManifestDiagnostic {
  const result = validateManifestSchema(manifest);
  expect(result.ok).toBe(false);
  const diagnostic = result.ok
    ? undefined
    : result.diagnostics.find((d) => d.path === path);
  expect(diagnostic, `expected a diagnostic at ${path}`).toBeDefined();
  return diagnostic as ManifestDiagnostic;
}

function resolutionDiagnostics(manifest: unknown): readonly ManifestDiagnostic[] {
  const result = resolveManifestReferences(
    manifest as Parameters<typeof resolveManifestReferences>[0],
  );
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.diagnostics;
}

function nestedNot(wraps: number): Obj {
  let predicate: Obj = { type: "unconditional" };
  for (let i = 0; i < wraps; i++) {
    predicate = { type: "not", predicate };
  }
  return predicate;
}

describe("claimableBalances schema contract (ADR-0009 D4)", () => {
  it("defaults both arrays to empty when absent", () => {
    const result = validateManifestSchema(base());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.claimableBalances).toEqual([]);
      expect(result.manifest.claimableClaims).toEqual([]);
    }
  });

  it("accepts creates and claims and preserves them, normalizing explicit BalanceIDs", () => {
    const result = validateManifestSchema(
      base({
        claimableBalances: [
          {
            alias: "escrow",
            asset: "usdc",
            amount: "10.5",
            claimants: [
              { destination: "admin", predicate: { type: "unconditional" } },
              {
                destination: "holder",
                predicate: {
                  type: "and",
                  predicates: [
                    { type: "beforeRelativeTime", seconds: "60" },
                    {
                      type: "not",
                      predicate: { type: "beforeAbsoluteTime", timeSeconds: "1893456000" },
                    },
                  ],
                },
              },
            ],
          },
          createWith({ asset: "native", amount: "1" }),
        ],
        accounts: [ext(), ext("holder", PK_B)],
        claimableClaims: [
          { claimant: "holder", balance: "escrow" },
          { claimant: "admin", balance: BALANCE_ID_HEX.toUpperCase() },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.claimableBalances[0]).toEqual({
        alias: "escrow",
        asset: "usdc",
        amount: "10.5",
        claimants: [
          { destination: "admin", predicate: { type: "unconditional" } },
          {
            destination: "holder",
            predicate: {
              type: "and",
              predicates: [
                { type: "beforeRelativeTime", seconds: "60" },
                {
                  type: "not",
                  predicate: { type: "beforeAbsoluteTime", timeSeconds: "1893456000" },
                },
              ],
            },
          },
        ],
      });
      expect(result.manifest.claimableClaims).toEqual([
        { claimant: "holder", balance: "escrow" },
        { claimant: "admin", balance: BALANCE_ID_HEX },
      ]);
    }
  });

  it("enforces the 1-10 claimant bound", () => {
    for (const claimants of [[], Array.from({ length: 11 }, () => ({
      destination: "admin",
      predicate: { type: "unconditional" },
    }))]) {
      const diagnostic = schemaDiag(
        base({ claimableBalances: [createWith({ claimants })] }),
        "claimableBalances[0].claimants",
      );
      expect(diagnostic.code).toBe("INVALID_CLAIMABLE_BALANCE");
      expect(diagnostic.message).toBe(
        "Claimable balance claimants must contain between 1 and 10 entries.",
      );
    }
  });

  it("requires asset, amount, and claimants, and rejects a zero amount", () => {
    const missingAsset = schemaDiag(
      base({
        claimableBalances: [
          {
            amount: "1",
            claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
          },
        ],
      }),
      "claimableBalances[0].asset",
    );
    expect(missingAsset.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingAsset.message).toBe("Missing claimable balance asset.");

    const missingClaimants = schemaDiag(
      base({ claimableBalances: [{ asset: "native", amount: "1" }] }),
      "claimableBalances[0].claimants",
    );
    expect(missingClaimants.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingClaimants.message).toBe("Missing claimable balance claimants.");

    const zeroAmount = schemaDiag(
      base({ claimableBalances: [createWith({ amount: "0" })] }),
      "claimableBalances[0].amount",
    );
    expect(zeroAmount.code).toBe("INVALID_AMOUNT");
  });

  it("rejects unknown keys at balance, claimant, and predicate levels", () => {
    const balanceKey = schemaDiag(
      base({ claimableBalances: [createWith({ extraProp: true })] }),
      "claimableBalances[0].extraProp",
    );
    expect(balanceKey.code).toBe("UNKNOWN_FIELD");
    expect(balanceKey.message).toBe('Unknown property "extraProp" is not allowed.');

    const claimantKey = schemaDiag(
      base({
        claimableBalances: [
          createWith({
            claimants: [
              { destination: "admin", predicate: { type: "unconditional" }, extraProp: true },
            ],
          }),
        ],
      }),
      "claimableBalances[0].claimants[0].extraProp",
    );
    expect(claimantKey.code).toBe("UNKNOWN_FIELD");

    const predicateKey = schemaDiag(
      base({
        claimableBalances: [
          createWith({
            claimants: [
              { destination: "admin", predicate: { type: "unconditional", seconds: "1" } },
            ],
          }),
        ],
      }),
      "claimableBalances[0].claimants[0].predicate.seconds",
    );
    expect(predicateKey.code).toBe("UNKNOWN_FIELD");
  });

  it("validates every predicate form and rejects malformed shapes", () => {
    const withPredicate = (predicate: unknown): Obj =>
      base({
        claimableBalances: [
          createWith({ claimants: [{ destination: "admin", predicate }] }),
        ],
      });
    const predicatePath = "claimableBalances[0].claimants[0].predicate";

    const unknownType = schemaDiag(withPredicate({ type: "whenever" }), `${predicatePath}.type`);
    expect(unknownType.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(unknownType.message).toBe(
      'Claim predicate type must be one of "unconditional", "beforeAbsoluteTime", "beforeRelativeTime", "and", "or", or "not".',
    );

    const missingType = schemaDiag(withPredicate({}), `${predicatePath}.type`);
    expect(missingType.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingType.message).toBe("Missing claim predicate type.");

    const missingTime = schemaDiag(
      withPredicate({ type: "beforeAbsoluteTime" }),
      `${predicatePath}.timeSeconds`,
    );
    expect(missingTime.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingTime.message).toBe("Missing claim predicate timeSeconds.");

    const malformedTime = schemaDiag(
      withPredicate({ type: "beforeRelativeTime", seconds: "12x" }),
      `${predicatePath}.seconds`,
    );
    expect(malformedTime.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(malformedTime.message).toBe(
      "Claim predicate time value must be a non-negative integer decimal string.",
    );

    const overflowTime = schemaDiag(
      withPredicate({ type: "beforeRelativeTime", seconds: "18446744073709551616" }),
      `${predicatePath}.seconds`,
    );
    expect(overflowTime.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(overflowTime.message).toBe("Claim predicate time value exceeds the uint64 maximum.");
    // The uint64 maximum itself is accepted.
    expect(
      validateManifestSchema(
        withPredicate({ type: "beforeRelativeTime", seconds: "18446744073709551615" }),
      ).ok,
    ).toBe(true);

    const emptyAnd = schemaDiag(
      withPredicate({ type: "and", predicates: [] }),
      `${predicatePath}.predicates`,
    );
    expect(emptyAnd.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(emptyAnd.message).toBe('Claim predicate "and" must contain at least one predicate.');

    const missingNotInner = schemaDiag(
      withPredicate({ type: "not" }),
      `${predicatePath}.predicate`,
    );
    expect(missingNotInner.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingNotInner.message).toBe("Missing claim predicate predicate.");
  });

  it("caps predicate nesting at 10 levels", () => {
    const withPredicate = (predicate: unknown): Obj =>
      base({
        claimableBalances: [
          createWith({ claimants: [{ destination: "admin", predicate }] }),
        ],
      });
    // 9 "not" wrappers around the leaf = 10 predicate levels: accepted.
    expect(validateManifestSchema(withPredicate(nestedNot(9))).ok).toBe(true);

    const result = validateManifestSchema(withPredicate(nestedNot(10)));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const diagnostic = result.diagnostics.find(
        (d) => d.code === "INVALID_CLAIMABLE_BALANCE" && d.message.includes("must not exceed 10"),
      );
      expect(diagnostic).toBeDefined();
    }
  });
});

describe("claimableClaims schema contract (ADR-0009 D4)", () => {
  it("requires both claimant and balance explicitly", () => {
    const missingClaimant = schemaDiag(
      base({ claimableClaims: [{ balance: "escrow" }] }),
      "claimableClaims[0].claimant",
    );
    expect(missingClaimant.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingClaimant.message).toBe("Missing claimable claim claimant.");

    const missingBalance = schemaDiag(
      base({ claimableClaims: [{ claimant: "admin" }] }),
      "claimableClaims[0].balance",
    );
    expect(missingBalance.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingBalance.message).toBe("Missing claimable claim balance.");
  });

  it("rejects malformed and non-v0 balance references", () => {
    const malformed = schemaDiag(
      base({ claimableClaims: [{ claimant: "admin", balance: "not a balance!" }] }),
      "claimableClaims[0].balance",
    );
    expect(malformed.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(malformed.message).toBe(
      "Claim balance must be a declared claimable balance alias or a 72-hex v0 BalanceID.",
    );

    const nonV0 = schemaDiag(
      base({
        claimableClaims: [
          { claimant: "admin", balance: `00000001${"ab".repeat(32)}` },
        ],
      }),
      "claimableClaims[0].balance",
    );
    expect(nonV0.code).toBe("INVALID_CLAIMABLE_BALANCE");
    expect(nonV0.message).toBe(
      "Claim balanceID must use the v0 type discriminator (00000000).",
    );

    const unknownKey = schemaDiag(
      base({
        claimableClaims: [{ claimant: "admin", balance: "escrow", extraProp: true }],
      }),
      "claimableClaims[0].extraProp",
    );
    expect(unknownKey.code).toBe("UNKNOWN_FIELD");
  });
});

describe("claimable balances/claims resolver contract (ADR-0009 D4)", () => {
  it("resolves creates and claims with declaration indexes and typed balance refs", () => {
    const parsed = validateManifestSchema(
      base({
        accounts: [ext(), ext("holder", PK_B)],
        claimableBalances: [
          createWith({
            alias: "escrow",
            asset: "usdc",
            claimants: [
              { destination: "admin", predicate: { type: "unconditional" } },
              {
                destination: "holder",
                predicate: { type: "beforeRelativeTime", seconds: "60" },
              },
            ],
          }),
          createWith({ asset: "native" }),
        ],
        claimableClaims: [
          { claimant: "holder", balance: "escrow" },
          { claimant: "admin", balance: BALANCE_ID_HEX },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const resolved = resolveManifestReferences(parsed.manifest);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.resolved.claimableBalances).toHaveLength(2);
      expect(resolved.resolved.claimableBalances[0]?.index).toBe(0);
      expect(resolved.resolved.claimableBalances[0]?.resolvedAsset.kind).toBe("issued");
      expect(resolved.resolved.claimableBalances[1]?.index).toBe(1);
      expect(resolved.resolved.claimableBalances[1]?.resolvedAsset).toEqual({ kind: "native" });
      expect(resolved.resolved.claimableClaims).toEqual([
        {
          claimant: "holder",
          balance: "escrow",
          index: 0,
          resolvedBalance: { kind: "claimableBalance", alias: "escrow", index: 0 },
        },
        {
          claimant: "admin",
          balance: BALANCE_ID_HEX,
          index: 1,
          resolvedBalance: { kind: "balanceId", balanceIdHex: BALANCE_ID_HEX },
        },
      ]);
    }
  });

  it("reports missing and wrong-kind claimant destinations on creates", () => {
    const missing = resolutionDiagnostics(
      base({
        claimableBalances: [
          createWith({
            claimants: [{ destination: "ghost", predicate: { type: "unconditional" } }],
          }),
        ],
      }),
    ).find(
      (d) =>
        d.code === "MISSING_REFERENCE" &&
        d.path === "claimableBalances[0].claimants[0].destination",
    );
    expect(missing?.message).toBe('Referenced account "ghost" does not exist in manifest.');

    const wrongKind = resolutionDiagnostics(
      base({
        claimableBalances: [
          createWith({
            claimants: [{ destination: "usdc", predicate: { type: "unconditional" } }],
          }),
        ],
      }),
    ).find(
      (d) =>
        d.code === "WRONG_RESOURCE_TYPE" &&
        d.path === "claimableBalances[0].claimants[0].destination",
    );
    expect(wrongKind?.message).toBe(
      'Reference "usdc" resolves to declared kind "asset", but this field expects kind "account".',
    );
  });

  it("reports missing asset references on creates", () => {
    const diagnostic = resolutionDiagnostics(
      base({ claimableBalances: [createWith({ asset: "ghost-asset" })] }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "claimableBalances[0].asset");
    expect(diagnostic?.message).toBe('Referenced asset "ghost-asset" does not exist in manifest.');
  });

  it("reports missing and wrong-kind claim claimant and balance references", () => {
    const missingClaimant = resolutionDiagnostics(
      base({
        claimableBalances: [createWith({ alias: "escrow" })],
        claimableClaims: [{ claimant: "ghost", balance: "escrow" }],
      }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "claimableClaims[0].claimant");
    expect(missingClaimant?.message).toBe('Referenced account "ghost" does not exist in manifest.');

    const missingBalance = resolutionDiagnostics(
      base({ claimableClaims: [{ claimant: "admin", balance: "ghost-balance" }] }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "claimableClaims[0].balance");
    expect(missingBalance?.message).toBe(
      'Referenced claimableBalance "ghost-balance" does not exist in manifest.',
    );

    const wrongKindBalance = resolutionDiagnostics(
      base({ claimableClaims: [{ claimant: "admin", balance: "admin" }] }),
    ).find(
      (d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "claimableClaims[0].balance",
    );
    expect(wrongKindBalance?.message).toBe(
      'Reference "admin" resolves to declared kind "account", but this field expects kind "claimableBalance".',
    );
  });

  it("registers create aliases in the global symbol table", () => {
    const diagnostic = resolutionDiagnostics(
      base({ claimableBalances: [createWith({ alias: "admin" })] }),
    ).find((d) => d.code === "DUPLICATE_ALIAS" && d.path === "claimableBalances[0].alias");
    expect(diagnostic).toBeDefined();
  });

  it("rejects duplicate (balance, claimant) claims in alias and hex forms", () => {
    const aliasDuplicate = resolutionDiagnostics(
      base({
        claimableBalances: [createWith({ alias: "escrow" })],
        claimableClaims: [
          { claimant: "admin", balance: "escrow" },
          { claimant: "admin", balance: "escrow" },
        ],
      }),
    ).find(
      (d) => d.code === "DUPLICATE_CLAIMABLE_CLAIM" && d.path === "claimableClaims[1].claimant",
    );
    expect(aliasDuplicate?.message).toBe(
      'Duplicate claimable balance claim for claimant "admin" and balance "escrow" (previously declared at claimableClaims[0].claimant).',
    );

    const hexDuplicate = resolutionDiagnostics(
      base({
        claimableClaims: [
          { claimant: "admin", balance: BALANCE_ID_HEX.toUpperCase() },
          { claimant: "admin", balance: BALANCE_ID_HEX },
        ],
      }),
    ).find(
      (d) => d.code === "DUPLICATE_CLAIMABLE_CLAIM" && d.path === "claimableClaims[1].claimant",
    );
    expect(hexDuplicate).toBeDefined();
  });

  it("rejects duplicate claims across distinct claimant aliases sharing a canonical identity", () => {
    const diagnostic = resolutionDiagnostics(
      base({
        accounts: [ext("primary", PK_A), ext("shadow", PK_A)],
        assets: [{ alias: "usdc", code: "USDC", issuer: "primary" }],
        claimableBalances: [createWith({ alias: "escrow" })],
        claimableClaims: [
          { claimant: "primary", balance: "escrow" },
          { claimant: "shadow", balance: "escrow" },
        ],
      }),
    ).find(
      (d) => d.code === "DUPLICATE_CLAIMABLE_CLAIM" && d.path === "claimableClaims[1].claimant",
    );
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.message).toContain('"shadow"');
    expect(diagnostic?.message).toContain("claimableClaims[0].claimant");
  });

  it("plans index-based claimable steps after their dependencies (P7-06)", () => {
    const accounts = [ext(), ext("issuer", PK_B)];
    const trustlineBase = {
      accounts,
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "admin", asset: "usdc", limit: "100" }],
    };
    const withClaimable = validateAndBuildExecutionPlan(
      base({
        ...trustlineBase,
        claimableBalances: [createWith({ alias: "escrow", asset: "usdc" })],
        claimableClaims: [{ claimant: "admin", balance: "escrow" }],
      }),
    );
    const withoutClaimable = validateAndBuildExecutionPlan(base(trustlineBase));
    const claimableSteps = withClaimable.steps.filter(
      (step) => step.kind === "claimableBalance" || step.kind === "claimableClaim",
    );
    expect(claimableSteps.map((step) => step.id)).toEqual(["claimable:0", "claim:0"]);
    expect(claimableSteps[0]?.dependsOn).toEqual(["account:admin", "asset:usdc"]);
    expect(claimableSteps[1]?.dependsOn).toEqual(["account:admin", "claimable:0"]);
    expect(
      withClaimable.steps
        .filter((step) => step.kind !== "claimableBalance" && step.kind !== "claimableClaim")
        .map((step) => step.id),
    ).toEqual(withoutClaimable.steps.map((step) => step.id));
    expect(withClaimable.manifest.claimableBalances).toEqual([
      {
        alias: "escrow",
        asset: "usdc",
        amount: "10",
        claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
      },
    ]);
    expect(withClaimable.manifest.claimableClaims).toEqual([
      { claimant: "admin", balance: "escrow" },
    ]);
  });
});
