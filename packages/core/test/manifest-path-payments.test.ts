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
  rootSeed: "reseed-manifest-path-payments-test-seed",
  network: "testnet",
  alias: "path-sender",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-manifest-path-payments-test-seed",
  network: "testnet",
  alias: "path-receiver",
}).publicKey;

type Obj = Record<string, unknown>;

function ext(alias = "sender", publicKey: string = PK_A): Obj {
  return { alias, source: "external", publicKey };
}

function base(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [ext(), ext("receiver", PK_B)],
    assets: [
      { alias: "usdc", code: "USDC", issuer: "sender" },
      { alias: "eur", code: "EUR", issuer: "sender" },
    ],
    ...overrides,
  };
}

function strictSend(overrides: Obj = {}): Obj {
  return {
    type: "strictSend",
    from: "sender",
    to: "receiver",
    sendAsset: "native",
    sendAmount: "10",
    destAsset: "usdc",
    destMin: "1",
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

describe("pathPayments schema contract (ADR-0011 T2)", () => {
  it("defaults to an empty array when absent", () => {
    const result = validateManifestSchema(base());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.pathPayments).toEqual([]);
    }
  });

  it("accepts and preserves both variants with paths", () => {
    const result = validateManifestSchema(
      base({
        pathPayments: [
          {
            alias: "send-via-eur",
            type: "strictSend",
            from: "sender",
            to: "receiver",
            sendAsset: "native",
            sendAmount: "10",
            destAsset: "usdc",
            destMin: "1",
            path: ["eur"],
          },
          {
            type: "strictReceive",
            from: "sender",
            to: "receiver",
            sendAsset: "usdc",
            sendMax: "20",
            destAsset: "native",
            destAmount: "5",
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.pathPayments).toEqual([
        {
          alias: "send-via-eur",
          type: "strictSend",
          from: "sender",
          to: "receiver",
          sendAsset: "native",
          sendAmount: "10",
          destAsset: "usdc",
          destMin: "1",
          path: ["eur"],
        },
        {
          type: "strictReceive",
          from: "sender",
          to: "receiver",
          sendAsset: "usdc",
          sendMax: "20",
          destAsset: "native",
          destAmount: "5",
        },
      ]);
    }
  });

  it("rejects cross-variant fields and missing per-type fields", () => {
    const crossVariant = schemaDiag(
      base({ pathPayments: [strictSend({ sendMax: "10" })] }),
      "pathPayments[0].sendMax",
    );
    expect(crossVariant.code).toBe("UNKNOWN_FIELD");

    const missingDestMin = schemaDiag(
      base({ pathPayments: [{ ...strictSend(), destMin: undefined }] }),
      "pathPayments[0].destMin",
    );
    expect(missingDestMin.code).toBe("MISSING_REQUIRED_FIELD");
    expect(missingDestMin.message).toBe("Missing path payment destination minimum.");

    const badType = schemaDiag(
      base({ pathPayments: [strictSend({ type: "strict" })] }),
      "pathPayments[0].type",
    );
    expect(badType.code).toBe("INVALID_ENUM");
  });

  it("rejects zero amounts and over-long paths", () => {
    const zero = schemaDiag(
      base({ pathPayments: [strictSend({ sendAmount: "0" })] }),
      "pathPayments[0].sendAmount",
    );
    expect(zero.code).toBe("INVALID_AMOUNT");

    const overlong = schemaDiag(
      base({
        pathPayments: [
          strictSend({ path: Array.from({ length: 6 }, () => "native") }),
        ],
      }),
      "pathPayments[0].path",
    );
    expect(overlong.code).toBe("INVALID_PATH_PAYMENT");
    expect(overlong.message).toBe("Path must contain at most 5 intermediate assets.");
  });
});

describe("pathPayments resolver contract (ADR-0011 T2)", () => {
  it("resolves accounts, assets, and path entries with declaration indexes", () => {
    const parsed = validateManifestSchema(
      base({
        pathPayments: [
          strictSend({ path: ["eur", "native"] }),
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
      const entry = resolved.resolved.pathPayments[0];
      expect(entry?.index).toBe(0);
      expect(entry?.resolvedSendAsset).toEqual({ kind: "native" });
      expect(entry?.resolvedDestAsset.kind).toBe("issued");
      if (entry?.resolvedDestAsset.kind === "issued") {
        expect(entry.resolvedDestAsset.asset.code).toBe("USDC");
      }
      expect(entry?.resolvedPath).toHaveLength(2);
      expect(entry?.resolvedPath[0]?.kind).toBe("issued");
      expect(entry?.resolvedPath[1]).toEqual({ kind: "native" });
    }
  });

  it("reports missing and wrong-kind account and asset references", () => {
    const missingFrom = resolutionDiagnostics(
      base({ pathPayments: [strictSend({ from: "ghost" })] }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "pathPayments[0].from");
    expect(missingFrom?.message).toBe('Referenced account "ghost" does not exist in manifest.');

    const wrongKindAsset = resolutionDiagnostics(
      base({ pathPayments: [strictSend({ destAsset: "receiver" })] }),
    ).find((d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "pathPayments[0].destAsset");
    expect(wrongKindAsset?.message).toBe(
      'Reference "receiver" resolves to declared kind "account", but this field expects kind "asset".',
    );

    const missingPathAsset = resolutionDiagnostics(
      base({ pathPayments: [strictSend({ path: ["ghost-asset"] })] }),
    ).find((d) => d.code === "MISSING_REFERENCE" && d.path === "pathPayments[0].path[0]");
    expect(missingPathAsset?.message).toBe(
      'Referenced asset "ghost-asset" does not exist in manifest.',
    );
  });

  it("rejects self-referencing from/to (alias and canonical)", () => {
    const aliasSelf = resolutionDiagnostics(
      base({ pathPayments: [strictSend({ to: "sender" })] }),
    ).find((d) => d.code === "SELF_REFERENCE" && d.path === "pathPayments[0].to");
    expect(aliasSelf?.message).toContain("both reference account alias");

    const canonicalSelf = resolutionDiagnostics(
      base({
        accounts: [ext("primary", PK_A), ext("shadow", PK_A), ext("receiver", PK_B)],
        pathPayments: [strictSend({ from: "primary", to: "shadow" })],
      }),
    ).find((d) => d.code === "SELF_REFERENCE" && d.path === "pathPayments[0].to");
    expect(canonicalSelf?.message).toContain("same canonical account identity");
  });

  it("registers pathPayment aliases in the global symbol table (collision with an account)", () => {
    // The symbol table itself is intentionally private; DUPLICATE_ALIAS at the
    // new declaration's path is the observable proof of registration.
    const diagnostic = resolutionDiagnostics(
      base({
        accounts: [ext("shared", PK_A), ext("receiver", PK_B)],
        pathPayments: [strictSend({ alias: "shared" })],
      }),
    ).find((d) => d.code === "DUPLICATE_ALIAS" && d.path === "pathPayments[0].alias");
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.message).toContain('Duplicate resource alias "shared"');
    expect(diagnostic?.message).toContain("accounts[0].alias");
  });

  it("detects duplicate aliases between path payment declarations", () => {
    const diagnostic = resolutionDiagnostics(
      base({
        pathPayments: [
          strictSend({ alias: "dup-alias" }),
          strictSend({ alias: "dup-alias" }),
        ],
      }),
    ).find((d) => d.code === "DUPLICATE_ALIAS" && d.path === "pathPayments[1].alias");
    expect(diagnostic).toBeDefined();
    // The second declaration is the duplicate, pointing at the first.
    expect(diagnostic?.message).toContain("pathPayments[0].alias");
  });

  it("resolves a unique pathPayment alias and exposes it as kind pathPayment", () => {
    const manifest = base({
      pathPayments: [strictSend({ alias: "my-path" })],
    });
    // Successful resolution with the unique alias declared.
    const parsed = validateManifestSchema(manifest);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(resolveManifestReferences(parsed.manifest).ok).toBe(true);
    }
    // Kind registration is observable through a typed cross-reference:
    // a bump account reference to the pathPayment alias reports its kind.
    const wrongKind = resolutionDiagnostics(
      base({
        pathPayments: [strictSend({ alias: "my-path" })],
        bumpSequences: [{ account: "my-path", bumpTo: "1" }],
      }),
    ).find((d) => d.code === "WRONG_RESOURCE_TYPE" && d.path === "bumpSequences[0].account");
    expect(wrongKind?.message).toBe(
      'Reference "my-path" resolves to declared kind "pathPayment", but this field expects kind "account".',
    );
  });

  it("plans path-payment steps with payment-family dependencies (planner child)", () => {
    const withPath = validateAndBuildExecutionPlan(
      base({
        trustlines: [{ account: "receiver", asset: "usdc" }],
        pathPayments: [strictSend()],
      }),
    );
    const withoutPath = validateAndBuildExecutionPlan(
      base({ trustlines: [{ account: "receiver", asset: "usdc" }] }),
    );
    const pathSteps = withPath.steps.filter((step) => step.kind === "pathPayment");
    expect(pathSteps.map((step) => step.id)).toEqual(["path-payment:0"]);
    expect(pathSteps[0]?.dependsOn).toContain("trustline:0");
    expect(
      withPath.steps.filter((step) => step.kind !== "pathPayment").map((step) => step.id),
    ).toEqual(withoutPath.steps.map((step) => step.id));
    expect(withPath.manifest.pathPayments).toHaveLength(1);
  });
});
