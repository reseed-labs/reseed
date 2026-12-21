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
  rootSeed: "reseed-manifest-bump-trustline-test-seed",
  network: "testnet",
  alias: "bump-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-manifest-bump-trustline-test-seed",
  network: "testnet",
  alias: "bump-holder",
}).publicKey;

type Obj = Record<string, unknown>;

function ext(alias = "admin", publicKey: string = PK_A): Obj {
  return { alias, source: "external", publicKey };
}

function base(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [ext(), ext("holder", PK_B)],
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

describe("bumpSequences schema contract (ADR-0011 T1)", () => {
  it("defaults to an empty array when absent", () => {
    const result = validateManifestSchema(base());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.bumpSequences).toEqual([]);
      expect(result.manifest.trustlineFlags).toEqual([]);
    }
  });

  it("accepts bumps and preserves them (including int64 max)", () => {
    const result = validateManifestSchema(
      base({
        bumpSequences: [
          { account: "admin", bumpTo: "9007199254740993" },
          { alias: "holder-bump", account: "holder", bumpTo: "9223372036854775807" },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.bumpSequences).toEqual([
        { account: "admin", bumpTo: "9007199254740993" },
        { alias: "holder-bump", account: "holder", bumpTo: "9223372036854775807" },
      ]);
    }
  });

  it("rejects malformed and out-of-range bumpTo values", () => {
    for (const bumpTo of ["9223372036854775808", "-1", "1.5", "abc", ""]) {
      const diagnostic = schemaDiag(
        base({ bumpSequences: [{ account: "admin", bumpTo }] }),
        "bumpSequences[0].bumpTo",
      );
      expect(diagnostic.code).toBe("INVALID_BUMP_SEQUENCE");
      expect(diagnostic.message).toBe(
        "Bump sequence bumpTo must be an unsigned integer decimal string between 0 and 9223372036854775807.",
      );
    }
    const wrongType = schemaDiag(
      base({ bumpSequences: [{ account: "admin", bumpTo: 42 }] }),
      "bumpSequences[0].bumpTo",
    );
    expect(wrongType.code).toBe("INVALID_TYPE");
    expect(wrongType.message).toBe("Bump sequence bumpTo must be a decimal string.");
  });

  it("requires account and bumpTo and rejects unknown keys", () => {
    const missingAccount = schemaDiag(
      base({ bumpSequences: [{ bumpTo: "5" }] }),
      "bumpSequences[0].account",
    );
    expect(missingAccount.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingAccount.message).toBe("Missing bump sequence account.");

    const missingBumpTo = schemaDiag(
      base({ bumpSequences: [{ account: "admin" }] }),
      "bumpSequences[0].bumpTo",
    );
    expect(missingBumpTo.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingBumpTo.message).toBe("Missing bump sequence bumpTo.");

    const unknownKey = schemaDiag(
      base({ bumpSequences: [{ account: "admin", bumpTo: "5", extraProp: true }] }),
      "bumpSequences[0].extraProp",
    );
    expect(unknownKey.code).toBe("UNKNOWN_FIELD");
  });
});

describe("trustlineFlags schema contract (ADR-0011 T1)", () => {
  it("accepts flag changes and preserves them", () => {
    const result = validateManifestSchema(
      base({
        trustlineFlags: [
          {
            alias: "auth-holder",
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true, clawbackEnabled: false },
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.trustlineFlags).toEqual([
        {
          alias: "auth-holder",
          issuer: "admin",
          trustor: "holder",
          asset: "usdc",
          flags: { authorized: true, clawbackEnabled: false },
        },
      ]);
    }
  });

  it("rejects empty flags, unknown flags, and non-boolean values", () => {
    const change = (flags: unknown): Obj =>
      base({
        trustlineFlags: [{ issuer: "admin", trustor: "holder", asset: "usdc", flags }],
      });

    const empty = schemaDiag(change({}), "trustlineFlags[0].flags");
    expect(empty.code).toBe("INVALID_TRUSTLINE_FLAGS");
    expect(empty.message).toBe(
      "Trustline flags must specify at least one flag to set or clear.",
    );

    const unknown = schemaDiag(
      change({ authorized: true, bogusFlag: true }),
      "trustlineFlags[0].flags.bogusFlag",
    );
    expect(unknown.code).toBe("UNKNOWN_FIELD");

    const nonBoolean = schemaDiag(
      change({ authorized: "yes" }),
      "trustlineFlags[0].flags.authorized",
    );
    expect(nonBoolean.code).toBe("INVALID_TYPE");
    expect(nonBoolean.message).toBe("Trustline flag values must be booleans.");
  });

  it("rejects the authorized + authorizedToMaintainLiabilities conflict", () => {
    const diagnostic = schemaDiag(
      base({
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true, authorizedToMaintainLiabilities: true },
          },
        ],
      }),
      "trustlineFlags[0].flags",
    );
    expect(diagnostic.code).toBe("INVALID_TRUSTLINE_FLAGS");
    expect(diagnostic.message).toBe(
      "Trustline flags authorized and authorizedToMaintainLiabilities are mutually exclusive.",
    );
  });

  it("rejects native assets and requires issuer/trustor/asset/flags", () => {
    const native = schemaDiag(
      base({
        trustlineFlags: [
          { issuer: "admin", trustor: "holder", asset: "native", flags: { authorized: true } },
        ],
      }),
      "trustlineFlags[0].asset",
    );
    expect(native.code).toBe("INVALID_ENUM");

    const missingIssuer = schemaDiag(
      base({
        trustlineFlags: [{ trustor: "holder", asset: "usdc", flags: { authorized: true } }],
      }),
      "trustlineFlags[0].issuer",
    );
    expect(missingIssuer.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingIssuer.message).toBe("Missing trustline flag change issuer.");

    const missingFlags = schemaDiag(
      base({ trustlineFlags: [{ issuer: "admin", trustor: "holder", asset: "usdc" }] }),
      "trustlineFlags[0].flags",
    );
    expect(missingFlags.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingFlags.message).toBe("Missing trustline flags.");
  });
});

describe("bumpSequences/trustlineFlags resolver contract (ADR-0011 T1)", () => {
  it("resolves bumps and flag changes with declaration indexes", () => {
    const parsed = validateManifestSchema(
      base({
        bumpSequences: [{ alias: "admin-bump", account: "admin", bumpTo: "42" }],
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true, clawbackEnabled: false },
          },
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
      expect(resolved.resolved.bumpSequences).toEqual([
        { alias: "admin-bump", account: "admin", bumpTo: "42", index: 0 },
      ]);
      expect(resolved.resolved.trustlineFlags).toHaveLength(1);
      expect(resolved.resolved.trustlineFlags[0]?.index).toBe(0);
      expect(resolved.resolved.trustlineFlags[0]?.resolvedAsset.code).toBe("USDC");
      expect(resolved.resolved.trustlineFlags[0]?.flags).toEqual({
        authorized: true,
        clawbackEnabled: false,
      });
    }
  });

  it("reports missing and wrong-kind bump accounts", () => {
    const missing = resolutionDiagnostics(
      base({ bumpSequences: [{ account: "ghost", bumpTo: "5" }] }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "bumpSequences[0].account");
    expect(missing?.message).toBe('Referenced account "ghost" does not exist in manifest.');

    const wrongKind = resolutionDiagnostics(
      base({ bumpSequences: [{ account: "usdc", bumpTo: "5" }] }),
    ).find((d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "bumpSequences[0].account");
    expect(wrongKind?.message).toBe(
      'Reference "usdc" resolves to declared kind "asset", but this field expects kind "account".',
    );
  });

  it("reports missing issuer/trustor/asset references on flag changes", () => {
    const change = (overrides: Obj): Obj =>
      base({
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true },
            ...overrides,
          },
        ],
      });

    const missingIssuer = resolutionDiagnostics(change({ issuer: "ghost" })).find(
      (d) => d.code === "MISSING_REFERENCE" && d.path === "trustlineFlags[0].issuer",
    );
    expect(missingIssuer).toBeDefined();

    const wrongKindTrustor = resolutionDiagnostics(change({ trustor: "usdc" })).find(
      (d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "trustlineFlags[0].trustor",
    );
    expect(wrongKindTrustor).toBeDefined();

    const missingAsset = resolutionDiagnostics(change({ asset: "ghost-asset" })).find(
      (d) => d.code === "MISSING_REFERENCE" && d.path === "trustlineFlags[0].asset",
    );
    expect(missingAsset?.message).toBe(
      'Referenced asset "ghost-asset" does not exist in manifest.',
    );
  });

  it("rejects issuer == trustor self-references (alias and canonical)", () => {
    const aliasSelf = resolutionDiagnostics(
      base({
        trustlineFlags: [
          { issuer: "admin", trustor: "admin", asset: "usdc", flags: { authorized: true } },
        ],
      }),
    ).find((d) => d.code === "SELF_REFERENCE" && d.path === "trustlineFlags[0].trustor");
    expect(aliasSelf?.message).toContain("both reference account alias");

    const canonicalSelf = resolutionDiagnostics(
      base({
        accounts: [ext("primary", PK_A), ext("shadow", PK_A), ext("holder", PK_B)],
        assets: [{ alias: "usdc", code: "USDC", issuer: "primary" }],
        trustlineFlags: [
          { issuer: "primary", trustor: "shadow", asset: "usdc", flags: { authorized: true } },
        ],
      }),
    ).find((d) => d.code === "SELF_REFERENCE" && d.path === "trustlineFlags[0].trustor");
    expect(canonicalSelf?.message).toContain("same canonical account identity");
  });

  it("rejects duplicate (issuer, trustor, asset) flag changes", () => {
    const change = {
      issuer: "admin",
      trustor: "holder",
      asset: "usdc",
      flags: { authorized: true },
    };
    const diagnostic = resolutionDiagnostics(
      base({ trustlineFlags: [change, { ...change, flags: { authorized: false } }] }),
    ).find((d) => d.code === "DUPLICATE_TRUSTLINE_FLAGS" && d.path === "trustlineFlags[1].asset");
    expect(diagnostic?.message).toBe(
      'Duplicate trustline flag change for issuer "admin", trustor "holder", and asset "usdc" (previously declared at trustlineFlags[0].asset).',
    );
  });

  it("plans index-based bump and trustline-flags steps (planner child)", () => {
    const withNew = validateAndBuildExecutionPlan(
      base({
        bumpSequences: [{ account: "admin", bumpTo: "42" }],
        trustlineFlags: [
          { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
        ],
      }),
    );
    const withoutNew = validateAndBuildExecutionPlan(base());
    const newSteps = withNew.steps.filter(
      (step) => step.kind === "bumpSequence" || step.kind === "trustlineFlags",
    );
    expect(newSteps.map((step) => step.id)).toEqual(["bump:0", "trustline-flags:0"]);
    expect(
      withNew.steps
        .filter((step) => step.kind !== "bumpSequence" && step.kind !== "trustlineFlags")
        .map((step) => step.id),
    ).toEqual(withoutNew.steps.map((step) => step.id));
    expect(withNew.manifest.bumpSequences).toEqual([{ account: "admin", bumpTo: "42" }]);
    expect(withNew.manifest.trustlineFlags).toHaveLength(1);
  });
});
