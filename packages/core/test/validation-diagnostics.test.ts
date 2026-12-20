import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import type { ManifestDiagnostic, PlanDiagnostic } from "../src/errors.js";
import {
  buildExecutionPlan,
  validateAndResolveManifest,
  validateManifestSchema,
  type ResolvedManifest,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_SEED = "reseed-validation-diagnostics-seed";
const TEST_ONLY_FAKE_SECRET = `S${"B".repeat(55)}`;
const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_SEED,
  network: "testnet",
  alias: "diag-admin",
}).publicKey;

type Obj = Record<string, unknown>;

function ext(alias = "admin", extra: Obj = {}): Obj {
  return { alias, source: "external", publicKey: PK_A, ...extra };
}

function base(overrides: Obj = {}): Obj {
  return { version: 1, network: "testnet", accounts: [ext()], ...overrides };
}

function asset(overrides: Obj = {}): Obj {
  return { alias: "usdc", code: "USDC", issuer: "admin", ...overrides };
}

function withOptions(options: Obj): Obj {
  return base({ accounts: [ext("admin", { options })] });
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

function findPlanDiag(
  diagnostics: readonly PlanDiagnostic[],
  code: string,
  path: string,
): PlanDiagnostic {
  const found = diagnostics.find((d) => d.code === code && d.path === path);
  expect(found, `expected ${code} at ${path}`).toBeDefined();
  return found as PlanDiagnostic;
}

interface SchemaCase {
  readonly name: string;
  readonly manifest: unknown;
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

const schemaCases: readonly SchemaCase[] = [
  {
    name: "rejects unsupported manifest versions",
    manifest: base({ version: 3 }),
    code: "UNSUPPORTED_VERSION",
    path: "version",
    message: "Unsupported manifest version 3; expected 1 or 2.",
  },
  {
    name: "rejects non-integer versions",
    manifest: base({ version: "1" }),
    code: "INVALID_TYPE",
    path: "version",
    message: "Manifest version must be an integer.",
  },
  {
    name: "rejects unsupported networks",
    manifest: base({ network: "devnet" }),
    code: "UNSUPPORTED_NETWORK",
    path: "network",
    message: 'Unsupported network. Only "quickstart", "testnet", and "futurenet" are allowed.',
  },
  {
    name: "refuses mainnet networks",
    manifest: base({ network: "mainnet" }),
    code: "MAINNET_REFUSED",
    path: "network",
    message: "Mainnet is explicitly refused by Reseed governance (AGENTS.md).",
  },
  {
    name: "requires envVar for env seeds",
    manifest: base({ seed: { mode: "env", testOnly: true } }),
    code: "MISSING_REQUIRED_FIELD",
    path: "seed.envVar",
    message: "Missing required field seed.envVar.",
  },
  {
    name: "validates envVar shape",
    manifest: base({ seed: { mode: "env", envVar: "lower_case", testOnly: true } }),
    code: "INVALID_SEED_CONFIG",
    path: "seed.envVar",
    message: "seed.envVar must match ^[A-Z][A-Z0-9_]{0,63}$.",
  },
  {
    name: "requires literal testOnly true",
    manifest: base({ seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: false } }),
    code: "INVALID_SEED_CONFIG",
    path: "seed.testOnly",
    message: "seed.testOnly must be literal boolean true; production seeds are forbidden.",
  },
  {
    name: "enforces minimum inline seed length",
    manifest: base({ seed: { mode: "inlineTestSeed", value: "short", testOnly: true } }),
    code: "INVALID_SEED_CONFIG",
    path: "seed.value",
    message: "Inline test seed must be at least 16 UTF-8 bytes.",
  },
  {
    name: "rejects secret-shaped inline seeds without echoing them",
    manifest: base({
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_FAKE_SECRET, testOnly: true },
    }),
    code: "SECRET_NOT_ALLOWED",
    path: "seed.value",
    message:
      'Inline seed must not be a raw Stellar "S..." secret key; supply dedicated test-only root entropy.',
  },
  {
    name: "validates alias shape",
    manifest: base({ accounts: [ext("Bad_Alias")] }),
    code: "INVALID_ALIAS",
    path: "accounts[0].alias",
    message: "Alias must match ^[a-z][a-z0-9-]{0,63}$ (lowercase letters, digits, hyphens).",
  },
  {
    name: "reserves the native alias",
    manifest: base({ assets: [asset({ alias: "native" })] }),
    code: "INVALID_ALIAS",
    path: "assets[0].alias",
    message: 'Alias "native" is reserved for native XLM asset references.',
  },
  {
    name: "validates external public keys",
    manifest: base({ accounts: [ext("admin", { publicKey: "not-a-key" })] }),
    code: "INVALID_PUBLIC_KEY",
    path: "accounts[0].publicKey",
    message: 'Value must be a valid Stellar Ed25519 public key ("G...").',
  },
  {
    name: "rejects secret-shaped public keys without echoing them",
    manifest: base({ accounts: [ext("admin", { publicKey: TEST_ONLY_FAKE_SECRET })] }),
    code: "SECRET_NOT_ALLOWED",
    path: "accounts[0].publicKey",
    message:
      'Secret seed ("S...") must not appear where an Ed25519 public key ("G...") is required.',
  },
  {
    name: "rejects unknown top-level fields",
    manifest: base({ customWasmContracts: [] }),
    code: "UNKNOWN_FIELD",
    path: "customWasmContracts",
    message: 'Unknown property "customWasmContracts" is not allowed.',
  },
  {
    name: "rejects unknown nested account fields",
    manifest: base({ accounts: [ext("admin", { extraProp: true })] }),
    code: "UNKNOWN_FIELD",
    path: "accounts[0].extraProp",
    message: 'Unknown property "extraProp" is not allowed.',
  },
  {
    name: "rejects publicKey on derived accounts",
    manifest: base({
      accounts: [{ alias: "deployer", source: "derived", publicKey: PK_A }],
    }),
    code: "UNKNOWN_FIELD",
    path: "accounts[0].publicKey",
    message: 'Unknown property "publicKey" is not allowed.',
  },
  {
    name: "rejects unknown friendbot funding fields",
    manifest: base({
      accounts: [ext("admin", { funding: { method: "friendbot", from: "admin" } })],
    }),
    code: "UNKNOWN_FIELD",
    path: "accounts[0].funding.from",
    message: 'Unknown property "from" is not allowed.',
  },
  {
    name: "requires createAccount funding source",
    manifest: base({
      accounts: [
        ext("admin", {
          funding: { method: "createAccount", startingBalance: "10" },
        }),
      ],
    }),
    code: "MISSING_REQUIRED_FIELD",
    path: "accounts[0].funding.from",
    message: "Missing funding.from.",
  },
  {
    name: "rejects zero starting balances",
    manifest: base({
      accounts: [
        ext("admin", {
          funding: { method: "createAccount", from: "admin", startingBalance: "0" },
        }),
      ],
    }),
    code: "INVALID_AMOUNT",
    path: "accounts[0].funding.startingBalance",
    message: "funding.startingBalance must be greater than zero.",
  },
  {
    name: "rejects amounts beyond 7 decimal places",
    manifest: base({
      payments: [{ from: "admin", to: "admin", asset: "native", amount: "1.12345678" }],
    }),
    code: "INVALID_AMOUNT",
    path: "payments[0].amount",
    message: "payment.amount supports at most 7 decimal places (1 stroop = 0.0000001).",
  },
  {
    name: "rejects amounts beyond the Stellar int64 maximum",
    manifest: base({
      payments: [
        { from: "admin", to: "admin", asset: "native", amount: "922337203685.4775808" },
      ],
    }),
    code: "INVALID_AMOUNT",
    path: "payments[0].amount",
    message: "payment.amount exceeds Stellar maximum int64 amount (922337203685.4775807).",
  },
  {
    name: "validates trustline limit decimals",
    manifest: base({
      assets: [asset()],
      trustlines: [{ account: "admin", asset: "usdc", limit: "-5" }],
    }),
    code: "INVALID_LIMIT",
    path: "trustlines[0].limit",
    message: 'trustline.limit must be a canonical non-negative decimal string (e.g. "10.5000000").',
  },
  {
    name: "rejects native trustline assets",
    manifest: base({ trustlines: [{ account: "admin", asset: "native" }] }),
    code: "INVALID_ENUM",
    path: "trustlines[0].asset",
    message: 'Trustlines cannot target the "native" XLM asset; specify an issued asset alias.',
  },
  {
    name: "validates asset codes",
    manifest: base({ assets: [asset({ code: "USDC!" })] }),
    code: "INVALID_ASSET_CODE",
    path: "assets[0].code",
    message:
      'Asset code must be 1-12 ASCII alphanumeric characters matching ^[A-Za-z0-9]{1,12}$ (for example, "USDC").',
  },
  {
    name: "requires at least one account option when options are present",
    manifest: withOptions({}),
    code: "INVALID_TYPE",
    path: "accounts[0].options",
    message:
      'Account options must specify at least one option when present; allowed keys: "inflationDest", "setFlags", "clearFlags", "thresholds", "homeDomain", "signers".',
  },
  {
    name: "requires at least one threshold value",
    manifest: withOptions({ thresholds: {} }),
    code: "INVALID_THRESHOLD",
    path: "accounts[0].options.thresholds",
    message: "thresholds must specify at least one of masterWeight, low, medium, or high.",
  },
  {
    name: "validates threshold ranges",
    manifest: withOptions({ thresholds: { low: 256 } }),
    code: "INVALID_THRESHOLD",
    path: "accounts[0].options.thresholds.low",
    message: "low must be an integer between 0 and 255.",
  },
  {
    name: "rejects overlapping set/clear flags",
    manifest: withOptions({ setFlags: ["required"], clearFlags: ["required"] }),
    code: "OVERLAPPING_FLAGS",
    path: "accounts[0].options.setFlags",
    message: 'Account flag "required" cannot appear in both setFlags and clearFlags.',
  },
  {
    name: "validates flag names",
    manifest: withOptions({ setFlags: ["admin"] }),
    code: "INVALID_FLAGS",
    path: "accounts[0].options.setFlags[0]",
    message: 'Account flag must be one of "required", "revocable", "immutable", or "clawbackEnabled".',
  },
  {
    name: "rejects duplicate flags",
    manifest: withOptions({ setFlags: ["required", "required"] }),
    code: "INVALID_FLAGS",
    path: "accounts[0].options.setFlags[1]",
    message: 'Duplicate account flag "required".',
  },
  {
    name: "enforces the homeDomain byte limit",
    manifest: withOptions({ homeDomain: "a".repeat(33) }),
    code: "INVALID_HOME_DOMAIN",
    path: "accounts[0].options.homeDomain",
    message: "homeDomain must not exceed 32 UTF-8 bytes.",
  },
  {
    name: "validates signer hash hex",
    manifest: withOptions({ signers: [{ type: "sha256Hash", hashHex: "abcd", weight: 1 }] }),
    code: "INVALID_HASH_HEX",
    path: "accounts[0].options.signers[0].hashHex",
    message: "signer.hashHex must be a 64-character hex string (32 bytes).",
  },
  {
    name: "validates signed-payload signer keys",
    manifest: withOptions({
      signers: [{ type: "signedPayload", payloadStrKey: "Pgarbage", weight: 1 }],
    }),
    code: "INVALID_SIGNED_PAYLOAD",
    path: "accounts[0].options.signers[0].payloadStrKey",
    message: 'signer.payloadStrKey must be a valid Stellar signed payload strkey ("P...").',
  },
  {
    name: "validates signer weight ranges",
    manifest: withOptions({ signers: [{ type: "account", alias: "admin", weight: 300 }] }),
    code: "INVALID_WEIGHT",
    path: "accounts[0].options.signers[0].weight",
    message: "signer.weight must be an integer between 0 and 255.",
  },
  {
    name: "rejects unknown signer types",
    manifest: withOptions({ signers: [{ type: "hardware", weight: 1 }] }),
    code: "INVALID_ENUM",
    path: "accounts[0].options.signers[0].type",
    message:
      'signer.type must be "account", "ed25519PublicKey", "sha256Hash", "preAuthTx", or "signedPayload".',
  },
  {
    name: "rejects unknown signer fields",
    manifest: withOptions({
      signers: [{ type: "account", alias: "admin", weight: 1, publicKey: PK_A }],
    }),
    code: "UNKNOWN_FIELD",
    path: "accounts[0].options.signers[0].publicKey",
    message: 'Unknown property "publicKey" is not allowed.',
  },
  {
    name: "rejects unknown threshold fields",
    manifest: withOptions({ thresholds: { masterWeight: 1, bogus: 2 } }),
    code: "UNKNOWN_FIELD",
    path: "accounts[0].options.thresholds.bogus",
    message: 'Unknown property "bogus" is not allowed.',
  },
  {
    name: "requires at least one account",
    manifest: base({ accounts: [] }),
    code: "INVALID_MANIFEST",
    path: "accounts",
    message: "Manifest must declare at least one account.",
  },
];

describe("schema diagnostic contracts", () => {
  for (const schemaCase of schemaCases) {
    it(schemaCase.name, () => {
      const result = validateManifestSchema(schemaCase.manifest);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const diagnostic = findDiag(
          result.diagnostics,
          schemaCase.code,
          schemaCase.path,
        );
        expect(diagnostic.phase).toBe("schema");
        expect(diagnostic.severity).toBe("error");
        expect(diagnostic.message).toBe(schemaCase.message);
        expect(diagnostic.message).not.toMatch(/(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/);
        if (JSON.stringify(schemaCase.manifest).includes(TEST_ONLY_FAKE_SECRET)) {
          expect(diagnostic.message).not.toContain(TEST_ONLY_FAKE_SECRET);
        }
      }
    });
  }
});

describe("planner diagnostic contracts", () => {
  it("reports dependency cycles with the exact cycle path", () => {
    const resolved = validateAndResolveManifest({
      version: 1,
      network: "testnet",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_SEED, testOnly: true },
      accounts: [
        {
          alias: "a",
          source: "derived",
          funding: { method: "createAccount", from: "b", startingBalance: "5" },
        },
        {
          alias: "b",
          source: "derived",
          funding: { method: "createAccount", from: "a", startingBalance: "5" },
        },
      ],
    });

    const result = buildExecutionPlan(resolved);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toHaveLength(1);
      const diagnostic = result.diagnostics[0] as PlanDiagnostic;
      expect(diagnostic.code).toBe("PLAN_DEPENDENCY_CYCLE");
      expect(diagnostic.path).toBe("accounts[0]");
      expect(diagnostic.phase).toBe("planner");
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.message).toBe(
        "Dependency cycle detected in manifest plan: account:a -> account:b -> account:a.",
      );
    }
  });

  it("maps missing references to PLAN_MISSING_DEPENDENCY with the resolver path and message", () => {
    const forged = {
      manifest: {
        version: 1,
        network: "testnet",
        accounts: [ext()],
        assets: [],
        trustlines: [],
        payments: [{ from: "admin", to: "ghost", asset: "native", amount: "1" }],
        sacs: [],
      },
    } as unknown as ResolvedManifest;

    const result = buildExecutionPlan(forged);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const diagnostic = findPlanDiag(
        result.diagnostics,
        "PLAN_MISSING_DEPENDENCY",
        "payments[0].to",
      );
      expect(diagnostic.phase).toBe("planner");
      expect(diagnostic.severity).toBe("error");
      expect(diagnostic.message).toBe(
        'Referenced account "ghost" does not exist in manifest.',
      );
    }
  });

  it("rejects malformed planner input with PLAN_INVALID_INPUT", () => {
    const result = buildExecutionPlan(null as unknown as ResolvedManifest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const diagnostic = result.diagnostics[0] as PlanDiagnostic;
      expect(diagnostic.code).toBe("PLAN_INVALID_INPUT");
      expect(diagnostic.path).toBe("");
      expect(diagnostic.message).toBe(
        "Execution planner requires a valid ResolvedManifest object.",
      );
    }
  });

  it("rejects forged mainnet planner input with PLAN_INVALID_INPUT", () => {
    const forged = {
      manifest: { network: "mainnet" },
    } as unknown as ResolvedManifest;

    const result = buildExecutionPlan(forged);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const diagnostic = findPlanDiag(result.diagnostics, "PLAN_INVALID_INPUT", "network");
      expect(diagnostic.message).toBe(
        "Execution plan network must be quickstart, testnet, or futurenet.",
      );
    }
  });
});
