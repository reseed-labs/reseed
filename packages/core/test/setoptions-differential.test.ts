import {
  deriveAccountPublicKey,
  type DecodedAccountEntry,
} from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  PlanBuildError,
  assessSetOptionsSafety,
  computeDifferentialSetOptionsOperations,
  validateAndBuildExecutionPlan,
  validateAndResolveManifest,
  buildExecutionPlan,
  type ManifestAccountOptions,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const SEED = "reseed-setoptions-differential-test-seed";
function pk(alias: string): string {
  return deriveAccountPublicKey({ rootSeed: SEED, network: "testnet", alias }).publicKey;
}
const PK_ADMIN = pk("admin");
const PK_HOLDER = pk("holder");
const PK_OTHER = pk("other");
// Known StrKey vector for sha256Hash("aa...a") (see reconciler.test.ts).
const SHA256_STRKEY = "XCVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKV6IF";

type Obj = Record<string, unknown>;

const ADDRESSES = new Map<string, string>([
  ["admin", PK_ADMIN],
  ["holder", PK_HOLDER],
]);

function observed(overrides: Partial<DecodedAccountEntry> = {}): DecodedAccountEntry {
  return {
    type: "account",
    accountId: PK_ADMIN,
    balanceStroops: "100000000",
    sequence: "10",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 1 },
    signers: [],
    ...overrides,
  };
}

function opsFor(
  entry: DecodedAccountEntry,
  options: ManifestAccountOptions,
  addresses: ReadonlyMap<string, string> = ADDRESSES,
) {
  return computeDifferentialSetOptionsOperations(entry, options, addresses);
}

describe("SetOptions safety projection (ADR-0010 D4)", () => {
  it("checks each issuer flag operation even if a later one would restore revocability", () => {
    const enable = { setFlags: ["clawbackEnabled"] } as const;
    const revoke = { setFlags: ["revocable"] } as const;
    expect(assessSetOptionsSafety(observed(), [enable, revoke])).toMatchObject({
      safe: false, code: "INVALID_RESULTING_ACCOUNT_FLAGS",
    });
    expect(assessSetOptionsSafety(observed(), [revoke, enable]).safe).toBe(true);
  });

  const holder = { type: "ed25519", key: PK_HOLDER, weight: 1 } as const;
  const hash = { type: "sha256Hash", key: "a".repeat(64), weight: 4 } as const;

  it("projects ordered changes without mutating inputs or double-counting hash signers", () => {
    const entry = observed({ signers: [holder, { ...hash, key: SHA256_STRKEY }] });
    const operations = [
      { signer: { ...hash, weight: 0 } },
      { signer: { ...hash, weight: 3 } },
      { highThreshold: 5, masterWeight: 2 },
      { signer: { ...holder, weight: 0 } },
    ];
    const before = structuredClone({ entry, operations });
    expect(assessSetOptionsSafety(entry, operations)).toEqual({
      safe: true,
      activeSignerCount: 1,
      requiredWeight: 5,
      reachableProtocolWeight: 5,
      reachableEd25519Weight: 2,
    });
    expect({ entry, operations }).toEqual(before);
  });

  it("applies the prepared changes to the new entry without inventing a replacement", () => {
    const operations = opsFor(observed({ signers: [holder] }), {
      signers: [{ type: "account", alias: "holder", weight: 1 }],
      thresholds: { masterWeight: 0 },
    });
    expect(operations).toEqual([{ masterWeight: 0 }]);
    const safety = assessSetOptionsSafety(observed(), operations);
    expect(safety.safe).toBe(false);
    if (!safety.safe) expect(safety.reason).toContain("lock the account");
    expect(safety.reachableProtocolWeight).toBe(0);
  });

  it("uses the highest final threshold and preserves unlisted signers", () => {
    const entry = observed({ signers: [holder] });
    expect(assessSetOptionsSafety(entry, [
      { lowThreshold: 1, medThreshold: 3, highThreshold: 0 },
      { masterWeight: 0 },
    ])).toMatchObject({
      safe: false,
      activeSignerCount: 1,
      requiredWeight: 3,
      reachableProtocolWeight: 1,
      reachableEd25519Weight: 1,
    });
  });
});

describe("differential SetOptions planning (ADR-0010 D3)", () => {
  // The protocol checks the resulting flags. A separate revocable operation
  // is unnecessary when enabling clawback and revocability together.
  // https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
  it.each([
    { flags: 0, setFlags: ["required", "revocable"], expected: ["required", "revocable"], result: 3 },
    { flags: 0, setFlags: ["revocable", "required"], expected: ["revocable", "required"], result: 3 },
    { flags: 0, setFlags: ["clawbackEnabled", "revocable"], expected: ["clawbackEnabled", "revocable"], result: 10 },
    { flags: 0, setFlags: ["revocable", "clawbackEnabled"], expected: ["revocable", "clawbackEnabled"], result: 10 },
    { flags: 0, setFlags: ["required"], expected: ["required"], result: 1 },
    { flags: 2, setFlags: ["revocable", "required"], expected: ["required"], result: 3 },
    { flags: 2, setFlags: ["clawbackEnabled", "revocable"], expected: ["clawbackEnabled"], result: 10 },
  ] as const)("bundles $setFlags once from issuer flags $flags", ({ flags, setFlags, expected, result }) => {
    expect(opsFor(observed({ flags }), { setFlags })).toEqual([{ setFlags: expected }]);
    expect(opsFor(observed({ flags: result }), { setFlags })).toEqual([]);
  });

  it("emits zero operations when options already converged", () => {
    const entry = observed({
      inflationDest: PK_HOLDER,
      homeDomain: "ok.example",
      flags: 0b0001,
      thresholds: { masterWeight: 1, low: 1, medium: 1, high: 1 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 3 }],
    });
    const ops = opsFor(entry, {
      inflationDest: "holder",
      setFlags: ["required"],
      thresholds: { low: 1 },
      homeDomain: "ok.example",
      signers: [{ type: "account", alias: "holder", weight: 3 }],
    });
    expect(ops).toEqual([]);
  });

  it("stages additions before drifted fields, thresholds, reductions, and master decrease", () => {
    const entry = observed({
      inflationDest: PK_OTHER,
      homeDomain: "old.example",
      thresholds: { masterWeight: 5, low: 1, medium: 1, high: 1 },
      signers: [
        { type: "ed25519", key: PK_HOLDER, weight: 1 },
        { type: "ed25519", key: PK_OTHER, weight: 4 },
      ],
    });
    const ops = opsFor(entry, {
      inflationDest: "holder",
      setFlags: ["required"],
      clearFlags: ["revocable"],
      thresholds: { masterWeight: 0, medium: 3 },
      homeDomain: "new.example",
      signers: [
        { type: "account", alias: "holder", weight: 5 },
        { type: "ed25519PublicKey", publicKey: PK_OTHER, weight: 2 },
      ],
    });
    expect(ops).toEqual([
      // Stage 1: holder weight increase 1 -> 5.
      { signer: { type: "ed25519", key: PK_HOLDER, weight: 5 } },
      // Stage 2: bundled drifted medium-threshold fields.
      {
        setFlags: ["required"],
        homeDomain: "new.example",
        inflationDest: PK_HOLDER,
      },
      // Stage 3a: drifted threshold updates only (master decrease deferred).
      { medThreshold: 3 },
      // Stage 3b: signer reduction 4 -> 2.
      { signer: { type: "ed25519", key: PK_OTHER, weight: 2 } },
      // Stage 4: masterWeight decrease alone, last.
      { masterWeight: 0 },
    ]);
  });

  it("bundles only drifted stage-2 fields and skips converged ones", () => {
    const entry = observed({ flags: 0b0010, homeDomain: "same.example" });
    const ops = opsFor(entry, {
      setFlags: ["required"],
      clearFlags: ["revocable"],
      homeDomain: "same.example",
    });
    expect(ops).toEqual([{ setFlags: ["required"], clearFlags: ["revocable"] }]);
  });

  it("emits weight-0 deletions only for signers actually present", () => {
    const entry = observed({
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 3 }],
    });
    const ops = opsFor(entry, {
      signers: [
        { type: "account", alias: "holder", weight: 0 },
        { type: "ed25519PublicKey", publicKey: PK_OTHER, weight: 0 },
      ],
    });
    expect(ops).toEqual([
      { signer: { type: "ed25519", key: PK_HOLDER, weight: 0 } },
    ]);
  });

  it("leaves unlisted on-ledger signers untouched (additive policy)", () => {
    const entry = observed({
      signers: [{ type: "ed25519", key: PK_OTHER, weight: 7 }],
    });
    expect(opsFor(entry, {})).toEqual([]);
    expect(
      opsFor(entry, { signers: [{ type: "account", alias: "holder", weight: 1 }] }),
    ).toEqual([{ signer: { type: "ed25519", key: PK_HOLDER, weight: 1 } }]);
  });

  it("skips declared account signers whose alias cannot be resolved", () => {
    const ops = opsFor(observed(), {
      signers: [{ type: "account", alias: "ghost", weight: 2 }],
      homeDomain: "new.example",
    });
    expect(ops).toEqual([{ homeDomain: "new.example" }]);
  });

  it("matches hash signers by normalized identity across StrKey/hex forms", () => {
    const entry = observed({
      signers: [{ type: "sha256Hash", key: SHA256_STRKEY, weight: 4 }],
    });
    expect(
      opsFor(entry, {
        signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 4 }],
      }),
    ).toEqual([]);
    expect(
      opsFor(entry, {
        signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 6 }],
      }),
    ).toEqual([
      { signer: { type: "sha256Hash", key: "a".repeat(64), weight: 6 } },
    ]);
  });

  it("rides masterWeight increases with stage-3 thresholds, not stage 4", () => {
    const ops = opsFor(observed(), {
      thresholds: { masterWeight: 3, high: 2 },
    });
    expect(ops).toEqual([{ masterWeight: 3, highThreshold: 2 }]);
  });
});

describe("planner downstream lockout guard (ADR-0010 D4.2)", () => {
  function guardManifest(overrides: Record<string, unknown>): Record<string, unknown> {
    return {
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "admin", source: "external", publicKey: PK_ADMIN },
        { alias: "holder", source: "external", publicKey: PK_HOLDER },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "holder" }],
      ...overrides,
    };
  }

  function planOrError(manifest: unknown) {
    const resolved = validateAndResolveManifest(manifest);
    return buildExecutionPlan(resolved);
  }

  const send = { from: "holder", to: "admin", sendAsset: "native", destAsset: "native" };
  const cases = [
    { label: "sequence bump", lowOnly: true, steps: { bumpSequences: [{ account: "holder", bumpTo: "200" }] } },
    { label: "trustline flag change", lowOnly: true, steps: {
      trustlineFlags: [{ issuer: "holder", trustor: "admin", asset: "usdc", flags: { authorized: true } }],
    } },
    { label: "strict send", lowOnly: false, steps: {
      pathPayments: [{ ...send, type: "strictSend", sendAmount: "2", destMin: "1" }],
    } },
    { label: "strict receive", lowOnly: false, steps: {
      pathPayments: [{ ...send, type: "strictReceive", sendMax: "2", destAmount: "1" }],
    } },
  ];

  for (const { label, lowOnly, steps } of cases) {
    function planWithThresholds(alias: string, low: number, medium: number) {
      const accounts = ["admin", "holder"].map((name) => ({
        alias: name, source: "external", publicKey: name === "holder" ? PK_HOLDER : PK_ADMIN,
        ...(name === alias ? { options: { thresholds: { masterWeight: 1, low, medium } } } : {}),
      }));
      return planOrError(guardManifest({ accounts, ...steps }));
    }

    it(`checks the transaction source low threshold for ${label}`, () => {
      const result = planWithThresholds("holder", 3, 1);
      expect(result).toMatchObject({ ok: false, diagnostics: [{
        code: "PLAN_INVALID_INPUT", path: "accounts[1].options.thresholds",
      }] });
      if (!result.ok) expect(result.diagnostics[0]?.message).toContain("downstream operations require weight 3");
    });

    it(`uses the correct operation threshold and source for ${label}`, () => {
      expect(planWithThresholds("holder", 1, 3).ok).toBe(lowOnly);
      expect(planWithThresholds("admin", 3, 3).ok).toBe(true);
    });
  }

  it("leaves a bump alone when its wave precedes the source options", () => {
    const result = planOrError(guardManifest({
      accounts: [
        {
          alias: "admin", source: "external", publicKey: PK_ADMIN,
          options: { thresholds: { masterWeight: 1, low: 3 }, inflationDest: "child" },
        },
        { alias: "holder", source: "external", publicKey: PK_HOLDER },
        { alias: "child", source: "derived", funding: { method: "createAccount", from: "admin", startingBalance: "5" } },
      ],
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      bumpSequences: [{ account: "admin", bumpTo: "200" }],
    }));
    expect(result.ok).toBe(true);
  });

  it("rejects configs whose declared resulting set cannot authorize downstream steps", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, medium: 5 },
              signers: [{ type: "account", alias: "holder", weight: 2 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const diagnostic = result.diagnostics.find((d) =>
        d.message.includes("SIGNER_LOCKOUT_RISK"),
      );
      expect(diagnostic?.code).toBe("PLAN_INVALID_INPUT");
      expect(diagnostic?.message).toContain("downstream operations require weight 5");
    }
  });

  it("allows configs reachable by the declared resulting set", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, medium: 5 },
              signers: [{ type: "account", alias: "holder", weight: 5 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  // Protocol reachability counts every signer type (PR #159 two-tier model):
  // maxed-out master (0) + a weight-5 non-ed25519 signer reaches medium 5,
  // so the planner guard must stay silent; PR4's simulation fails closed at
  // execution time for the Reseed-signable shortfall instead.
  const protocolReachableCases: readonly { readonly label: string; readonly signer: Obj }[] = [
    { label: "sha256Hash", signer: { type: "sha256Hash", hashHex: "a".repeat(64), weight: 5 } },
    { label: "preAuthTx", signer: { type: "preAuthTx", hashHex: "b".repeat(64), weight: 5 } },
    {
      label: "signedPayload",
      signer: {
        type: "signedPayload",
        payloadStrKey:
          "PDCXGR75VMRZBKBQ44J6W7KWYTQ2OD2JHH2QZ3OACCYXUJFCFL7PIAAAAACWQZLMNRXQAAAA2D3Q",
        weight: 5,
      },
    },
  ];
  for (const { label, signer } of protocolReachableCases) {
    it(`does not fire when a ${label} signer alone reaches the downstream threshold`, () => {
      const result = planOrError(
        guardManifest({
          accounts: [
            {
              alias: "admin",
              source: "external",
              publicKey: PK_ADMIN,
              options: {
                thresholds: { masterWeight: 0, medium: 5 },
                signers: [signer],
              },
            },
            { alias: "holder", source: "external", publicKey: PK_HOLDER },
          ],
          trustlines: [{ account: "admin", asset: "usdc" }],
        }),
      );
      expect(result.ok).toBe(true);
    });
  }

  it("does not fire for mixed ed25519 + hash protocol reachability", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, medium: 5 },
              signers: [
                { type: "account", alias: "holder", weight: 2 },
                { type: "sha256Hash", hashHex: "a".repeat(64), weight: 3 },
              ],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("still fires when even all signer types cannot reach the downstream threshold", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, medium: 5 },
              signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 2 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.diagnostics.some((d) => d.message.includes("SIGNER_LOCKOUT_RISK")),
      ).toBe(true);
    }
  });

  it("does not fire when masterWeight is not declared", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: { thresholds: { medium: 5 } },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("does not fire when the needed threshold category is not declared", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: { thresholds: { masterWeight: 0, high: 5 } },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        trustlines: [{ account: "admin", asset: "usdc" }],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("does not fire without downstream steps sourced by the account", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, medium: 5 },
              signers: [{ type: "account", alias: "holder", weight: 2 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("guards the low category for claim steps sourced by the claimant", () => {
    const result = planOrError(
      guardManifest({
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              thresholds: { masterWeight: 0, low: 3 },
              signers: [{ type: "account", alias: "holder", weight: 2 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        claimableClaims: [
          { claimant: "admin", balance: `00000000${"ab".repeat(32)}` },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.diagnostics.some((d) => d.message.includes("SIGNER_LOCKOUT_RISK")),
      ).toBe(true);
    }
  });

  it("validateAndBuildExecutionPlan surfaces the guard as PlanBuildError", () => {
    expect(() =>
      validateAndBuildExecutionPlan(
        guardManifest({
          accounts: [
            {
              alias: "admin",
              source: "external",
              publicKey: PK_ADMIN,
              options: { thresholds: { masterWeight: 0, medium: 5 } },
            },
            { alias: "holder", source: "external", publicKey: PK_HOLDER },
          ],
          trustlines: [{ account: "admin", asset: "usdc" }],
        }),
      ),
    ).toThrow(PlanBuildError);
  });
});
