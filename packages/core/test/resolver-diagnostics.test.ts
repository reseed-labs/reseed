import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import type { ManifestDiagnostic } from "../src/errors.js";
import { resolveManifestReferences } from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_SEED = "reseed-resolver-diagnostics-test-seed";
const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_SEED,
  network: "testnet",
  alias: "pk-a",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_SEED,
  network: "testnet",
  alias: "pk-b",
}).publicKey;

function diagnosticsOf(raw: unknown): readonly ManifestDiagnostic[] {
  const result = resolveManifestReferences(
    raw as Parameters<typeof resolveManifestReferences>[0],
  );
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.diagnostics;
}

function findDiag(
  diagnostics: readonly ManifestDiagnostic[],
  code: string,
  path: string,
): ManifestDiagnostic {
  const found = diagnostics.find((d) => d.code === code && d.path === path);
  expect(found, `expected ${code} at ${path}`).toBeDefined();
  return found as ManifestDiagnostic;
}

function findDiags(
  diagnostics: readonly ManifestDiagnostic[],
  code: string,
  path: string,
): readonly ManifestDiagnostic[] {
  return diagnostics.filter((d) => d.code === code && d.path === path);
}

describe("resolver diagnostic messages (#17)", () => {
  it("states declared and expected kinds for WRONG_RESOURCE_TYPE, in declaration order", () => {
    const diagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [{ alias: "payer", source: "external", publicKey: PK_A }],
      assets: [{ alias: "usdc", code: "USDC", issuer: "payer" }],
      trustlines: [{ account: "usdc", asset: "payer" }],
      payments: [{ from: "usdc", to: "payer", asset: "payer", amount: "1" }],
    });

    expect(findDiag(diagnostics, "WRONG_RESOURCE_TYPE", "trustlines[0].account").message).toBe(
      'Reference "usdc" resolves to declared kind "asset", but this field expects kind "account".',
    );
    expect(findDiag(diagnostics, "WRONG_RESOURCE_TYPE", "trustlines[0].asset").message).toBe(
      'Reference "payer" resolves to declared kind "account", but this field expects kind "asset".',
    );
    expect(findDiag(diagnostics, "WRONG_RESOURCE_TYPE", "payments[0].from").message).toBe(
      'Reference "usdc" resolves to declared kind "asset", but this field expects kind "account".',
    );
    expect(findDiag(diagnostics, "WRONG_RESOURCE_TYPE", "payments[0].asset").message).toBe(
      'Reference "payer" resolves to declared kind "account", but this field expects kind "asset".',
    );

    const wrongTypePaths = diagnostics
      .filter((d) => d.code === "WRONG_RESOURCE_TYPE")
      .map((d) => d.path);
    expect(wrongTypePaths).toEqual([
      "trustlines[0].account",
      "trustlines[0].asset",
      "payments[0].from",
      "payments[0].asset",
    ]);
  });

  it("names the duplicated alias and uniqueness instruction for AMBIGUOUS_REFERENCE", () => {
    const diagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [{ alias: "dup", source: "external", publicKey: PK_A }],
      assets: [{ alias: "dup", code: "USDC", issuer: "dup" }],
      payments: [{ from: "dup", to: "dup", asset: "native", amount: "1" }],
    });

    const paymentFrom = findDiag(diagnostics, "AMBIGUOUS_REFERENCE", "payments[0].from");
    expect(paymentFrom.message).toBe(
      'Reference "dup" is ambiguous: alias "dup" is declared 2 times (account, asset at accounts[0].alias, assets[0].alias). Make aliases globally unique across manifest sections so each reference resolves to exactly one resource.',
    );
    expect(findDiag(diagnostics, "AMBIGUOUS_REFERENCE", "payments[0].to").message).toContain(
      "globally unique",
    );

    const ambiguousPaths = diagnostics
      .filter((d) => d.code === "AMBIGUOUS_REFERENCE")
      .map((d) => d.path);
    expect(ambiguousPaths).toEqual([
      "assets[0].issuer",
      "payments[0].from",
      "payments[0].to",
    ]);
  });

  it("distinguishes alias self-references for funding, inflationDest, signer, payment, and trustline", () => {
    const accountDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [
        {
          alias: "self",
          source: "external",
          publicKey: PK_A,
          funding: { method: "createAccount", from: "self", startingBalance: "10" },
          options: {
            inflationDest: "self",
            signers: [{ type: "account", alias: "self", weight: 1 }],
          },
        },
      ],
    });
    expect(findDiag(accountDiagnostics, "SELF_REFERENCE", "accounts[0].funding.from").message).toBe(
      'Alias self-reference: account "self" cannot fund itself via createAccount.',
    );
    expect(
      findDiag(accountDiagnostics, "SELF_REFERENCE", "accounts[0].options.inflationDest").message,
    ).toBe('Alias self-reference: account "self" cannot set itself as inflationDest.');
    const signerSelfRefs = findDiags(
      accountDiagnostics,
      "SELF_REFERENCE",
      "accounts[0].options.signers[0].alias",
    );
    expect(signerSelfRefs).toHaveLength(2);
    expect(signerSelfRefs[0]?.message).toBe(
      'Alias self-reference: account "self" cannot reference itself as a secondary signer.',
    );
    expect(signerSelfRefs[1]?.message).toContain("Canonical-identity self-reference:");

    const paymentDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [{ alias: "payer", source: "external", publicKey: PK_A }],
      payments: [{ from: "payer", to: "payer", asset: "native", amount: "1" }],
    });
    expect(findDiag(paymentDiagnostics, "SELF_REFERENCE", "payments[0].to").message).toBe(
      'Alias self-reference: payment source and destination both reference account alias "payer".',
    );

    const trustlineDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [{ alias: "issuer", source: "external", publicKey: PK_A }],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "issuer", asset: "usdc" }],
    });
    expect(findDiag(trustlineDiagnostics, "SELF_REFERENCE", "trustlines[0].account").message).toBe(
      'Alias self-reference: issuer account "issuer" cannot create a trustline to its own issued asset "usdc".',
    );
  });

  it("distinguishes canonical-identity self-references across distinct aliases", () => {
    const signerDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [
        {
          alias: "primary",
          source: "external",
          publicKey: PK_A,
          options: { signers: [{ type: "account", alias: "shadow", weight: 1 }] },
        },
        { alias: "shadow", source: "external", publicKey: PK_A },
      ],
    });
    const signerSelfRefs = findDiags(
      signerDiagnostics,
      "SELF_REFERENCE",
      "accounts[0].options.signers[0].alias",
    );
    expect(signerSelfRefs).toHaveLength(1);
    expect(signerSelfRefs[0]?.message).toBe(
      'Canonical-identity self-reference: signer alias "shadow" resolves to the same master public key as account "primary".',
    );

    const ed25519Diagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [
        {
          alias: "primary",
          source: "external",
          publicKey: PK_A,
          options: {
            signers: [{ type: "ed25519PublicKey", publicKey: PK_A, weight: 1 }],
          },
        },
      ],
    });
    expect(
      findDiag(ed25519Diagnostics, "SELF_REFERENCE", "accounts[0].options.signers[0].publicKey")
        .message,
    ).toBe(
      'Canonical-identity self-reference: account "primary" cannot specify its own master public key as a secondary signer.',
    );

    const paymentDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "primary", source: "external", publicKey: PK_A },
        { alias: "shadow", source: "external", publicKey: PK_A },
      ],
      payments: [{ from: "primary", to: "shadow", asset: "native", amount: "1" }],
    });
    expect(findDiag(paymentDiagnostics, "SELF_REFERENCE", "payments[0].to").message).toBe(
      'Canonical-identity self-reference: payment source alias "primary" and destination alias "shadow" resolve to the same canonical account identity.',
    );

    const trustlineDiagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "primary", source: "external", publicKey: PK_A },
        { alias: "shadow", source: "external", publicKey: PK_A },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "primary" }],
      trustlines: [{ account: "shadow", asset: "usdc" }],
    });
    expect(findDiag(trustlineDiagnostics, "SELF_REFERENCE", "trustlines[0].account").message).toBe(
      'Canonical-identity self-reference: account "shadow" cannot create a trustline to its own issued asset "usdc" because "shadow" and issuer "primary" resolve to the same canonical account identity.',
    );
  });

  it("never echoes seed material and keeps declaration-order stability", () => {
    const diagnostics = diagnosticsOf({
      version: 1,
      network: "testnet",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_SEED, testOnly: true },
      accounts: [
        {
          alias: "deployer",
          source: "derived",
          funding: { method: "createAccount", from: "deployer", startingBalance: "10" },
        },
        { alias: "holder", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "deployer" }],
      payments: [{ from: "usdc", to: "deployer", asset: "native", amount: "1" }],
    });

    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).not.toContain(TEST_ONLY_SEED);
      expect(diagnostic.message).not.toMatch(/(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/);
    }

    const ordered = diagnostics
      .filter((d) => d.code === "SELF_REFERENCE" || d.code === "WRONG_RESOURCE_TYPE")
      .map((d) => `${d.code}@${d.path}`);
    expect(ordered).toEqual([
      "SELF_REFERENCE@accounts[0].funding.from",
      "WRONG_RESOURCE_TYPE@payments[0].from",
    ]);
    expect(findDiag(diagnostics, "SELF_REFERENCE", "accounts[0].funding.from").message).toBe(
      'Alias self-reference: account "deployer" cannot fund itself via createAccount.',
    );
  });
});
