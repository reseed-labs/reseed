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
  rootSeed: "reseed-manifest-data-entries-test-seed",
  network: "testnet",
  alias: "data-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-manifest-data-entries-test-seed",
  network: "testnet",
  alias: "data-holder",
}).publicKey;

type Obj = Record<string, unknown>;

function ext(alias = "admin", publicKey: string = PK_A): Obj {
  return { alias, source: "external", publicKey };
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

describe("dataEntries schema contract (ADR-0008 D4)", () => {
  it("defaults to an empty array when absent", () => {
    const result = validateManifestSchema(base());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.dataEntries).toEqual([]);
    }
  });

  it("accepts set and delete (null) entries and preserves them", () => {
    const result = validateManifestSchema(
      base({
        dataEntries: [
          { account: "admin", name: "config", value: "on" },
          { account: "admin", name: "legacy", value: null },
          { account: "admin", name: "empty", value: "" },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.dataEntries).toEqual([
        { account: "admin", name: "config", value: "on" },
        { account: "admin", name: "legacy", value: null },
        { account: "admin", name: "empty", value: "" },
      ]);
    }
  });

  it("requires the value key explicitly", () => {
    const diagnostic = schemaDiag(
      base({ dataEntries: [{ account: "admin", name: "config" }] }),
      "dataEntries[0].value",
    );
    expect(diagnostic.code).toBe("MISSING_REQUIRED_FIELD");
    expect(diagnostic.message).toBe("Missing data entry value; use null to delete the entry.");
  });

  it("rejects empty and overlong names by UTF-8 bytes", () => {
    const empty = schemaDiag(
      base({ dataEntries: [{ account: "admin", name: "", value: "x" }] }),
      "dataEntries[0].name",
    );
    expect(empty.code).toBe("INVALID_DATA_ENTRY");
    expect(empty.message).toBe("Data entry name must not be empty.");

    for (const name of ["a".repeat(65), "é".repeat(33)]) {
      const diagnostic = schemaDiag(
        base({ dataEntries: [{ account: "admin", name, value: "x" }] }),
        "dataEntries[0].name",
      );
      expect(diagnostic.code).toBe("INVALID_DATA_ENTRY");
      expect(diagnostic.message).toBe("Data entry name must be at most 64 UTF-8 bytes.");
    }
    // 32 × "é" is exactly 64 UTF-8 bytes and is accepted.
    expect(
      validateManifestSchema(
        base({ dataEntries: [{ account: "admin", name: "é".repeat(32), value: "x" }] }),
      ).ok,
    ).toBe(true);
  });

  it("enforces the 64-byte value bound and value typing", () => {
    const overlong = schemaDiag(
      base({ dataEntries: [{ account: "admin", name: "config", value: "v".repeat(65) }] }),
      "dataEntries[0].value",
    );
    expect(overlong.code).toBe("INVALID_DATA_ENTRY");
    expect(overlong.message).toBe("Data entry value must be at most 64 UTF-8 bytes.");

    const wrongType = schemaDiag(
      base({ dataEntries: [{ account: "admin", name: "config", value: 42 }] }),
      "dataEntries[0].value",
    );
    expect(wrongType.code).toBe("INVALID_TYPE");
    expect(wrongType.message).toBe("Data entry value must be a string or null.");
  });

  it("rejects unknown entry fields and missing accounts", () => {
    const unknown = schemaDiag(
      base({
        dataEntries: [{ account: "admin", name: "config", value: "x", extraProp: true }],
      }),
      "dataEntries[0].extraProp",
    );
    expect(unknown.code).toBe("UNKNOWN_FIELD");
    expect(unknown.message).toBe('Unknown property "extraProp" is not allowed.');

    const missingAccount = schemaDiag(
      base({ dataEntries: [{ name: "config", value: "x" }] }),
      "dataEntries[0].account",
    );
    expect(missingAccount.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingAccount.message).toBe("Missing data entry account.");
  });
});

describe("dataEntries resolver contract (ADR-0008 D4)", () => {
  it("resolves valid entries with declaration indexes", () => {
    const parsed = validateManifestSchema(
      base({
        dataEntries: [
          { account: "admin", name: "config", value: "on" },
          { account: "holder", name: "config", value: null },
        ],
        accounts: [ext(), ext("holder", PK_B)],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const resolved = resolveManifestReferences(parsed.manifest);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.resolved.dataEntries).toEqual([
        { account: "admin", name: "config", value: "on", index: 0 },
        { account: "holder", name: "config", value: null, index: 1 },
      ]);
    }
  });

  it("reports missing account references", () => {
    const diagnostics = resolutionDiagnostics(
      base({ dataEntries: [{ account: "ghost", name: "config", value: "x" }] }),
    );
    const diagnostic = diagnostics.find(
      (d) => d.code === "MISSING_REFERENCE" && d.path === "dataEntries[0].account",
    );
    expect(diagnostic?.message).toBe('Referenced account "ghost" does not exist in manifest.');
  });

  it("reports wrong-kind account references with declared/expected kinds", () => {
    const diagnostics = resolutionDiagnostics(
      base({ dataEntries: [{ account: "usdc", name: "config", value: "x" }] }),
    );
    const diagnostic = diagnostics.find(
      (d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "dataEntries[0].account",
    );
    expect(diagnostic?.message).toBe(
      'Reference "usdc" resolves to declared kind "asset", but this field expects kind "account".',
    );
  });

  it("rejects duplicate (account, name) declarations by alias", () => {
    const diagnostics = resolutionDiagnostics(
      base({
        dataEntries: [
          { account: "admin", name: "config", value: "on" },
          { account: "admin", name: "config", value: "off" },
        ],
      }),
    );
    const diagnostic = diagnostics.find(
      (d) => d.code === "DUPLICATE_DATA_ENTRY" && d.path === "dataEntries[1].name",
    );
    expect(diagnostic?.message).toBe(
      'Duplicate data entry for account "admin" and name "config" (previously declared at dataEntries[0].name).',
    );
  });

  it("rejects duplicates across distinct aliases sharing a canonical identity", () => {
    const diagnostics = resolutionDiagnostics(
      base({
        accounts: [ext("primary", PK_A), ext("shadow", PK_A)],
        assets: [{ alias: "usdc", code: "USDC", issuer: "primary" }],
        dataEntries: [
          { account: "primary", name: "config", value: "on" },
          { account: "shadow", name: "config", value: "off" },
        ],
      }),
    );
    const diagnostic = diagnostics.find(
      (d) => d.code === "DUPLICATE_DATA_ENTRY" && d.path === "dataEntries[1].name",
    );
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.message).toContain('"shadow"');
    expect(diagnostic?.message).toContain("dataEntries[0].name");
  });

  it("plans index-based data steps after their account (P6-06)", () => {
    const accounts = [ext(), ext("issuer", PK_B)];
    const trustlineBase = {
      accounts,
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "admin", asset: "usdc", limit: "100" }],
    };
    const withData = validateAndBuildExecutionPlan(
      base({
        ...trustlineBase,
        dataEntries: [{ account: "admin", name: "config", value: "on" }],
      }),
    );
    const withoutData = validateAndBuildExecutionPlan(base(trustlineBase));
    const dataSteps = withData.steps.filter((step) => step.kind === "dataEntry");
    expect(dataSteps.map((step) => step.id)).toEqual(["data:0"]);
    expect(dataSteps[0]?.dependsOn).toEqual(["account:admin"]);
    expect(
      withData.steps.filter((step) => step.kind !== "dataEntry").map((step) => step.id),
    ).toEqual(withoutData.steps.map((step) => step.id));
    expect(withData.manifest.dataEntries).toEqual([
      { account: "admin", name: "config", value: "on" },
    ]);
  });
});
