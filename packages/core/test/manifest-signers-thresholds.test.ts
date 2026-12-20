import { deriveAccountPublicKey, getExpectedPassphrase, type DecodedAccountEntry } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import type { ManifestDiagnostic } from "../src/errors.js";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateManifestSchema,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const SEED = "reseed-signers-thresholds-test-seed";
function pk(alias: string): string {
  return deriveAccountPublicKey({ rootSeed: SEED, network: "testnet", alias }).publicKey;
}
const PK_ADMIN = pk("admin");
const PK_HOLDER = pk("holder");
const PK_OTHER = pk("other");
const SIGNER_PKS = Array.from({ length: 24 }, (_, i) => pk(`signer-${String(i)}`));

type Obj = Record<string, unknown>;

function schemaDiag(manifest: unknown, path: string): ManifestDiagnostic {
  const result = validateManifestSchema(manifest);
  expect(result.ok).toBe(false);
  const diagnostic = result.ok
    ? undefined
    : result.diagnostics.find((d) => d.path === path);
  expect(diagnostic, `expected a diagnostic at ${path}`).toBeDefined();
  return diagnostic as ManifestDiagnostic;
}

function manifestWithSigners(signers: readonly Obj[]): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      {
        alias: "admin",
        source: "external",
        publicKey: PK_ADMIN,
        options: { signers },
      },
    ],
  };
}

function ed25519Signers(count: number, weight = 1): Obj[] {
  return SIGNER_PKS.slice(0, count).map((publicKey) => ({
    type: "ed25519PublicKey",
    publicKey,
    weight,
  }));
}

describe("signer-count schema validation (ADR-0010 D2)", () => {
  it("rejects more than 20 active (positive-weight) signers", () => {
    const diagnostic = schemaDiag(
      manifestWithSigners(ed25519Signers(21)),
      "accounts[0].options.signers",
    );
    expect(diagnostic.code).toBe("INVALID_SIGNER");
    expect(diagnostic.message).toBe(
      "Account signers must not exceed 20 active (positive-weight) signers.",
    );
  });

  it("accepts exactly 20 active signers and excludes weight-0 removals from the count", () => {
    const signers = [
      ...ed25519Signers(20),
      { type: "ed25519PublicKey", publicKey: SIGNER_PKS[20] as string, weight: 0 },
    ];
    expect(validateManifestSchema(manifestWithSigners(signers)).ok).toBe(true);
  });

  it("counts duplicate signer identities once toward the cap", () => {
    const duplicate = ed25519Signers(20)[0] as Obj;
    const signers = [...ed25519Signers(20), duplicate];
    // Schema passes; duplicate declarations are rejected at resolution time.
    expect(validateManifestSchema(manifestWithSigners(signers)).ok).toBe(true);
  });
});

function accountEntry(overrides: Partial<DecodedAccountEntry> = {}): DecodedAccountEntry {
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

function fakeReader(adminEntry: DecodedAccountEntry): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) =>
      Promise.resolve(accountId === PK_ADMIN ? adminEntry : accountEntry({ accountId })),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function optionsManifest(options: Obj, extraAccounts: Obj[] = []): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "admin", source: "external", publicKey: PK_ADMIN, options },
      { alias: "holder", source: "external", publicKey: PK_HOLDER },
      ...extraAccounts,
    ],
  };
}

async function reconcileAdminOptions(
  manifest: unknown,
  adminEntry: DecodedAccountEntry,
  reconcileOptions?: Parameters<typeof reconcileExecutionPlan>[2],
) {
  const plan = validateAndBuildExecutionPlan(manifest);
  const report = await reconcileExecutionPlan(plan, fakeReader(adminEntry), reconcileOptions);
  const step = report.steps.find((candidate) => candidate.step.id === "account-options:admin");
  expect(step, "accountOptions step for admin").toBeDefined();
  return { report, step: step as NonNullable<typeof step> };
}

describe("inflationDest reconciliation (ADR-0010 D1)", () => {
  it("converges when the decoded entry matches the resolved target", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ inflationDest: "holder" }),
      accountEntry({ inflationDest: PK_HOLDER }),
    );
    expect(step.status).toBe("present");
    expect(step.action.kind).toBe("none");
    expect(
      report.diagnostics.some((d) => d.code === "UNOBSERVABLE_INFLATION_DEST"),
    ).toBe(false);
  });

  it("drifts with observed/expected detail when the entry points elsewhere", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ inflationDest: "holder" }),
      accountEntry({ inflationDest: PK_OTHER }),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("update");
    expect(step.reasons.join(" ")).toContain(
      `inflationDest is ${PK_OTHER}, expected "${PK_HOLDER}" (holder)`,
    );
    expect(
      report.diagnostics.some((d) => d.code === "UNOBSERVABLE_INFLATION_DEST"),
    ).toBe(false);
  });

  it("stays unknown with the retained diagnostic when the target alias cannot be resolved", async () => {
    const manifest = {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "external", publicKey: PK_ADMIN, options: { inflationDest: "holder" } },
        { alias: "holder", source: "derived" },
      ],
    };
    const { report, step } = await reconcileAdminOptions(
      manifest,
      accountEntry({ inflationDest: PK_HOLDER }),
    );
    expect(step.status).toBe("unknown");
    expect(step.action.kind).toBe("none");
    expect(step.reasons.join(" ")).toContain("inflationDest target address unavailable");
    expect(
      report.diagnostics.some(
        (d) => d.code === "UNOBSERVABLE_INFLATION_DEST" && d.severity === "info",
      ),
    ).toBe(true);
  });
});

describe("unlisted signer notice (ADR-0010 D2)", () => {
  it("reports unlisted positive-weight on-ledger signers without affecting status", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ homeDomain: "ok.example" }),
      accountEntry({
        homeDomain: "ok.example",
        signers: [{ type: "ed25519", key: PK_OTHER, weight: 5 }],
      }),
    );
    expect(step.status).toBe("present");
    const diagnostic = report.diagnostics.find((d) => d.code === "UNLISTED_SIGNER_PRESENT");
    expect(diagnostic?.severity).toBe("info");
    expect(diagnostic?.message).toContain("1 unlisted signer(s)");
  });

  it("does not report declared signers as unlisted", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ signers: [{ type: "account", alias: "holder", weight: 5 }] }),
      accountEntry({
        signers: [{ type: "ed25519", key: PK_HOLDER, weight: 5 }],
      }),
    );
    expect(step.status).toBe("present");
    expect(
      report.diagnostics.some((d) => d.code === "UNLISTED_SIGNER_PRESENT"),
    ).toBe(false);
  });
});

describe("resulting issuer flags (ADR-0010 D3)", () => {
  it.each([
    { flags: 0, options: { setFlags: ["clawbackEnabled"] } },
    { flags: 10, options: { clearFlags: ["revocable"] } },
    { flags: 2, options: { setFlags: ["clawbackEnabled"], clearFlags: ["revocable"] } },
    { flags: 11, options: { clearFlags: ["revocable"], homeDomain: "new.example" } },
  ])("refuses $options from flags $flags without scheduling a partial change", async ({ flags, options }) => {
    const { report, step } = await reconcileAdminOptions(optionsManifest(options), accountEntry({ flags }));
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("none");
    expect(report.diagnostics).toContainEqual(expect.objectContaining({
      code: "INVALID_RESULTING_ACCOUNT_FLAGS", severity: "error", resourceId: step.step.id,
    }));
    expect(step.reasons.join(" ")).toContain("revocable");
  });

  it.each([
    { flags: 10, options: { clearFlags: ["revocable", "clawbackEnabled"] }, action: "update" },
    { flags: 10, options: { clearFlags: ["clawbackEnabled"] }, action: "update" },
    { flags: 2, options: { setFlags: ["clawbackEnabled"] }, action: "update" },
    { flags: 10, options: { setFlags: ["clawbackEnabled"] }, action: "none" },
    { flags: 10, options: { homeDomain: "test.example" }, action: "update" },
    { flags: 3, options: { clearFlags: ["revocable"] }, action: "update" },
  ])("allows $options from flags $flags", async ({ flags, options, action }) => {
    const { report, step } = await reconcileAdminOptions(optionsManifest(options), accountEntry({ flags }));
    expect(step.action.kind).toBe(action);
    expect(step.status).toBe(action === "none" ? "present" : "drifted");
    expect(report.diagnostics.map((d) => d.code)).not.toContain("INVALID_RESULTING_ACCOUNT_FLAGS");
  });
});

describe("lockout and signer-count guards (ADR-0010 D4)", () => {
  const zeroThresholds = { low: 0, medium: 0, high: 0 };
  const masterOnly = accountEntry({ thresholds: { ...zeroThresholds, masterWeight: 1 } });
  const locked = accountEntry({ thresholds: { ...zeroThresholds, masterWeight: 0 } });
  const holder = { type: "ed25519", key: PK_HOLDER, weight: 5 } as const;
  const removeHolder = { type: "account", alias: "holder", weight: 0 };

  it.each([
    {
      scenario: "disable the only master with inherited zero thresholds",
      entry: masterOnly,
      options: { thresholds: { masterWeight: 0 } },
    },
    {
      scenario: "explicitly zero all thresholds and the only master",
      entry: accountEntry(),
      options: { thresholds: { ...zeroThresholds, masterWeight: 0 } },
    },
    {
      scenario: "lower high to zero and remove the last signer with the master disabled",
      entry: accountEntry({
        thresholds: { ...zeroThresholds, masterWeight: 0, high: 5 },
        signers: [holder],
      }),
      options: { thresholds: { high: 0 }, signers: [removeHolder] },
    },
    {
      scenario: "remove all signer weight in one target",
      entry: accountEntry({ ...masterOnly, signers: [holder] }),
      options: { thresholds: { masterWeight: 0 }, signers: [removeHolder] },
    },
    {
      scenario: "accept an already locked account as converged",
      entry: locked,
      options: { thresholds: { masterWeight: 0 } },
    },
    {
      scenario: "propose a self-repair on an already locked account",
      entry: locked,
      options: { thresholds: { masterWeight: 1 } },
    },
  ])("refuses to $scenario", async ({ entry, options }) => {
    const manifest = optionsManifest(options);
    const before = structuredClone({ entry, manifest });
    const { report, step } = await reconcileAdminOptions(manifest, entry);
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("none");
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SIGNER_LOCKOUT_RISK", severity: "error" }),
    );
    expect({ entry, manifest }).toEqual(before);
  });

  it("keeps a positive master at zero thresholds converged", async () => {
    const { step } = await reconcileAdminOptions(
      optionsManifest({ thresholds: zeroThresholds }),
      masterOnly,
    );
    expect(step.status).toBe("present");
    expect(step.action.kind).toBe("none");
  });

  it("counts an unlisted co-signer when disabling the master at zero thresholds", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ thresholds: { masterWeight: 0 } }),
      accountEntry({ ...masterOnly, signers: [holder] }),
    );
    expect(step.action.kind).toBe("update");
    expect(report.diagnostics.map((d) => d.code)).toContain("UNLISTED_SIGNER_PRESENT");
  });

  it("reports a non-Ed25519-only replacement even at zero thresholds", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        thresholds: { masterWeight: 0 },
        signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 1 }],
      }),
      masterOnly,
    );
    expect(step.action.kind).toBe("update");
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "NON_ED25519_AUTHORIZATION_REQUIRED", severity: "info" }),
    );
  });

  it("defers a master change when the replacement signer cannot be resolved", async () => {
    const manifest = {
      ...optionsManifest(
        {
          thresholds: { masterWeight: 0 },
          signers: [{ type: "account", alias: "replacement", weight: 1 }],
        },
        [{ alias: "replacement", source: "derived" }],
      ),
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    };
    const { step } = await reconcileAdminOptions(manifest, masterOnly);
    expect(step.status).toBe("unknown");
    expect(step.action.kind).toBe("none");
    expect(step.reasons.join(" ")).toContain("replacement");
  });

  it("blocks threshold targets above the reachable signer weight", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ thresholds: { high: 5 } }),
      accountEntry(),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("none");
    const diagnostic = report.diagnostics.find((d) => d.code === "SIGNER_LOCKOUT_RISK");
    expect(diagnostic?.severity).toBe("error");
    expect(diagnostic?.message).toContain("would lock the account");
    expect(step.reasons.join(" ")).toContain("require weight 5");
  });

  it("allows threshold targets reachable after declared signer additions", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        thresholds: { high: 5 },
        signers: [{ type: "account", alias: "holder", weight: 4 }],
      }),
      accountEntry(),
    );
    // master 1 + holder 4 = 5 reaches the target: drifted with an update.
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("update");
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(false);
  });

  it.each([
    { start: 19, weight: 0, action: "update" },
    { start: 20, weight: 0, action: "none" },
    { start: 20, weight: 2, action: "update" },
  ])("checks capacity after each operation with $start signers and existing target weight $weight", async ({
    start, weight, action,
  }) => {
    const signers = SIGNER_PKS.slice(0, start).map((key) => ({ type: "ed25519" as const, key, weight: 1 }));
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        signers: [
          { type: "ed25519PublicKey", publicKey: SIGNER_PKS[0], weight },
          ...(weight === 0 ? [{ type: "account", alias: "holder", weight: 1 }] : []),
        ],
      }),
      accountEntry({ signers }),
    );
    expect(step.action.kind).toBe(action);
    const diagnostic = report.diagnostics.find((d) => d.code === "SIGNER_LOCKOUT_RISK");
    if (action === "none") expect(diagnostic?.message).toContain("21");
    else expect(diagnostic).toBeUndefined();
  });

  it("blocks additions that would exceed the 20-signer protocol cap", async () => {
    const observedSigners = SIGNER_PKS.slice(0, 20).map((key) => ({
      type: "ed25519" as const,
      key,
      weight: 1,
    }));
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ signers: [{ type: "account", alias: "holder", weight: 1 }] }),
      accountEntry({ signers: observedSigners }),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("none");
    const diagnostic = report.diagnostics.find((d) => d.code === "SIGNER_LOCKOUT_RISK");
    expect(diagnostic?.message).toContain("exceeds the Stellar protocol maximum of 20");
  });

  it("normalizes hash signer identities in the resulting set (no false cap overflow)", async () => {
    // Known StrKey vector for sha256Hash("aa...a") (see reconciler.test.ts).
    const SHA256_STRKEY = "XCVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKV6IF";
    const observedSigners = [
      ...SIGNER_PKS.slice(0, 19).map((key) => ({ type: "ed25519" as const, key, weight: 1 })),
      { type: "sha256Hash" as const, key: SHA256_STRKEY, weight: 1 },
    ];
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 2 }],
      }),
      accountEntry({ signers: observedSigners }),
    );
    // Without StrKey→hex normalization the same signer would count twice
    // (20 observed + 1 declared = 21) and falsely trip the cap guard.
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("update");
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(false);
  });

  it("still proposes weight-0 signer removals as updates", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({ signers: [{ type: "account", alias: "holder", weight: 0 }] }),
      accountEntry({
        signers: [{ type: "ed25519", key: PK_HOLDER, weight: 3 }],
      }),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("update");
    expect(step.reasons.join(" ")).toContain("expected removed");
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(false);
  });
});

describe("non-ed25519 signer reachability (protocol semantics, ADR-0010 D4 review)", () => {
  // Official semantics: every signer type contributes its weight when its
  // authorization is present (ed25519 signature, preAuthTx transaction-hash
  // signature, hashX preimage, signedPayload approval). Reseed in-process
  // signing can only produce ed25519 signatures, so targets reachable only
  // via non-ed25519 signers are protocol-valid but not Reseed-executable:
  // info diagnostic, no lockout error. Targets unreachable even counting
  // every signer type remain fail-closed lockout errors.
  const SIGNED_PAYLOAD =
    "PDCXGR75VMRZBKBQ44J6W7KWYTQ2OD2JHH2QZ3OACCYXUJFCFL7PIAAAAACWQZLMNRXQAAAA2D3Q";

  const cases: readonly { readonly label: string; readonly signer: Obj }[] = [
    { label: "sha256Hash", signer: { type: "sha256Hash", hashHex: "a".repeat(64), weight: 5 } },
    { label: "preAuthTx", signer: { type: "preAuthTx", hashHex: "b".repeat(64), weight: 5 } },
    { label: "signedPayload", signer: { type: "signedPayload", payloadStrKey: SIGNED_PAYLOAD, weight: 5 } },
  ];

  for (const { label, signer } of cases) {
    it(`treats a ${label}-only reachable target as protocol-valid with an info diagnostic`, async () => {
      const { report, step } = await reconcileAdminOptions(
        optionsManifest({
          thresholds: { masterWeight: 0, high: 5 },
          signers: [signer],
        }),
        accountEntry(),
      );
      expect(step.status).toBe("drifted");
      expect(step.action.kind).toBe("update");
      expect(
        report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
      ).toBe(false);
      const diagnostic = report.diagnostics.find(
        (d) => d.code === "NON_ED25519_AUTHORIZATION_REQUIRED",
      );
      expect(diagnostic?.severity).toBe("info");
      expect(diagnostic?.message).toContain("non-ed25519");
    });
  }

  it("treats mixed ed25519 + hash reachability as protocol-valid with the info diagnostic", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        thresholds: { masterWeight: 0, high: 5 },
        signers: [
          { type: "account", alias: "holder", weight: 2 },
          { type: "sha256Hash", hashHex: "a".repeat(64), weight: 3 },
        ],
      }),
      accountEntry(),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("update");
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(false);
    expect(
      report.diagnostics.some((d) => d.code === "NON_ED25519_AUTHORIZATION_REQUIRED"),
    ).toBe(true);
  });

  it("still fails closed when even all signer types cannot reach the threshold", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        thresholds: { masterWeight: 0, high: 5 },
        signers: [{ type: "sha256Hash", hashHex: "a".repeat(64), weight: 2 }],
      }),
      accountEntry(),
    );
    expect(step.status).toBe("drifted");
    expect(step.action.kind).toBe("none");
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(true);
    expect(
      report.diagnostics.some((d) => d.code === "NON_ED25519_AUTHORIZATION_REQUIRED"),
    ).toBe(false);
  });

  it("emits no non-ed25519 diagnostic when ed25519 weight alone reaches the target", async () => {
    const { report, step } = await reconcileAdminOptions(
      optionsManifest({
        thresholds: { masterWeight: 0, high: 2 },
        signers: [{ type: "account", alias: "holder", weight: 2 }],
      }),
      accountEntry(),
    );
    expect(step.action.kind).toBe("update");
    expect(
      report.diagnostics.some((d) => d.code === "NON_ED25519_AUTHORIZATION_REQUIRED"),
    ).toBe(false);
    expect(
      report.diagnostics.some((d) => d.code === "SIGNER_LOCKOUT_RISK"),
    ).toBe(false);
  });
});
