import { deriveAccountPublicKey, getExpectedPassphrase, type DecodedAccountEntry } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  PlanBuildError,
  reconcileExecutionPlan,
  scheduleExecutionWaves,
  validateAndBuildExecutionPlan,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const PK_SENDER = deriveAccountPublicKey({
  rootSeed: "reseed-path-plan-test-seed",
  network: "testnet",
  alias: "path-sender",
}).publicKey;
const PK_RECEIVER = deriveAccountPublicKey({
  rootSeed: "reseed-path-plan-test-seed",
  network: "testnet",
  alias: "path-receiver",
}).publicKey;

type Obj = Record<string, unknown>;

function accountEntry(accountId: string): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "100000000",
    sequence: "10",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
    signers: [],
  };
}

function fakeReader(): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function baseManifest(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "sender", source: "external", publicKey: PK_SENDER },
      { alias: "receiver", source: "external", publicKey: PK_RECEIVER },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "sender" }],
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

describe("path payment planning (ADR-0011 T2)", () => {
  it("emits path-payment:<index> steps depending on accounts, assets, and trustlines", () => {
    const manifest = baseManifest({
      trustlines: [{ account: "receiver", asset: "usdc" }],
      pathPayments: [
        strictSend(),
        {
          type: "strictReceive",
          from: "sender",
          to: "receiver",
          sendAsset: "native",
          sendMax: "20",
          destAsset: "usdc",
          destAmount: "5",
        },
      ],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const second = validateAndBuildExecutionPlan(manifest);
    expect(second.steps).toEqual(plan.steps);

    const pathSteps = plan.steps.filter((step) => step.kind === "pathPayment");
    expect(pathSteps.map((step) => step.id)).toEqual(["path-payment:0", "path-payment:1"]);
    expect(pathSteps[0]?.dependsOn).toEqual([
      "account:receiver",
      "account:sender",
      "asset:usdc",
      "trustline:0",
    ]);
    const trustlineWave = plan.steps.find((step) => step.id === "trustline:0")?.wave ?? -1;
    expect(pathSteps[0]?.wave).toBeGreaterThan(trustlineWave);
  });

  it("exempts the issuer from its own trustline prerequisite", () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        // Sender IS the issuer of the send asset; dest asset is native.
        pathPayments: [strictSend({ sendAsset: "usdc", destAsset: "native" })],
      }),
    );
    const step = plan.steps.find((candidate) => candidate.kind === "pathPayment");
    expect(step?.dependsOn).toEqual([
      "account:receiver",
      "account:sender",
      "asset:usdc",
    ]);
  });

  it("rejects non-issuer senders/recipients without active trustlines", () => {
    expect(() => validateAndBuildExecutionPlan(baseManifest({ pathPayments: [strictSend()] }))).toThrow(
      PlanBuildError,
    );
    try {
      validateAndBuildExecutionPlan(baseManifest({ pathPayments: [strictSend()] }));
    } catch (error) {
      const diagnostics = (error as PlanBuildError).diagnostics;
      expect(diagnostics[0]?.code).toBe("PLAN_MISSING_DEPENDENCY");
      expect(diagnostics[0]?.path).toBe("pathPayments[0].to");
      expect(diagnostics[0]?.message).toContain("Non-issuer path payment recipient");
    }
  });
});

describe("path payment reconciliation (ADR-0011 D3)", () => {
  it("always classifies as unknown with no action and the payment-family diagnostic", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlines: [{ account: "receiver", asset: "usdc" }],
        pathPayments: [strictSend()],
      }),
    );
    const report = await reconcileExecutionPlan(plan, fakeReader());
    const step = report.steps.find((candidate) => candidate.step.id === "path-payment:0");
    expect(step?.status).toBe("unknown");
    expect(step?.action.kind).toBe("none");
    expect(step?.resolvedTargetAddress).toBe(PK_RECEIVER);
    expect(step?.reasons.join(" ")).toContain("cannot be inferred");
    expect(
      report.diagnostics.some(
        (d) => d.code === "PAYMENT_UNVERIFIABLE" && d.path === "pathPayments[0]",
      ),
    ).toBe(true);
    // Never present/missing from balances alone.
    expect(
      report.steps
        .filter((candidate) => candidate.step.kind === "pathPayment")
        .every((candidate) => candidate.status === "unknown"),
    ).toBe(true);
  });
});

describe("path payment scheduling (ADR-0011 D3)", () => {
  const basePolicy = {
    deliberatePaymentReauthorization: false,
    authorizedUnmatchedPaymentHistories: [],
  } as const;

  it("blocks without allowPayments and executes with it", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlines: [{ account: "receiver", asset: "usdc" }],
        pathPayments: [strictSend()],
      }),
    );
    const report = await reconcileExecutionPlan(plan, fakeReader());

    const blocked = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: report.steps },
      policy: { ...basePolicy, allowPayments: false },
    });
    const blockedDecision = blocked.decisions.find((d) => d.stepId === "path-payment:0");
    expect(blockedDecision?.disposition).toBe("blocked");
    expect(blockedDecision?.blockReason).toBe("EXECUTOR_PAYMENT_OPT_IN_REQUIRED");

    const allowed = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: report.steps },
      policy: { ...basePolicy, allowPayments: true },
    });
    expect(
      allowed.decisions.find((d) => d.stepId === "path-payment:0")?.disposition,
    ).toBe("execute");
  });
});
