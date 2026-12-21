import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  ManifestValidationError,
  parseManifestSchema,
  validateAndResolveManifest,
  validateManifestSchema,
} from "../src/index.js";

// Test-only derived public key; never a funded key.
const PK_A = deriveAccountPublicKey({
  rootSeed: "reseed-version-compatibility-test-seed",
  network: "testnet",
  alias: "version-admin",
}).publicKey;

type Obj = Record<string, unknown>;

function validManifest(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [{ alias: "admin", source: "external", publicKey: PK_A }],
    assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
    trustlines: [{ account: "admin", asset: "usdc", limit: "100" }],
    payments: [{ from: "admin", to: "admin", asset: "native", amount: "1" }],
    ...overrides,
  };
}

interface RejectedCase {
  readonly name: string;
  readonly manifest: unknown;
  readonly code: string;
  readonly message: string;
}

const rejectedCases: readonly RejectedCase[] = [
  {
    name: "missing version",
    manifest: (() => {
      const manifest = validManifest();
      delete manifest["version"];
      return manifest;
    })(),
    code: "MISSING_REQUIRED_FIELD",
    message: "Missing required field version.",
  },
  {
    name: "string version is never coerced",
    manifest: validManifest({ version: "1" }),
    code: "INVALID_TYPE",
    message: "Manifest version must be an integer.",
  },
  {
    name: "fractional version",
    manifest: validManifest({ version: 1.5 }),
    code: "INVALID_TYPE",
    message: "Manifest version must be an integer.",
  },
  {
    name: "null version",
    manifest: validManifest({ version: null }),
    code: "INVALID_TYPE",
    message: "Manifest version must be an integer.",
  },
  {
    name: "boolean version",
    manifest: validManifest({ version: true }),
    code: "INVALID_TYPE",
    message: "Manifest version must be an integer.",
  },
  {
    name: "version zero",
    manifest: validManifest({ version: 0 }),
    code: "UNSUPPORTED_VERSION",
    message: "Unsupported manifest version 0; expected 1 or 2.",
  },
  {
    name: "negative version",
    manifest: validManifest({ version: -1 }),
    code: "UNSUPPORTED_VERSION",
    message: "Unsupported manifest version -1; expected 1 or 2.",
  },
  {
    name: "future version 3",
    manifest: validManifest({ version: 3 }),
    code: "UNSUPPORTED_VERSION",
    message: "Unsupported manifest version 3; expected 1 or 2.",
  },
  {
    name: "far-future version",
    manifest: validManifest({ version: 999999 }),
    code: "UNSUPPORTED_VERSION",
    message: "Unsupported manifest version 999999; expected 1 or 2.",
  },
];

describe("manifest version compatibility", () => {
  it("accepts the supported integer version 1", () => {
    const result = validateManifestSchema(validManifest());
    expect(result.ok).toBe(true);
  });

  it("accepts JSON 1.0, which parses to the integer 1", () => {
    const parsed = JSON.parse(
      `{"version":1.0,"network":"testnet","accounts":[{"alias":"admin","source":"external","publicKey":"${PK_A}"}]}`,
    ) as unknown;
    expect(validateManifestSchema(parsed).ok).toBe(true);
  });

  for (const rejectedCase of rejectedCases) {
    it(`rejects ${rejectedCase.name} with ${rejectedCase.code}`, () => {
      const result = validateManifestSchema(rejectedCase.manifest);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const diagnostic = result.diagnostics.find(
          (d) => d.code === rejectedCase.code && d.path === "version",
        );
        expect(diagnostic, `expected ${rejectedCase.code}@version`).toBeDefined();
        expect(diagnostic?.phase).toBe("schema");
        expect(diagnostic?.severity).toBe("error");
        expect(diagnostic?.message).toBe(rejectedCase.message);
      }
    });
  }

  it("fails closed with a single diagnostic for otherwise-valid future manifests", () => {
    const result = validateManifestSchema(validManifest({ version: 3 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.code).toBe("UNSUPPORTED_VERSION");
      expect(result.diagnostics[0]?.path).toBe("version");
    }
  });

  it("throws ManifestValidationError carrying the version diagnostic", () => {
    let caught: unknown;
    try {
      parseManifestSchema(validManifest({ version: 3 }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ManifestValidationError);
    if (caught instanceof ManifestValidationError) {
      expect(caught.diagnostics).toHaveLength(1);
      expect(caught.diagnostics[0]?.code).toBe("UNSUPPORTED_VERSION");
      expect(caught.message).toContain("[schema:UNSUPPORTED_VERSION] version:");
      expect(caught.message).toContain("expected 1 or 2");
    }
  });

  it("rejects future versions at the resolve entrypoint too", () => {
    let caught: unknown;
    try {
      validateAndResolveManifest(validManifest({ version: 999999 }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ManifestValidationError);
    if (caught instanceof ManifestValidationError) {
      expect(caught.diagnostics.some((d) => d.code === "UNSUPPORTED_VERSION")).toBe(true);
    }
  });
});
