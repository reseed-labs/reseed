import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  CORE_PACKAGE_BOUNDARY,
  ManifestValidationError,
  RESEED_MANIFEST_VERSION,
  parseManifestSchema,
  resolveManifestReferences,
  validateAndResolveManifest,
  validateManifestSchema,
} from "../src/index.js";

// Test-only root entropy string (from ADR 0001 §3.2). Never use in production.
const TEST_ONLY_ROOT_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";

// Test-only derived public keys generated cleanly through @reseed-labs/stellar (no SDK import).
const TEST_PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "quickstart",
  alias: "deployer",
}).publicKey;
const TEST_PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "quickstart",
  alias: "issuer",
}).publicKey;

// Test-only ephemeral signed payload strkey (`P...`, payload="hello", never funded).
const TEST_ONLY_SIGNED_PAYLOAD =
  "PDCXGR75VMRZBKBQ44J6W7KWYTQ2OD2JHH2QZ3OACCYXUJFCFL7PIAAAAACWQZLMNRXQAAAA2D3Q";

// Test-only secret-shaped string used strictly for redaction tests (not a real funded key).
const TEST_ONLY_FAKE_SECRET = `S${"B".repeat(55)}`;

function buildFullValidManifest() {
  return {
    version: 1,
    network: "testnet",
    seed: {
      mode: "env",
      envVar: "RESEED_TEST_SEED",
      testOnly: true,
    },
    accounts: [
      {
        alias: "deployer",
        source: "derived",
        funding: { method: "friendbot" },
      },
      {
        alias: "issuer",
        source: "derived",
        funding: {
          method: "createAccount",
          from: "deployer",
          startingBalance: "25.0000001",
        },
        options: {
          setFlags: ["required", "revocable"],
          clearFlags: ["clawbackEnabled"],
          thresholds: { masterWeight: 10, low: 1, medium: 5, high: 8 },
          homeDomain: "reseed.example",
          inflationDest: "deployer",
          signers: [
            { type: "account", alias: "cosigner", weight: 2 },
            { type: "ed25519PublicKey", publicKey: TEST_PK_B, weight: 3 },
            { type: "sha256Hash", hashHex: "a".repeat(64), weight: 4 },
            { type: "preAuthTx", hashHex: "b".repeat(64), weight: 5 },
            { type: "signedPayload", payloadStrKey: TEST_ONLY_SIGNED_PAYLOAD, weight: 6 },
          ],
        },
      },
      {
        alias: "cosigner",
        source: "external",
        publicKey: TEST_PK_A,
      },
    ],
    assets: [
      {
        alias: "usdc",
        code: "USDC",
        issuer: "issuer",
      },
    ],
    trustlines: [
      {
        alias: "deployer-usdc",
        account: "deployer",
        asset: "usdc",
        limit: "1000000.5",
      },
    ],
    payments: [
      {
        alias: "seed-usdc",
        from: "issuer",
        to: "deployer",
        asset: "usdc",
        amount: "500.25",
      },
      {
        from: "deployer",
        to: "cosigner",
        asset: "native",
        amount: "10",
      },
    ],
    sacs: [
      {
        alias: "xlm-sac",
        asset: "native",
        source: "deployer",
      },
      {
        alias: "usdc-sac",
        asset: "usdc",
        source: "deployer",
      },
    ],
  };
}

describe("packages/core manifest schema & validation", () => {
  it("validates and resolves a valid minimal manifest", () => {
    expect(CORE_PACKAGE_BOUNDARY.package).toBe("@reseed-labs/core");

    const minimal = {
      version: RESEED_MANIFEST_VERSION,
      network: "quickstart",
      accounts: [
        {
          alias: "admin",
          source: "external",
          publicKey: TEST_PK_A,
        },
      ],
    };

    const schemaResult = validateManifestSchema(minimal);
    expect(schemaResult.ok).toBe(true);
    if (!schemaResult.ok) {
      throw new Error("Expected schema validation to pass");
    }

    const resResult = resolveManifestReferences(schemaResult.manifest);
    expect(resResult.ok).toBe(true);
    if (!resResult.ok) {
      throw new Error("Expected reference resolution to pass");
    }
    expect(resResult.resolved.accounts).toHaveLength(1);
    expect(resResult.resolved.assets).toEqual([]);
    expect(resResult.resolved.trustlines).toEqual([]);
    expect(resResult.resolved.payments).toEqual([]);
    expect(resResult.resolved.sacs).toEqual([]);
  });

  it("validates and resolves a full manifest with accounts, assets, trustlines, payments, signers, and SACs", () => {
    const full = buildFullValidManifest();
    const resolved = validateAndResolveManifest(full);

    expect(resolved.manifest.version).toBe(1);
    expect(resolved.manifest.network).toBe("testnet");
    expect(resolved.accounts.map((a) => a.alias)).toEqual(["deployer", "issuer", "cosigner"]);
    expect(resolved.assets[0]?.canonicalIdentity).toBe("USDC@derived:testnet:issuer");
    expect(resolved.trustlines[0]?.resolvedAsset.alias).toBe("usdc");
    expect(resolved.payments[0]?.resolvedAsset).toMatchObject({ kind: "issued" });
    expect(resolved.payments[1]?.resolvedAsset).toEqual({ kind: "native" });
    expect(resolved.sacs[0]?.resolvedAsset).toEqual({ kind: "native" });
    expect(resolved.sacs[1]?.resolvedAsset).toMatchObject({ kind: "issued" });
  });

  it("rejects unsupported manifest versions and preserves strict typing", () => {
    for (const badVersion of [0, 3, "1", "2", 1.5, null]) {
      const result = validateManifestSchema({
        version: badVersion,
        network: "quickstart",
        accounts: [{ alias: "admin", source: "external", publicKey: TEST_PK_A }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics.some((d) => d.path === "version")).toBe(true);
      }
    }
  });

  it("rejects unsupported networks and refuses mainnet", () => {
    for (const mainnetName of ["mainnet", "pubnet", "public", "MAINNET"]) {
      const result = validateManifestSchema({
        version: 1,
        network: mainnetName,
        accounts: [{ alias: "admin", source: "external", publicKey: TEST_PK_A }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]?.code).toBe("MAINNET_REFUSED");
      }
    }

    for (const unsupported of ["devnet", "localnet", ""]) {
      const result = validateManifestSchema({
        version: 1,
        network: unsupported,
        accounts: [{ alias: "admin", source: "external", publicKey: TEST_PK_A }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]?.code).toBe("UNSUPPORTED_NETWORK");
      }
    }
  });

  it("rejects empty, malformed, missing-required, and unknown-property manifests without coercion", () => {
    for (const badRoot of [null, undefined, "manifest", 123, []]) {
      const result = validateManifestSchema(badRoot);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]?.code).toBe("INVALID_MANIFEST");
      }
    }

    const emptyObj = validateManifestSchema({});
    expect(emptyObj.ok).toBe(false);
    if (!emptyObj.ok) {
      expect(emptyObj.diagnostics.map((d) => d.path)).toEqual(["version", "network", "accounts"]);
    }

    const withUnknownAndWasm = validateManifestSchema({
      version: 1,
      network: "quickstart",
      customWasmContracts: [], // explicitly excluded in MVP
      accounts: [
        {
          alias: "deployer",
          source: "derived",
          publicKey: TEST_PK_A, // disallowed on derived account
          extraProp: true,
        },
      ],
    });
    expect(withUnknownAndWasm.ok).toBe(false);
    if (!withUnknownAndWasm.ok) {
      const unknownPaths = withUnknownAndWasm.diagnostics
        .filter((d) => d.code === "UNKNOWN_FIELD")
        .map((d) => d.path);
      expect(unknownPaths).toContain("customWasmContracts");
      expect(unknownPaths).toContain("accounts[0].publicKey");
      expect(unknownPaths).toContain("accounts[0].extraProp");
    }
  });

  it("rejects invalid aliases, public keys, signed payloads, and asset codes", () => {
    for (const badAlias of ["", "Deployer", "1abc", "bad:colon", "bad_under", "a".repeat(65)]) {
      const res = validateManifestSchema({
        version: 1,
        network: "quickstart",
        accounts: [{ alias: badAlias, source: "external", publicKey: TEST_PK_A }],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostics.some((d) => d.code === "INVALID_ALIAS")).toBe(true);
      }
    }

    // Invalid public keys (bad checksum & malformed)
    for (const badPk of ["not-a-key", `${TEST_PK_A.slice(0, -1)}A`, `C${"A".repeat(55)}`]) {
      const res = validateManifestSchema({
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "admin", source: "external", publicKey: badPk }],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostics.some((d) => d.code === "INVALID_PUBLIC_KEY")).toBe(true);
      }
    }

    // Corrupted P... signed payload checksum fails validation
    const corruptedPayload = `${TEST_ONLY_SIGNED_PAYLOAD.slice(0, -1)}A`;
    const badSignerRes = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "admin",
          source: "external",
          publicKey: TEST_PK_A,
          options: {
            signers: [{ type: "signedPayload", payloadStrKey: corruptedPayload, weight: 1 }],
          },
        },
      ],
    });
    expect(badSignerRes.ok).toBe(false);
    if (!badSignerRes.ok) {
      expect(badSignerRes.diagnostics.some((d) => d.code === "INVALID_SIGNED_PAYLOAD")).toBe(true);
    }

    // Invalid asset codes and native trustlines
    for (const badCode of ["", "TOOLONGCODE13", "US$C", "bad code"]) {
      const res = validateManifestSchema({
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "issuer", source: "external", publicKey: TEST_PK_A }],
        assets: [{ alias: "tok", code: badCode, issuer: "issuer" }],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostics.some((d) => d.code === "INVALID_ASSET_CODE")).toBe(true);
      }
    }

    const nativeTrustline = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [{ alias: "holder", source: "external", publicKey: TEST_PK_A }],
      trustlines: [{ account: "holder", asset: "native" }],
    });
    expect(nativeTrustline.ok).toBe(false);
  });

  it("emits actionable diagnostics for empty account options and invalid asset codes", () => {
    const emptyOptions = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "admin",
          source: "external",
          publicKey: TEST_PK_A,
          options: {},
        },
      ],
    });
    expect(emptyOptions.ok).toBe(false);
    if (!emptyOptions.ok) {
      expect(emptyOptions.diagnostics).toEqual([
        {
          severity: "error",
          phase: "schema",
          code: "INVALID_TYPE",
          path: "accounts[0].options",
          message:
            'Account options must specify at least one option when present; allowed keys: "inflationDest", "setFlags", "clearFlags", "thresholds", "homeDomain", "signers".',
        },
      ]);
    }

    for (const badCode of [
      "",
      "TOOLONGCODE13",
      "US$C",
      "bad code",
      "US\u0000C",
      TEST_ONLY_FAKE_SECRET,
    ]) {
      const res = validateManifestSchema({
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "issuer", source: "external", publicKey: TEST_PK_A }],
        assets: [{ alias: "tok", code: badCode, issuer: "issuer" }],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.diagnostics).toEqual([
          {
            severity: "error",
            phase: "schema",
            code: "INVALID_ASSET_CODE",
            path: "assets[0].code",
            message:
              'Asset code must be 1-12 ASCII alphanumeric characters matching ^[A-Za-z0-9]{1,12}$ (for example, "USDC").',
          },
        ]);
        if (badCode.length > 0) {
          expect(res.diagnostics[0]?.message).not.toContain(badCode);
        }
      }
    }
  });

  it("enforces exact decimal precision, amount limits, thresholds, weights, flags, and homeDomain", () => {
    for (const badAmount of ["0", "0.0000000", "-10", "1e5", "1.12345678", "922337203685.4775808", 10]) {
      const res = validateManifestSchema({
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "src", source: "external", publicKey: TEST_PK_A },
          {
            alias: "dst",
            source: "external",
            publicKey: TEST_PK_B,
            funding: { method: "createAccount", from: "src", startingBalance: badAmount },
          },
        ],
        payments: [{ from: "src", to: "dst", asset: "native", amount: badAmount }],
      });
      expect(res.ok).toBe(false);
    }

    // Trustline limit allows "0" (delete), rejects > 7 decimals
    const zeroLimit = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "holder", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "holder", asset: "usdc", limit: "0" }],
    });
    expect(zeroLimit.ok).toBe(true);

    const badThresholdAndWeight = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "admin",
          source: "external",
          publicKey: TEST_PK_A,
          options: {
            setFlags: ["required"],
            clearFlags: ["required"],
            thresholds: { masterWeight: 256, low: -1, medium: 1.5, high: Number.NaN },
            homeDomain: "a".repeat(33),
            signers: [{ type: "ed25519PublicKey", publicKey: TEST_PK_B, weight: 256 }],
          },
        },
      ],
    });
    expect(badThresholdAndWeight.ok).toBe(false);
    if (!badThresholdAndWeight.ok) {
      const codes = badThresholdAndWeight.diagnostics.map((d) => d.code);
      expect(codes).toContain("OVERLAPPING_FLAGS");
      expect(codes).toContain("INVALID_THRESHOLD");
      expect(codes).toContain("INVALID_WEIGHT");
      expect(codes).toContain("INVALID_HOME_DOMAIN");
    }
  });
});

describe("packages/core cross-resource reference resolver", () => {
  it("detects duplicate aliases, duplicate external public keys, and duplicate canonical asset identities", () => {
    const dupAccountAlias = parseManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "deployer", source: "external", publicKey: TEST_PK_A },
        { alias: "deployer", source: "external", publicKey: TEST_PK_B },
      ],
    });
    const res1 = resolveManifestReferences(dupAccountAlias);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.diagnostics.some((d) => d.code === "DUPLICATE_ALIAS")).toBe(true);
    }

    const dupExternalPk = parseManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "acc-one", source: "external", publicKey: TEST_PK_A },
        { alias: "acc-two", source: "external", publicKey: TEST_PK_A },
      ],
    });
    const res2 = resolveManifestReferences(dupExternalPk);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.diagnostics.some((d) => d.code === "DUPLICATE_PUBLIC_KEY")).toBe(true);
    }

    const dupAssetIdentity = parseManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [{ alias: "issuer", source: "external", publicKey: TEST_PK_A }],
      assets: [
        { alias: "usdc-one", code: "USDC", issuer: "issuer" },
        { alias: "usdc-two", code: "USDC", issuer: "issuer" },
      ],
    });
    const res3 = resolveManifestReferences(dupAssetIdentity);
    expect(res3.ok).toBe(false);
    if (!res3.ok) {
      expect(res3.diagnostics.some((d) => d.code === "DUPLICATE_ASSET_IDENTITY")).toBe(true);
    }
  });

  it("detects missing references, wrong resource type references, ambiguous references, and invalid SAC declarations", () => {
    // Missing references
    const missingRefs = parseManifestSchema({
      version: 1,
      network: "testnet",
      accounts: [{ alias: "holder", source: "external", publicKey: TEST_PK_A }],
      assets: [{ alias: "usdc", code: "USDC", issuer: "missing-issuer" }],
      trustlines: [{ account: "missing-holder", asset: "missing-asset" }],
      payments: [{ from: "holder", to: "missing-dest", asset: "missing-asset", amount: "10" }],
      sacs: [{ asset: "missing-asset", source: "missing-source" }],
    });
    const missingRes = resolveManifestReferences(missingRefs);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      const missingPaths = missingRes.diagnostics
        .filter((d) => d.code === "MISSING_REFERENCE")
        .map((d) => d.path);
      expect(missingPaths).toEqual([
        "assets[0].issuer",
        "trustlines[0].account",
        "trustlines[0].asset",
        "payments[0].to",
        "payments[0].asset",
        "sacs[0].source",
        "sacs[0].asset",
      ]);
    }

    // Wrong resource type references (e.g. account where asset expected, asset where account expected)
    const wrongTypeManifest = parseManifestSchema({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_A },
        { alias: "holder", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "usdc", asset: "holder" }],
      payments: [{ from: "usdc", to: "issuer", asset: "holder", amount: "5" }],
      sacs: [{ asset: "holder", source: "usdc" }],
    });
    const wrongTypeRes = resolveManifestReferences(wrongTypeManifest);
    expect(wrongTypeRes.ok).toBe(false);
    if (!wrongTypeRes.ok) {
      const wrongPaths = wrongTypeRes.diagnostics
        .filter((d) => d.code === "WRONG_RESOURCE_TYPE")
        .map((d) => d.path);
      expect(wrongPaths).toEqual([
        "trustlines[0].account",
        "trustlines[0].asset",
        "payments[0].from",
        "payments[0].asset",
        "sacs[0].source",
        "sacs[0].asset",
      ]);
    }

    // Ambiguous reference when alias collides across accounts and assets + duplicate SAC asset
    const ambiguousManifest = parseManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [{ alias: "token", source: "external", publicKey: TEST_PK_A }],
      assets: [{ alias: "token", code: "TOK", issuer: "token" }],
      sacs: [{ asset: "native" }, { asset: "native" }],
    });
    const ambiguousRes = resolveManifestReferences(ambiguousManifest);
    expect(ambiguousRes.ok).toBe(false);
    if (!ambiguousRes.ok) {
      expect(ambiguousRes.diagnostics.some((d) => d.code === "AMBIGUOUS_REFERENCE")).toBe(true);
      expect(ambiguousRes.diagnostics.some((d) => d.code === "DUPLICATE_SAC_ASSET")).toBe(true);
    }
  });

  it("detects prohibited self-references, missing derived seed config, and duplicate trustlines/signers", () => {
    const selfRefs = parseManifestSchema({
      version: 1,
      network: "testnet",
      accounts: [
        {
          alias: "issuer",
          source: "derived",
          funding: { method: "createAccount", from: "issuer", startingBalance: "10" },
          options: {
            inflationDest: "issuer",
            signers: [
              { type: "account", alias: "issuer", weight: 1 },
              { type: "ed25519PublicKey", publicKey: TEST_PK_A, weight: 2 },
              { type: "ed25519PublicKey", publicKey: TEST_PK_A, weight: 3 },
            ],
          },
        },
        { alias: "holder", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [
        { account: "issuer", asset: "usdc" },
        { account: "holder", asset: "usdc" },
        { account: "holder", asset: "usdc" },
      ],
      payments: [{ from: "holder", to: "holder", asset: "native", amount: "1" }],
    });

    const res = resolveManifestReferences(selfRefs);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const codes = res.diagnostics.map((d) => d.code);
      expect(codes).toContain("MISSING_SEED_CONFIG");
      expect(codes).toContain("SELF_REFERENCE");
      expect(codes).toContain("DUPLICATE_SIGNER");
      expect(codes).toContain("DUPLICATE_TRUSTLINE");
    }
  });

  it("produces deterministic output and never leaks secrets or raw seed values in validation diagnostics", () => {
    // Inline secret seed and short inline seed must never be echoed in diagnostics or thrown errors.
    const secretPayload = {
      version: 1,
      network: "quickstart",
      seed: {
        mode: "inlineTestSeed",
        value: TEST_ONLY_FAKE_SECRET,
        testOnly: true,
      },
      accounts: [
        {
          alias: TEST_ONLY_FAKE_SECRET,
          source: "external",
          publicKey: TEST_ONLY_FAKE_SECRET,
        },
      ],
    };

    const first = validateManifestSchema(secretPayload);
    const second = validateManifestSchema(secretPayload);
    expect(first).toEqual(second);
    expect(first.ok).toBe(false);
    if (!first.ok) {
      const serialized = JSON.stringify(first.diagnostics);
      expect(serialized).not.toContain(TEST_ONLY_FAKE_SECRET);
      expect(first.diagnostics.some((d) => d.code === "SECRET_NOT_ALLOWED")).toBe(true);
    }

    try {
      validateAndResolveManifest({
        version: 1,
        network: "quickstart",
        seed: { mode: "inlineTestSeed", value: "short-seed", testOnly: false },
        accounts: [{ alias: "deployer", source: "derived" }],
      });
      throw new Error("Expected ManifestValidationError");
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestValidationError);
      const err = error as ManifestValidationError;
      expect(err.message).not.toContain("short-seed");
      expect(err.diagnostics.length).toBeGreaterThan(0);
    }

    // Confirm resolver output ordering and structure are repeatable byte-for-byte.
    const full = buildFullValidManifest();
    const run1 = validateAndResolveManifest(full);
    const run2 = validateAndResolveManifest(full);
    expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
  });

  it("detects duplicate trustlines and self-issuance across aliased and mixed canonical account/asset identities", () => {
    const duplicateHolderRes = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_B },
        { alias: "holder-a", source: "external", publicKey: TEST_PK_A },
        { alias: "holder-b", source: "external", publicKey: TEST_PK_A },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [
        { account: "holder-a", asset: "usdc" },
        { account: "holder-b", asset: "usdc" },
      ],
    });
    expect(duplicateHolderRes.ok).toBe(true);
    if (!duplicateHolderRes.ok) return;
    const holderResolved = resolveManifestReferences(duplicateHolderRes.manifest);
    expect(holderResolved.ok).toBe(false);
    if (!holderResolved.ok) {
      expect(
        holderResolved.diagnostics.some(
          (d) => d.code === "DUPLICATE_PUBLIC_KEY" && d.path === "accounts[2].publicKey",
        ),
      ).toBe(true);
      expect(
        holderResolved.diagnostics.some(
          (d) => d.code === "DUPLICATE_TRUSTLINE" && d.path === "trustlines[1]",
        ),
      ).toBe(true);
    }

    const duplicateAssetTrustlineRes = validateAndResolveManifestSafe({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "issuer", source: "external", publicKey: TEST_PK_B },
        { alias: "holder", source: "external", publicKey: TEST_PK_A },
      ],
      assets: [
        { alias: "usdc-a", code: "USDC", issuer: "issuer" },
        { alias: "usdc-b", code: "USDC", issuer: "issuer" },
      ],
      trustlines: [
        { account: "holder", asset: "usdc-a" },
        { account: "holder", asset: "usdc-b" },
      ],
    });
    expect(duplicateAssetTrustlineRes.ok).toBe(false);
    if (!duplicateAssetTrustlineRes.ok) {
      expect(
        duplicateAssetTrustlineRes.diagnostics.some(
          (d) => d.code === "DUPLICATE_ASSET_IDENTITY" && d.path === "assets[1]",
        ),
      ).toBe(true);
      expect(
        duplicateAssetTrustlineRes.diagnostics.some(
          (d) => d.code === "DUPLICATE_TRUSTLINE" && d.path === "trustlines[1]",
        ),
      ).toBe(true);
    }

    // Derived inlineTestSeed account ("deployer" -> TEST_PK_A) + external account with TEST_PK_A,
    // plus derived inlineTestSeed issuer ("issuer" -> TEST_PK_B) + external issuer with TEST_PK_B.
    const mixedCanonicalRes = validateAndResolveManifestSafe({
      version: 1,
      network: "quickstart",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
      accounts: [
        { alias: "deployer", source: "derived" },
        { alias: "ext-deployer", source: "external", publicKey: TEST_PK_A },
        { alias: "issuer", source: "derived" },
        { alias: "ext-issuer", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [
        { account: "deployer", asset: "usdc" },
        { account: "ext-deployer", asset: "usdc" },
        { account: "ext-issuer", asset: "usdc" },
      ],
    });
    expect(mixedCanonicalRes.ok).toBe(false);
    if (!mixedCanonicalRes.ok) {
      expect(
        mixedCanonicalRes.diagnostics.some(
          (d) => d.code === "DUPLICATE_TRUSTLINE" && d.path === "trustlines[1]",
        ),
      ).toBe(true);
      expect(
        mixedCanonicalRes.diagnostics.some(
          (d) => d.code === "SELF_REFERENCE" && d.path === "trustlines[2].account",
        ),
      ).toBe(true);
    }
  });

  it("reserves 'native' as an alias and prevents cross-namespace alias collisions from resolving silently", () => {
    for (const nativeAliasManifest of [
      {
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "native", source: "external", publicKey: TEST_PK_A }],
      },
      {
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "issuer", source: "external", publicKey: TEST_PK_A }],
        assets: [{ alias: "native", code: "USDC", issuer: "issuer" }],
      },
      {
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "issuer", source: "external", publicKey: TEST_PK_A },
          { alias: "holder", source: "external", publicKey: TEST_PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        trustlines: [{ alias: "native", account: "holder", asset: "usdc" }],
      },
      {
        version: 1,
        network: "quickstart",
        accounts: [
          { alias: "alice", source: "external", publicKey: TEST_PK_A },
          { alias: "bob", source: "external", publicKey: TEST_PK_B },
        ],
        payments: [{ alias: "native", from: "alice", to: "bob", asset: "native", amount: "10" }],
      },
      {
        version: 1,
        network: "quickstart",
        sacs: [{ alias: "native", asset: "native" }],
      },
    ]) {
      const schemaRes = validateManifestSchema(nativeAliasManifest);
      expect(schemaRes.ok).toBe(false);
      if (!schemaRes.ok) {
        expect(schemaRes.diagnostics.some((d) => d.code === "INVALID_ALIAS")).toBe(true);
      }
    }

    const collisionRes = validateAndResolveManifestSafe({
      version: 1,
      network: "quickstart",
      accounts: [
        { alias: "shared-acct", source: "external", publicKey: TEST_PK_A },
        { alias: "alice", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [{ alias: "shared-asset", code: "USDC", issuer: "alice" }],
      trustlines: [
        { alias: "shared-asset", account: "alice", asset: "shared-asset" },
        { alias: "tl-only", account: "alice", asset: "shared-asset" },
      ],
      payments: [
        { alias: "pay-collision", from: "alice", to: "shared-acct", asset: "native", amount: "1" },
        { alias: "pay-only", from: "shared-acct", to: "tl-only", asset: "shared-asset", amount: "2" },
        { from: "pay-only", to: "sac-only", asset: "sac-only", amount: "3" },
      ],
      sacs: [
        { alias: "shared-acct", asset: "native" },
        { alias: "sac-only", asset: "native" },
      ],
    });
    expect(collisionRes.ok).toBe(false);
    if (!collisionRes.ok) {
      const codesAndPaths = collisionRes.diagnostics.map((d) => `${d.code}@${d.path}`);
      expect(codesAndPaths).toContain("DUPLICATE_ALIAS@trustlines[0].alias");
      expect(codesAndPaths).toContain("DUPLICATE_ALIAS@sacs[0].alias");
      expect(codesAndPaths).toContain("AMBIGUOUS_REFERENCE@trustlines[0].asset");
      expect(codesAndPaths).toContain("AMBIGUOUS_REFERENCE@payments[0].to");
      expect(codesAndPaths).toContain("AMBIGUOUS_REFERENCE@payments[1].from");
      expect(codesAndPaths).toContain("AMBIGUOUS_REFERENCE@payments[1].asset");
      expect(codesAndPaths).toContain("WRONG_RESOURCE_TYPE@payments[1].to");
      expect(codesAndPaths).toContain("WRONG_RESOURCE_TYPE@payments[2].from");
      expect(codesAndPaths).toContain("WRONG_RESOURCE_TYPE@payments[2].to");
      expect(codesAndPaths).toContain("WRONG_RESOURCE_TYPE@payments[2].asset");
    }
  });

  it("keeps canonical asset identity consistent across networks, aliases, and derived/external equality", () => {
    const testnetManifest = {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "issuer-a", source: "derived" },
        { alias: "issuer-b", source: "derived" },
      ],
      assets: [
        { alias: "usdc-a", code: "USDC", issuer: "issuer-a" },
        { alias: "usdc-b", code: "USDC", issuer: "issuer-b" },
      ],
    };
    const futurenetManifest = { ...testnetManifest, network: "futurenet" };

    const testnetResolved = validateAndResolveManifest(testnetManifest);
    const futurenetResolved = validateAndResolveManifest(futurenetManifest);
    expect(testnetResolved.assets.map((a) => a.canonicalIdentity)).toEqual([
      "USDC@derived:testnet:issuer-a",
      "USDC@derived:testnet:issuer-b",
    ]);
    expect(futurenetResolved.assets.map((a) => a.canonicalIdentity)).toEqual([
      "USDC@derived:futurenet:issuer-a",
      "USDC@derived:futurenet:issuer-b",
    ]);

    const derivedVsExternal = validateAndResolveManifestSafe({
      version: 1,
      network: "quickstart",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
      accounts: [
        { alias: "issuer", source: "derived" },
        { alias: "ext-issuer", source: "external", publicKey: TEST_PK_B },
      ],
      assets: [
        { alias: "usdc-derived", code: "USDC", issuer: "issuer" },
        { alias: "usdc-ext", code: "USDC", issuer: "ext-issuer" },
      ],
    });
    expect(derivedVsExternal.ok).toBe(false);
    if (!derivedVsExternal.ok) {
      expect(
        derivedVsExternal.diagnostics.some(
          (d) => d.code === "DUPLICATE_ASSET_IDENTITY" && d.path === "assets[1]",
        ),
      ).toBe(true);
    }
  });

  it("rejects whitespace-only, padded, and secret-shaped seed values without echoing raw secrets", () => {
    const malformedStellarSecretShape = `S${"A2B3C4D5E6F".repeat(5)}`;
    const whitespaceOnlyCases = ["                ", "\t\n                "];

    for (const whitespaceSeed of whitespaceOnlyCases) {
      const schemaRes = validateManifestSchema({
        version: 1,
        network: "quickstart",
        seed: { mode: "inlineTestSeed", value: whitespaceSeed, testOnly: true },
        accounts: [{ alias: "deployer", source: "derived" }],
      });
      expect(schemaRes.ok).toBe(false);
      if (!schemaRes.ok) {
        expect(schemaRes.diagnostics[0]?.code).toBe("INVALID_SEED_CONFIG");
        expect(schemaRes.diagnostics[0]?.path).toBe("seed.value");
      }

      expect(() =>
        validateAndResolveManifest({
          version: 1,
          network: "quickstart",
          seed: { mode: "inlineTestSeed", value: whitespaceSeed, testOnly: true },
          accounts: [{ alias: "deployer", source: "derived" }],
        }),
      ).toThrow(ManifestValidationError);
    }

    const secretShapedInputs = [
      TEST_ONLY_FAKE_SECRET,
      `  ${TEST_ONLY_FAKE_SECRET}\n`,
      `\t${malformedStellarSecretShape}  `,
    ];

    for (const secretSeed of secretShapedInputs) {
      const trimmedSecret = secretSeed.trim();
      const schemaRes = validateManifestSchema({
        version: 1,
        network: "quickstart",
        seed: { mode: "inlineTestSeed", value: secretSeed, testOnly: false },
        accounts: [{ alias: "deployer", source: "derived" }],
      });
      expect(schemaRes.ok).toBe(false);
      if (!schemaRes.ok) {
        expect(schemaRes.diagnostics.some((d) => d.code === "SECRET_NOT_ALLOWED")).toBe(true);
        const serialized = JSON.stringify(schemaRes.diagnostics);
        expect(serialized).not.toContain(trimmedSecret);
        expect(serialized).not.toContain(TEST_ONLY_FAKE_SECRET);
        expect(serialized).not.toContain(malformedStellarSecretShape);
      }

      try {
        validateAndResolveManifest({
          version: 1,
          network: "quickstart",
          seed: { mode: "inlineTestSeed", value: secretSeed, testOnly: true },
          accounts: [{ alias: "deployer", source: "derived" }],
        });
        expect.unreachable("Expected ManifestValidationError");
      } catch (err) {
        expect(err).toBeInstanceOf(ManifestValidationError);
        const validationError = err as ManifestValidationError;
        expect(validationError.diagnostics.some((d) => d.code === "SECRET_NOT_ALLOWED")).toBe(
          true,
        );
        expect(validationError.message).not.toContain(trimmedSecret);
        expect(validationError.message).not.toContain(TEST_ONLY_FAKE_SECRET);
        expect(validationError.message).not.toContain(malformedStellarSecretShape);
        expect(JSON.stringify(validationError.diagnostics)).not.toContain(trimmedSecret);
      }
    }
  });

  it("enforces UTF-8 byte lengths consistently using runtime-neutral encoding", () => {
    // "é" is 2 UTF-8 bytes: 7x = 14 bytes (< 16), 8x = 16 bytes (>= 16).
    const shortUtf8Seed = validateManifestSchema({
      version: 1,
      network: "quickstart",
      seed: { mode: "inlineTestSeed", value: "é".repeat(7), testOnly: true },
      accounts: [{ alias: "deployer", source: "derived" }],
    });
    expect(shortUtf8Seed.ok).toBe(false);

    const exactUtf8Seed = validateManifestSchema({
      version: 1,
      network: "quickstart",
      seed: { mode: "inlineTestSeed", value: "é".repeat(8), testOnly: true },
      accounts: [{ alias: "deployer", source: "derived" }],
    });
    expect(exactUtf8Seed.ok).toBe(true);

    // "🚀" is 4 UTF-8 bytes: 8x = 32 bytes (allowed), 9x = 36 bytes (> 32).
    const validHomeDomain = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "deployer",
          source: "external",
          publicKey: TEST_PK_A,
          options: { homeDomain: "🚀".repeat(8) },
        },
      ],
    });
    expect(validHomeDomain.ok).toBe(true);

    const oversizeHomeDomain = validateManifestSchema({
      version: 1,
      network: "quickstart",
      accounts: [
        {
          alias: "deployer",
          source: "external",
          publicKey: TEST_PK_A,
          options: { homeDomain: "🚀".repeat(9) },
        },
      ],
    });
    expect(oversizeHomeDomain.ok).toBe(false);
    if (!oversizeHomeDomain.ok) {
      expect(oversizeHomeDomain.diagnostics[0]?.code).toBe("INVALID_HOME_DOMAIN");
    }
  });

  it("handles malformed runtime input safely in resolveManifestReferences", () => {
    for (const invalidRuntimeInput of [
      null,
      undefined,
      123,
      {},
      { version: 1, network: "quickstart", accounts: "bad" },
    ]) {
      const result = resolveManifestReferences(invalidRuntimeInput as never);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });
});

function validateAndResolveManifestSafe(raw: unknown) {
  const schema = validateManifestSchema(raw);
  if (!schema.ok) return schema;
  return resolveManifestReferences(schema.manifest);
}
