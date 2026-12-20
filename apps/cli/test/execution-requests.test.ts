import {
  InvalidInputError,
  buildCreateAccountTransaction,
  buildPaymentTransaction,
  deriveAccountPublicKey,
  type RpcSourceAccountProvider,
  type SetOptionsSignerInput,
  type SupportedNetwork,
} from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import {
  derivePaymentIdentitiesForManifest,
  validateAndBuildExecutionPlan,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type ManifestAccountOptions,
  type ManifestPayment,
  type ManifestSacDeclaration,
  type ManifestTrustline,
  type PaymentIdentity,
  type PaymentIdentityInput,
  type PaymentPlanStep,
  type ReconciledPlanStep,
} from "@reseed-labs/core";
import {
  ExecutionRequestMappingError,
  mapExecutionStepToRequests,
  mapExecutionStepsToRequests,
  validateMappedSigner,
  type ExecutionRequestMappingContext,
} from "../src/execution-requests.js";
import { mapFlagListToMask } from "../src/seed-helpers.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-execution-requests-seed-do-not-use-in-prod";
const TEST_ONLY_FAKE_SECRET = `S${"A".repeat(55)}`;
// Test-only ephemeral signed payload strkey (payload="hello", never funded).
const TEST_ONLY_SIGNED_PAYLOAD =
  "PDCXGR75VMRZBKBQ44J6W7KWYTQ2OD2JHH2QZ3OACCYXUJFCFL7PIAAAAACWQZLMNRXQAAAA2D3Q";

const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "alice",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "bob",
}).publicKey;
const PK_C = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "carol",
}).publicKey;
const PK_D = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "dave",
}).publicKey;

interface PlanOverrides {
  readonly options?: ManifestAccountOptions;
  readonly trustlines?: readonly ManifestTrustline[];
  readonly sacs?: readonly ManifestSacDeclaration[];
  readonly payments?: readonly ManifestPayment[];
}

function buildPlan(overrides: PlanOverrides = {}): ExecutionPlan {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "alice", source: "external", publicKey: PK_A },
      {
        alias: "bob",
        source: "external",
        publicKey: PK_B,
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
      },
      {
        alias: "carol",
        source: "external",
        publicKey: PK_C,
        options: overrides.options ?? { homeDomain: "reseed.local" },
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: overrides.trustlines ?? [{ account: "bob", asset: "usdc", limit: "1000" }],
    sacs: overrides.sacs ?? [{ asset: "native", source: "alice" }],
    payments: overrides.payments ?? [
      { from: "bob", to: "carol", asset: "native", amount: "5" },
    ],
  });
}

function buildSequencePlan(
  overrides: {
    readonly carolOptions?: ManifestAccountOptions;
    readonly carolTrustline?: boolean;
  } = {},
): ExecutionPlan {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "alice", source: "external", publicKey: PK_A },
      {
        alias: "bob",
        source: "external",
        publicKey: PK_B,
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
      },
      {
        alias: "carol",
        source: "external",
        publicKey: PK_C,
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
        ...(overrides.carolOptions !== undefined ? { options: overrides.carolOptions } : {}),
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: overrides.carolTrustline ? [{ account: "carol", asset: "usdc" }] : [],
    sacs: [{ asset: "native", source: "alice" }],
    payments: [],
  });
}

function getStep(plan: ExecutionPlan, stepId: string): ExecutionPlanStep {
  const step = plan.stepById[stepId];
  if (step === undefined) {
    throw new Error(`Test plan is missing step "${stepId}".`);
  }
  return step;
}

function reconciled(
  step: ExecutionPlanStep,
  status: ReconciledPlanStep["status"],
  actionKind: ReconciledPlanStep["action"]["kind"],
): ReconciledPlanStep {
  return {
    step,
    status,
    action: {
      kind: actionKind,
      stepId: step.id,
      stepKind: step.kind,
      path: step.path,
      description: "test action",
    },
    reasons: [],
  };
}

const TEST_ADDRESSES: ReadonlyMap<string, string> = new Map([
  ["alice", PK_A],
  ["bob", PK_B],
  ["carol", PK_C],
]);

const TEST_SEQUENCES: ReadonlyMap<string, string> = new Map([
  [PK_A, "10"],
  [PK_B, "20"],
  [PK_C, "30"],
]);

function paymentIdentityMapFor(
  inputs: readonly PaymentIdentityInput[],
): ReadonlyMap<string, PaymentIdentity> {
  const identities = derivePaymentIdentitiesForManifest(inputs);
  return new Map(identities.map((identity, index) => [`payment:${String(index)}`, identity]));
}

const DEFAULT_PAYMENT_IDENTITY_INPUT: PaymentIdentityInput = {
  network: "testnet",
  sourceAccount: PK_B,
  destinationAccount: PK_C,
  asset: { kind: "native" },
  amount: "5",
};

function baseContext(
  overrides: Partial<ExecutionRequestMappingContext> = {},
): ExecutionRequestMappingContext {
  return {
    network: "testnet",
    addresses: TEST_ADDRESSES,
    sourceAccountSequences: TEST_SEQUENCES,
    allowPayments: true,
    paymentIdentities: paymentIdentityMapFor([DEFAULT_PAYMENT_IDENTITY_INPUT]),
    fallbackSacSourceAlias: "alice",
    ...overrides,
  };
}

function resolveTestAddress(addresses: ReadonlyMap<string, string>, alias: string): string {
  const publicKey = addresses.get(alias);
  if (publicKey === undefined) {
    throw new Error("Test address map is missing an alias.");
  }
  return publicKey;
}

/**
 * Trusted complete identity set for a plan, derived exactly as the mapper
 * derives it: payment steps in declaration order, resolved public keys,
 * canonical asset, alias anchor when present.
 */
function paymentIdentitiesForPlan(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string> = TEST_ADDRESSES,
): ReadonlyMap<string, PaymentIdentity> {
  const paymentSteps = plan.steps
    .filter((step): step is PaymentPlanStep => step.kind === "payment")
    .sort((a, b) => a.declarationIndex - b.declarationIndex);
  const inputs: PaymentIdentityInput[] = paymentSteps.map((step) => {
    return {
      network: plan.network,
      ...(step.payment.alias !== undefined ? { paymentAlias: step.payment.alias } : {}),
      sourceAccount: resolveTestAddress(addresses, step.payment.from),
      destinationAccount: resolveTestAddress(addresses, step.payment.to),
      asset:
        step.payment.resolvedAsset.kind === "native"
          ? { kind: "native" as const }
          : {
              kind: "issued" as const,
              code: step.payment.resolvedAsset.asset.code,
              issuer: resolveTestAddress(addresses, step.payment.resolvedAsset.asset.issuer),
            },
      amount: step.payment.amount,
    };
  });
  const identities = derivePaymentIdentitiesForManifest(inputs);
  return new Map(paymentSteps.map((step, index) => [step.id, identities[index] as PaymentIdentity]));
}

function paymentContext(
  plan: ExecutionPlan,
  overrides: Partial<ExecutionRequestMappingContext> = {},
): ExecutionRequestMappingContext {
  return {
    ...baseContext(),
    plan,
    paymentIdentities: paymentIdentitiesForPlan(plan),
    ...overrides,
  };
}

const INVALID_CHECKSUM_G = `G${"A".repeat(55)}`;

/** Valid singleton identity for the default payment shape, with overrides. */
function baseIdentity(overrides: Partial<PaymentIdentityInput> = {}): PaymentIdentity {
  return derivePaymentIdentitiesForManifest([
    { ...DEFAULT_PAYMENT_IDENTITY_INPUT, ...overrides },
  ])[0] as PaymentIdentity;
}

function expectErrorCode(
  result: ReturnType<typeof mapExecutionStepToRequests>,
  code: string,
): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error).toBeInstanceOf(ExecutionRequestMappingError);
    expect(result.error.code).toBe(code);
    expect(result.error.message.length).toBeGreaterThan(0);
    expect(result.error.message).not.toContain(TEST_ONLY_ROOT_SEED);
  }
}

describe("execution request mapping", () => {
  it("maps createAccount deterministically with snapshot source and no operation source", () => {
    const plan = buildPlan();
    const input = reconciled(getStep(plan, "account:bob"), "missing", "create");

    const first = mapExecutionStepToRequests(input, baseContext());
    const second = mapExecutionStepToRequests(input, baseContext());
    expect(second).toEqual(first);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    expect(first.requests).toHaveLength(1);
    const request = first.requests[0];
    expect(request?.kind).toBe("createAccount");
    if (request?.kind !== "createAccount") return;
    expect(request.request).toEqual({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_A, sequence: "10" },
      destination: PK_B,
      startingBalance: "10",
    });
    expect("operationSource" in request.request).toBe(false);
    expect(JSON.stringify(first)).not.toContain("transactionXdr");
    expect(JSON.stringify(first)).not.toContain(TEST_ONLY_ROOT_SEED);
  });

  it("rejects Friendbot fund actions and inconsistent create actions", () => {
    const plan = buildPlan();
    const bob = getStep(plan, "account:bob");

    expectErrorCode(
      mapExecutionStepToRequests(reconciled(bob, "missing", "fund"), baseContext()),
      "UNSUPPORTED_ACTION",
    );
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(bob, "missing", "update"), baseContext()),
      "INCONSISTENT_ACTION",
    );
  });

  it("maps setOptions fields to a single convergence request (ADR-0010 D5)", () => {
    const plan = buildPlan({
      options: {
        homeDomain: "reseed.local",
        setFlags: ["required"],
        thresholds: { masterWeight: 2, low: 1, medium: 2, high: 3 },
      },
    });
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
      baseContext(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    expect(request?.kind).toBe("setOptionsConvergence");
    if (request?.kind !== "setOptionsConvergence") return;
    expect(request.request.sourceAccount).toEqual({
      kind: "snapshot",
      accountId: PK_C,
      sequence: "30",
    });
    expect(request.request.accountId).toBe(PK_C);
    expect(request.request.options).toEqual({
      homeDomain: "reseed.local",
      setFlags: ["required"],
      thresholds: { masterWeight: 2, low: 1, medium: 2, high: 3 },
    });
  });

  it("resolves inflationDest through the address map", () => {
    const plan = buildPlan({ options: { inflationDest: "alice" } });
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
      baseContext(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    if (request?.kind !== "setOptionsConvergence") {
      throw new Error("Expected setOptionsConvergence request.");
    }
    // The alias is validated/resolved at map time; the differential planner
    // resolves it to PK_A again at prepare time via the address map.
    expect(request.request.options.inflationDest).toBe("alice");
  });

  it("accepts trustlineFlags missing+none at the whitelist but still fails closed at mapping", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "alice", source: "external", publicKey: PK_A },
        { alias: "bob", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
      trustlineFlags: [
        { issuer: "alice", trustor: "bob", asset: "usdc", flags: { authorized: true } },
      ],
    });
    const step = getStep(plan, "trustline-flags:0");
    // Reconciler emits missing+none when the trustline is absent and no
    // creation step is planned; the whitelist accepts the pair, mapping
    // still fails closed (NOT_EXECUTABLE) until the T1 wiring child.
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(step, "missing", "none"), baseContext()),
      "NOT_EXECUTABLE",
    );
    // And drifted+none remains rejected as inconsistent.
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(step, "drifted", "none"), baseContext()),
      "INCONSISTENT_ACTION",
    );
  });

  it("maps multiple signers to one convergence request with a single sequence allocation", () => {
    const plan = buildPlan({
      options: {
        homeDomain: "reseed.local",
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "sha256Hash", hashHex: "a".repeat(64), weight: 2 },
          { type: "signedPayload", payloadStrKey: TEST_ONLY_SIGNED_PAYLOAD, weight: 3 },
        ],
      },
    });
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
      baseContext({ feeStroops: "200", timeoutSeconds: 600 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // ADR-0010 D5: one atomic convergence request (never per-signer txs);
    // exactly one snapshot sequence is consumed.
    expect(result.requests).toHaveLength(1);
    const entry = result.requests[0];
    if (entry?.kind !== "setOptionsConvergence") {
      throw new Error("Expected setOptionsConvergence request.");
    }
    expect(entry.request.sourceAccount).toEqual({
      kind: "snapshot",
      accountId: PK_C,
      sequence: "30",
    });
    expect(entry.request.feeStroops).toBe("200");
    expect(entry.request.timeoutSeconds).toBe(600);
    expect(entry.requiresSequentialSourceFetch).toBeUndefined();
    expect(entry.request.options.homeDomain).toBe("reseed.local");
    expect(entry.request.options.signers).toHaveLength(3);
  });

  it("maps RPC-sourced convergence steps as one request without calling the provider", () => {
    const plan = buildPlan({
      options: {
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
        ],
      },
    });
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const rpcProvider: RpcSourceAccountProvider = {
      config: { name: "testnet" },
      getAccountSummary,
    };

    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
      { network: "testnet", addresses: TEST_ADDRESSES, rpcSourceAccountProvider: rpcProvider },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.requests).toHaveLength(1);
    const entry = result.requests[0] as (typeof result.requests)[number];
    expect(entry.requiresSequentialSourceFetch).toBeUndefined();
    expect(entry.request.sourceAccount).toEqual({
      kind: "rpc",
      accountId: PK_C,
      rpcClient: rpcProvider,
    });
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("rejects unresolved signers, empty options, and overlapping flags", () => {
    const plan = buildPlan();
    const carolOptions = getStep(plan, "account-options:carol");
    if (carolOptions.kind !== "accountOptions") {
      throw new Error("Expected accountOptions step.");
    }

    const ghostSigner: ExecutionPlanStep = {
      ...carolOptions,
      options: { signers: [{ type: "account", alias: "ghost", weight: 1 }] },
    };
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(ghostSigner, "drifted", "update"), baseContext()),
      "SIGNER_ADDRESS_UNAVAILABLE",
    );

    const empty: ExecutionPlanStep = { ...carolOptions, options: {} };
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(empty, "drifted", "update"), baseContext()),
      "EMPTY_SET_OPTIONS",
    );

    const overlapping: ExecutionPlanStep = {
      ...carolOptions,
      options: { setFlags: ["required"], clearFlags: ["required"] },
    };
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(overlapping, "drifted", "update"), baseContext()),
      "OVERLAPPING_FLAGS",
    );
  });

  it("maps changeTrust for establishment and zero-limit removal", () => {
    const establishPlan = buildPlan();
    const established = mapExecutionStepToRequests(
      reconciled(getStep(establishPlan, "trustline:0"), "missing", "establishTrustline"),
      baseContext(),
    );
    expect(established.ok).toBe(true);
    if (established.ok) {
      const request = established.requests[0];
      if (request?.kind !== "changeTrust") {
        throw new Error("Expected changeTrust request.");
      }
      expect(request.request.sourceAccount).toEqual({
        kind: "snapshot",
        accountId: PK_B,
        sequence: "20",
      });
      expect(request.request.asset).toEqual({ type: "issued", code: "USDC", issuer: PK_A });
      expect(request.request.limit).toBe("1000");
    }

    const removalPlan = buildPlan({ trustlines: [{ account: "bob", asset: "usdc", limit: "0" }] });
    const removal = mapExecutionStepToRequests(
      reconciled(getStep(removalPlan, "trustline:0"), "drifted", "establishTrustline"),
      baseContext(),
    );
    expect(removal.ok).toBe(true);
    if (removal.ok) {
      const request = removal.requests[0];
      if (request?.kind !== "changeTrust") {
        throw new Error("Expected changeTrust request.");
      }
      expect(request.request.limit).toBe("0");
    }
  });

  it("rejects changeTrust when the issuer address is unavailable", () => {
    const plan = buildPlan();
    const addresses = new Map([
      ["bob", PK_B],
      ["carol", PK_C],
    ]);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "trustline:0"), "missing", "establishTrustline"),
        baseContext({ addresses }),
      ),
      "ADDRESS_UNAVAILABLE",
    );
  });

  it("maps native and issued SAC deployments", () => {
    const nativePlan = buildPlan();
    const native = mapExecutionStepToRequests(
      reconciled(getStep(nativePlan, "sac:0"), "missing", "deploySac"),
      baseContext(),
    );
    expect(native.ok).toBe(true);
    if (native.ok) {
      const request = native.requests[0];
      if (request?.kind !== "deploySac") {
        throw new Error("Expected deploySac request.");
      }
      expect(request.request.asset).toEqual({ type: "native" });
      expect(request.request.sourceAccount).toEqual({
        kind: "snapshot",
        accountId: PK_A,
        sequence: "10",
      });
    }

    const issuedPlan = buildPlan({ sacs: [{ asset: "usdc", source: "bob" }] });
    const issued = mapExecutionStepToRequests(
      reconciled(getStep(issuedPlan, "sac:0"), "missing", "deploySac"),
      baseContext(),
    );
    expect(issued.ok).toBe(true);
    if (issued.ok) {
      const request = issued.requests[0];
      if (request?.kind !== "deploySac") {
        throw new Error("Expected deploySac request.");
      }
      expect(request.request.asset).toEqual({ type: "issued", code: "USDC", issuer: PK_A });
      expect(request.request.sourceAccount).toEqual({
        kind: "snapshot",
        accountId: PK_B,
        sequence: "20",
      });
    }
  });

  it("uses the fallback SAC source only when the declaration omits source", () => {
    const plan = buildPlan({ sacs: [{ asset: "native" }] });
    const withFallback = mapExecutionStepToRequests(
      reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      baseContext({ fallbackSacSourceAlias: "bob" }),
    );
    expect(withFallback.ok).toBe(true);
    if (withFallback.ok) {
      const request = withFallback.requests[0];
      if (request?.kind !== "deploySac") {
        throw new Error("Expected deploySac request.");
      }
      expect(request.request.sourceAccount).toEqual({
        kind: "snapshot",
        accountId: PK_B,
        sequence: "20",
      });
    }

    const noFallbackContext: ExecutionRequestMappingContext = {
      network: "testnet",
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: TEST_SEQUENCES,
    };
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
        noFallbackContext,
      ),
      "SAC_SOURCE_UNAVAILABLE",
    );
  });

  it("maps native payments only with explicit opt-in", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");

    const allowed = mapExecutionStepToRequests(
      payment,
      baseContext({ allowPayments: true, plan }),
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      const request = allowed.requests[0];
      if (request?.kind !== "payment") {
        throw new Error("Expected payment request.");
      }
      expect(request.allowPayments).toBe(true);
      expect(request.paymentIdentity.payloadFingerprint).toBe(
        derivePaymentIdentitiesForManifest([DEFAULT_PAYMENT_IDENTITY_INPUT])[0]
          ?.payloadFingerprint,
      );
      // A mapped request is not a submission: no transaction result fields exist.
      expect(JSON.stringify(allowed)).not.toMatch(/"txHash"|"submitted":true|"signed":true/);
      expect(request.request).toEqual({
        network: "testnet",
        sourceAccount: { kind: "snapshot", accountId: PK_B, sequence: "20" },
        destination: PK_C,
        asset: { type: "native" },
        amount: "5",
      });
    }

    expectErrorCode(
      mapExecutionStepToRequests(payment, baseContext({ allowPayments: false })),
      "PAYMENT_OPT_IN_REQUIRED",
    );
    const noOptInContext: ExecutionRequestMappingContext = {
      network: "testnet",
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: TEST_SEQUENCES,
    };
    expectErrorCode(
      mapExecutionStepToRequests(payment, noOptInContext),
      "PAYMENT_OPT_IN_REQUIRED",
    );
  });

  it("maps issued-asset payments with the resolved issuer", () => {
    const plan = buildPlan({
      trustlines: [
        { account: "bob", asset: "usdc" },
        { account: "carol", asset: "usdc" },
      ],
      payments: [{ from: "bob", to: "carol", asset: "usdc", amount: "7.5" }],
    });
    const issuedIdentityInput: PaymentIdentityInput = {
      network: "testnet",
      sourceAccount: PK_B,
      destinationAccount: PK_C,
      asset: { kind: "issued", code: "USDC", issuer: PK_A },
      amount: "7.5",
    };
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      baseContext({ plan, paymentIdentities: paymentIdentityMapFor([issuedIdentityInput]) }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    if (request?.kind !== "payment") {
      throw new Error("Expected payment request.");
    }
    expect(request.request.asset).toEqual({ type: "issued", code: "USDC", issuer: PK_A });
    expect(request.request.amount).toBe("7.5");
    expect(request.paymentIdentity.payloadFingerprint).toBe(
      derivePaymentIdentitiesForManifest([issuedIdentityInput])[0]?.payloadFingerprint,
    );
  });

  it("rejects invalid payment amounts", () => {
    const plan = buildPlan();
    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const zeroAmount: ExecutionPlanStep = {
      ...paymentStep,
      payment: { ...paymentStep.payment, amount: "0" },
    };
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(zeroAmount, "unknown", "none"), paymentContext(plan)),
      "INVALID_AMOUNT",
    );
  });

  it("requires a payment identity and rejects an identity whose fingerprint does not match the payload", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");

    const noIdentityContext: ExecutionRequestMappingContext = {
      network: "testnet",
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: TEST_SEQUENCES,
      allowPayments: true,
      plan,
    };
    expectErrorCode(
      mapExecutionStepToRequests(payment, noIdentityContext),
      "PAYMENT_IDENTITY_REQUIRED",
    );

    const mismatched = mapExecutionStepToRequests(
      payment,
      baseContext({
        plan,
        paymentIdentities: paymentIdentityMapFor([{ ...DEFAULT_PAYMENT_IDENTITY_INPUT, amount: "6" }]),
      }),
    );
    expectErrorCode(mismatched, "PAYMENT_IDENTITY_MISMATCH");
  });

  it("redacts secret-shaped canaries from mapping errors", () => {
    const plan = buildPlan();
    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const secretAmount: ExecutionPlanStep = {
      ...paymentStep,
      payment: { ...paymentStep.payment, amount: TEST_ONLY_FAKE_SECRET },
    };
    const result = mapExecutionStepToRequests(
      reconciled(secretAmount, "unknown", "none"),
      paymentContext(plan),
    );
    expectErrorCode(result, "INVALID_AMOUNT");
    expect(JSON.stringify(result)).not.toContain(TEST_ONLY_FAKE_SECRET);
    if (!result.ok) {
      expect(result.error.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    }
  });

  it("rejects derived asset steps, present steps, and unknown non-payment steps", () => {
    const plan = buildPlan();
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "asset:usdc"), "missing", "none"),
        baseContext(),
      ),
      "UNSUPPORTED_ACTION",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "trustline:0"), "present", "none"),
        baseContext(),
      ),
      "NOT_EXECUTABLE",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "trustline:0"), "unknown", "establishTrustline"),
        baseContext(),
      ),
      "NOT_EXECUTABLE",
    );
  });

  it("requires a source sequence snapshot or RPC provider, without calling the provider", () => {
    const plan = buildPlan();
    const bob = getStep(plan, "account:bob");

    const noSourceContext: ExecutionRequestMappingContext = {
      network: "testnet",
      addresses: baseContext().addresses,
    };
    expectErrorCode(
      mapExecutionStepToRequests(reconciled(bob, "missing", "create"), noSourceContext),
      "SOURCE_UNAVAILABLE",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(bob, "missing", "create"),
        baseContext({ sourceAccountSequences: new Map([[PK_A, "not-a-number"]]) }),
      ),
      "INVALID_INPUT",
    );

    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const rpcProvider: RpcSourceAccountProvider = {
      config: { name: "testnet" },
      getAccountSummary,
    };
    const withRpc = mapExecutionStepToRequests(reconciled(bob, "missing", "create"), {
      network: "testnet",
      addresses: TEST_ADDRESSES,
      rpcSourceAccountProvider: rpcProvider,
    });
    expect(withRpc.ok).toBe(true);
    if (withRpc.ok) {
      const request = withRpc.requests[0];
      if (request?.kind !== "createAccount") {
        throw new Error("Expected createAccount request.");
      }
      expect(request.request.sourceAccount).toEqual({
        kind: "rpc",
        accountId: PK_A,
        rpcClient: rpcProvider,
      });
    }
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("refuses mainnet networks before mapping", () => {
    const plan = buildPlan();
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account:bob"), "missing", "create"),
      baseContext({ network: "mainnet" as unknown as SupportedNetwork }),
    );
    expectErrorCode(result, "MAINNET_REFUSED");
  });

  it("maps batches in input order and collects typed errors without aborting the batch", () => {
    const plan = buildPlan();
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      ],
      baseContext({ allowPayments: false }),
    );
    // Fail-closed batch semantics: any failure means no partial request set.
    expect(batch.ok).toBe(false);
    expect("requests" in batch).toBe(false);
    if (!batch.ok) {
      expect(batch.errors).toHaveLength(1);
      expect(batch.errors[0]?.code).toBe("PAYMENT_OPT_IN_REQUIRED");
      expect(batch.errors[0]?.stepId).toBe("payment:0");
    }

    const complete = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      ],
      baseContext({ allowPayments: true, plan }),
    );
    expect(complete.ok).toBe(true);
    if (complete.ok) {
      expect(complete.requests.map((entry) => entry.kind)).toEqual([
        "createAccount",
        "payment",
      ]);
    }
  });

  it("passes fee and timeout options through deterministically", () => {
    const plan = buildPlan();
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account:bob"), "missing", "create"),
      baseContext({ feeStroops: "200", timeoutSeconds: 600 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    if (request?.kind !== "createAccount") {
      throw new Error("Expected createAccount request.");
    }
    expect(request.request.feeStroops).toBe("200");
    expect(request.request.timeoutSeconds).toBe(600);
  });

  // -------------------------------------------------------------------------
  // Second hardening pass: identity binding, batch sequencing, typed errors
  // -------------------------------------------------------------------------

  it("rejects a malformed identity even when its fingerprint is correct", () => {
    const plan = buildPlan();
    const valid = baseIdentity();
    const malformed = { ...valid, logicalIntentId: "not-a-hex-digest" };
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      baseContext({ plan, paymentIdentities: new Map([["payment:0", malformed]]) }),
    );
    expectErrorCode(result, "PAYMENT_IDENTITY_MISMATCH");
    if (!result.ok) {
      // Distinct shape message: removing shape validation falls through to
      // the generic canonical-mismatch message and fails this assertion.
      expect(result.error.message).toContain("malformed");
    }
  });

  it("rejects a wrong logical intent id", () => {
    const plan = buildPlan();
    const valid = baseIdentity();
    const wrongIntent = { ...valid, logicalIntentId: "f".repeat(64) };
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
        baseContext({ plan, paymentIdentities: new Map([["payment:0", wrongIntent]]) }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("rejects swapped occurrence ids for identical payments", () => {
    const plan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
      ],
    });
    const inputs = [
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
    ];
    const identities = derivePaymentIdentitiesForManifest(inputs);
    const swapped = new Map([
      ["payment:0", identities[1] as PaymentIdentity],
      ["payment:1", identities[0] as PaymentIdentity],
    ]);
    expect(identities[0]?.occurrenceId).not.toBe(identities[1]?.occurrenceId);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
        baseContext({ plan, paymentIdentities: swapped }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("rejects a renamed payment alias carrying the previous identity", () => {
    const plan = buildPlan({
      payments: [{ alias: "rent", from: "bob", to: "carol", asset: "native", amount: "5" }],
    });
    const renamedIdentity = derivePaymentIdentitiesForManifest([
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT, paymentAlias: "rent-renamed" },
    ])[0] as PaymentIdentity;
    const renamedResult = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      baseContext({ plan, paymentIdentities: new Map([["payment:0", renamedIdentity]]) }),
    );
    expectErrorCode(renamedResult, "PAYMENT_IDENTITY_MISMATCH");
    if (!renamedResult.ok) {
      // Distinct alias-anchor message: removing the independent alias check
      // falls through to the generic canonical-mismatch message.
      expect(renamedResult.error.message).toContain("alias anchor");
    }
  });

  it("rejects a changed payload carrying a stale identity", () => {
    const plan = buildPlan({
      payments: [{ from: "bob", to: "carol", asset: "native", amount: "6" }],
    });
    const staleIdentity = derivePaymentIdentitiesForManifest([
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT, amount: "5" },
    ])[0] as PaymentIdentity;
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
        baseContext({ plan, paymentIdentities: new Map([["payment:0", staleIdentity]]) }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("accepts intentionally identical payments when identities are correctly associated", () => {
    const plan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
      ],
    });
    const identities = derivePaymentIdentitiesForManifest([
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
    ]);
    const map = new Map([
      ["payment:0", identities[0] as PaymentIdentity],
      ["payment:1", identities[1] as PaymentIdentity],
    ]);
    for (const stepId of ["payment:0", "payment:1"]) {
      const result = mapExecutionStepToRequests(
        reconciled(getStep(plan, stepId), "unknown", "none"),
        baseContext({ plan, paymentIdentities: map }),
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        const request = result.requests[0];
        if (request?.kind !== "payment") {
          throw new Error("Expected payment request.");
        }
        expect(request.paymentIdentity.occurrenceId).toBe(map.get(stepId)?.occurrenceId);
      }
    }
  });

  it("rejects missing, extra, and duplicate identity entries", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");

    expectErrorCode(
      mapExecutionStepToRequests(
        payment,
        baseContext({ plan, paymentIdentities: new Map() }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        payment,
        baseContext({
          plan,
          paymentIdentities: new Map([
            ["payment:0", baseIdentity()],
            ["payment:99", baseIdentity({ amount: "9" })],
          ]),
        }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );

    const twoPaymentPlan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "9" },
      ],
    });
    const sharedIdentity = baseIdentity();
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(twoPaymentPlan, "payment:0"), "unknown", "none"),
        baseContext({
          plan: twoPaymentPlan,
          paymentIdentities: new Map([
            ["payment:0", sharedIdentity],
            ["payment:1", sharedIdentity],
          ]),
        }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("allocates progressing snapshot sequences for two steps sharing a source", () => {
    const plan = buildSequencePlan();
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      ],
      baseContext({ plan }),
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.requests.map((entry) => entry.request.sourceAccount)).toEqual([
      { kind: "snapshot", accountId: PK_A, sequence: "10" },
      { kind: "snapshot", accountId: PK_A, sequence: "11" },
    ]);
  });

  it("allocates progressing snapshot sequences for three steps sharing a source", () => {
    const plan = buildSequencePlan();
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "account:carol"), "missing", "create"),
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      ],
      baseContext({ plan }),
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const sequences = batch.requests.map((entry) => {
      const source = entry.request.sourceAccount;
      if (source.kind !== "snapshot") {
        throw new Error("Expected snapshot source.");
      }
      return source.sequence;
    });
    expect(sequences).toEqual(["10", "11", "12"]);
    expect(new Set(sequences).size).toBe(3);
  });

  it("continues sequence allocation after a convergence step from the same source", () => {
    const plan = buildSequencePlan({
      carolOptions: {
        signers: [
          { type: "ed25519PublicKey", publicKey: PK_A, weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_D, weight: 1 },
        ],
      },
      carolTrustline: true,
    });
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
        reconciled(getStep(plan, "trustline:0"), "missing", "establishTrustline"),
      ],
      baseContext({ plan }),
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    // ADR-0010 D5: the multi-signer step is ONE atomic transaction and
    // consumes exactly one sequence; the trustline takes the next.
    expect(batch.requests).toHaveLength(2);
    const sequences = batch.requests.map((entry) => {
      const source = entry.request.sourceAccount;
      if (source.kind !== "snapshot") {
        throw new Error("Expected snapshot source.");
      }
      expect(source.accountId).toBe(PK_C);
      return source.sequence;
    });
    expect(sequences).toEqual(["30", "31"]);
  });

  it("keeps sequence allocation independent across different sources", () => {
    const plan = buildPlan();
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      ],
      baseContext({ plan, allowPayments: true }),
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const byKind = new Map(batch.requests.map((entry) => [entry.kind, entry.request.sourceAccount]));
    expect(byKind.get("createAccount")).toEqual({
      kind: "snapshot",
      accountId: PK_A,
      sequence: "10",
    });
    expect(byKind.get("payment")).toEqual({
      kind: "snapshot",
      accountId: PK_B,
      sequence: "20",
    });
  });

  it("marks repeated RPC source requests for sequential fetching without calling the provider", () => {
    const plan = buildSequencePlan();
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const rpcProvider: RpcSourceAccountProvider = {
      config: { name: "testnet" },
      getAccountSummary,
    };
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      ],
      { network: "testnet", plan, addresses: TEST_ADDRESSES, rpcSourceAccountProvider: rpcProvider },
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.requests).toHaveLength(2);
    for (const entry of batch.requests) {
      expect(entry.request.sourceAccount.kind).toBe("rpc");
      expect(entry.requiresSequentialSourceFetch).toBe(true);
    }
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("returns typed errors for invalid resolved addresses without echoing them", () => {
    const plan = buildPlan();
    const create = reconciled(getStep(plan, "account:bob"), "missing", "create");
    const secretShaped = baseContext({
      addresses: new Map([
        ["alice", TEST_ONLY_FAKE_SECRET],
        ["bob", PK_B],
        ["carol", PK_C],
      ]),
    });
    const sourceResult = mapExecutionStepToRequests(create, secretShaped);
    expectErrorCode(sourceResult, "ADDRESS_INVALID");
    expect(JSON.stringify(sourceResult)).not.toContain(TEST_ONLY_FAKE_SECRET);

    const badDestination = mapExecutionStepToRequests(
      create,
      baseContext({
        addresses: new Map([
          ["alice", PK_A],
          ["bob", "not-a-public-key"],
          ["carol", PK_C],
        ]),
      }),
    );
    expectErrorCode(badDestination, "ADDRESS_INVALID");

    const issuedPlan = buildPlan({ sacs: [{ asset: "usdc", source: "bob" }] });
    const badIssuer = mapExecutionStepToRequests(
      reconciled(getStep(issuedPlan, "sac:0"), "missing", "deploySac"),
      baseContext({
        addresses: new Map([
          ["alice", "not-a-public-key"],
          ["bob", PK_B],
          ["carol", PK_C],
        ]),
      }),
    );
    expectErrorCode(badIssuer, "ADDRESS_INVALID");
  });

  it("collects multiple typed failures in one batch without throwing or returning requests", () => {
    const plan = buildPlan();
    const brokenAddresses = new Map([
      ["alice", "not-a-public-key"],
      ["bob", "also-not-a-key"],
      ["carol", PK_C],
    ]);
    expect(() =>
      mapExecutionStepsToRequests(
        [
          reconciled(getStep(plan, "account:bob"), "missing", "create"),
          reconciled(getStep(plan, "trustline:0"), "missing", "establishTrustline"),
        ],
        baseContext({ addresses: brokenAddresses }),
      ),
    ).not.toThrow();

    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "trustline:0"), "missing", "establishTrustline"),
      ],
      baseContext({ addresses: brokenAddresses }),
    );
    expect(batch.ok).toBe(false);
    if (!batch.ok) {
      expect(batch.errors).toHaveLength(2);
      expect(batch.errors.every((error) => error.code === "ADDRESS_INVALID")).toBe(true);
      expect(batch.errors.map((error) => error.stepId)).toEqual(["account:bob", "trustline:0"]);
    }
  });

  it("validates fee, timeout, thresholds, weights, home domain, flags, and signer hashes", () => {
    const plan = buildPlan();
    const create = reconciled(getStep(plan, "account:bob"), "missing", "create");
    expectErrorCode(
      mapExecutionStepToRequests(create, baseContext({ feeStroops: "50" })),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(create, baseContext({ feeStroops: "not-a-fee" })),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(create, baseContext({ timeoutSeconds: -1 })),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(create, baseContext({ timeoutSeconds: 40_000_000 })),
      "INVALID_INPUT",
    );

    const optionsStep = getStep(plan, "account-options:carol");
    if (optionsStep.kind !== "accountOptions") {
      throw new Error("Expected accountOptions step.");
    }
    const withOptions = (options: ManifestAccountOptions): ExecutionPlanStep => ({
      ...optionsStep,
      options,
    });

    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(withOptions({ thresholds: { masterWeight: 256 } }), "drifted", "update"),
        baseContext(),
      ),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(
          withOptions({ signers: [{ type: "ed25519PublicKey", publicKey: PK_A, weight: 256 }] }),
          "drifted",
          "update",
        ),
        baseContext(),
      ),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(withOptions({ homeDomain: "x".repeat(33) }), "drifted", "update"),
        baseContext(),
      ),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(
          withOptions({
            setFlags: ["bogus-flag"] as unknown as NonNullable<ManifestAccountOptions["setFlags"]>,
          }),
          "drifted",
          "update",
        ),
        baseContext(),
      ),
      "INVALID_INPUT",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(
          withOptions({
            signers: [{ type: "sha256Hash", hashHex: "not-a-hash", weight: 1 }],
          }),
          "drifted",
          "update",
        ),
        baseContext(),
      ),
      "INVALID_INPUT",
    );

    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    expectErrorCode(
      mapExecutionStepToRequests(create, {
        network: "testnet",
        addresses: TEST_ADDRESSES,
        sourceAccountSequences: TEST_SEQUENCES,
        rpcSourceAccountProvider: {
          config: { name: "futurenet" },
          getAccountSummary,
        },
      }),
      "INVALID_INPUT",
    );
  });

  it("applies symmetric status guards using reconciler-shaped combinations", () => {
    const plan = buildPlan();
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "account:bob"), "unknown", "none"),
        baseContext(),
      ),
      "NOT_EXECUTABLE",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "trustline:0"), "unknown", "none"),
        baseContext(),
      ),
      "NOT_EXECUTABLE",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "missing", "none"),
        baseContext({ plan, allowPayments: true }),
      ),
      "INCONSISTENT_ACTION",
    );
  });

  it("integrates mapped createAccount DTOs with the real unsigned builder", async () => {
    const plan = buildPlan();
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account:bob"), "missing", "create"),
      baseContext(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    if (request?.kind !== "createAccount") {
      throw new Error("Expected createAccount request.");
    }
    const built = await buildCreateAccountTransaction(request.request);
    expect(built.signed).toBe(false);
    expect(built.submitted).toBe(false);
    expect(built.sourceAccount).toBe(PK_A);
    expect(built.accountSequenceBefore).toBe("10");
    expect(built.transactionSequence).toBe("11");
  });

  it("rejects occurrence-only swaps and malformed versions for identical payments", () => {
    const plan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
      ],
    });
    const identities = derivePaymentIdentitiesForManifest([
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT },
    ]);
    const occurrenceSwapped = new Map<string, PaymentIdentity>([
      [
        "payment:0",
        {
          ...(identities[0] as PaymentIdentity),
          occurrenceId: (identities[1] as PaymentIdentity).occurrenceId,
        },
      ],
      [
        "payment:1",
        {
          ...(identities[1] as PaymentIdentity),
          occurrenceId: (identities[0] as PaymentIdentity).occurrenceId,
        },
      ],
    ]);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:1"), "unknown", "none"),
        paymentContext(plan, { paymentIdentities: occurrenceSwapped }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );

    const singlePlan = buildPlan();
    const badVersion = {
      ...baseIdentity(),
      version: 2,
    } as unknown as PaymentIdentity;
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(singlePlan, "payment:0"), "unknown", "none"),
        paymentContext(singlePlan, {
          paymentIdentities: new Map([["payment:0", badVersion]]),
        }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("returns typed errors instead of throwing for invalid payment addresses", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");

    const badSource = new Map(TEST_ADDRESSES);
    badSource.set("bob", TEST_ONLY_FAKE_SECRET);
    const sourceResult = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, { addresses: badSource }),
    );
    expectErrorCode(sourceResult, "ADDRESS_INVALID");
    expect(JSON.stringify(sourceResult)).not.toContain(TEST_ONLY_FAKE_SECRET);

    const badDestination = new Map(TEST_ADDRESSES);
    badDestination.set("carol", "not-a-stellar-public-key");
    const destinationResult = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, { addresses: badDestination }),
    );
    expectErrorCode(destinationResult, "ADDRESS_INVALID");
    if (!destinationResult.ok) {
      expect(destinationResult.error.message).not.toContain("not-a-stellar-public-key");
    }

    const issuedPlan = buildPlan({
      trustlines: [
        { account: "bob", asset: "usdc" },
        { account: "carol", asset: "usdc" },
      ],
      payments: [{ from: "bob", to: "carol", asset: "usdc", amount: "7.5" }],
    });
    const badIssuer = new Map(TEST_ADDRESSES);
    badIssuer.set("alice", INVALID_CHECKSUM_G);
    const issuerResult = mapExecutionStepToRequests(
      reconciled(getStep(issuedPlan, "payment:0"), "unknown", "none"),
      paymentContext(issuedPlan, { addresses: badIssuer }),
    );
    expectErrorCode(issuerResult, "ADDRESS_INVALID");
    expect(JSON.stringify(issuerResult)).not.toContain(INVALID_CHECKSUM_G);
  });

  it("converts identity derivation failures to a typed error", () => {
    const plan = buildPlan();
    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const emptyAliasStep: ExecutionPlanStep = {
      ...paymentStep,
      payment: { ...paymentStep.payment, alias: "" },
    };
    const brokenPlan: ExecutionPlan = {
      ...plan,
      steps: plan.steps.map((step) => (step.id === "payment:0" ? emptyAliasStep : step)),
      stepById: { ...plan.stepById, "payment:0": emptyAliasStep },
    };
    let result: ReturnType<typeof mapExecutionStepToRequests> | undefined;
    expect(() => {
      result = mapExecutionStepToRequests(
        reconciled(emptyAliasStep, "unknown", "none"),
        paymentContext(plan, { plan: brokenPlan }),
      );
    }).not.toThrow();
    expect(result).toBeDefined();
    if (result !== undefined) {
      expectErrorCode(result, "PAYMENT_IDENTITY_DERIVATION_FAILED");
    }
  });

  it("rejects a payment payload substituted under a plan step id", () => {
    const plan = buildPlan();
    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const substituted: ExecutionPlanStep = {
      ...paymentStep,
      payment: { ...paymentStep.payment, amount: "6" },
    };
    const substitutedIdentity = derivePaymentIdentitiesForManifest([
      { ...DEFAULT_PAYMENT_IDENTITY_INPUT, amount: "6" },
    ])[0] as PaymentIdentity;
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(substituted, "unknown", "none"),
        paymentContext(plan, {
          paymentIdentities: new Map([["payment:0", substitutedIdentity]]),
        }),
      ),
      "INCONSISTENT_ACTION",
    );
  });

  it("validates inflation destinations, signers, SAC sources, and asset codes", () => {
    const inflationPlan = buildPlan({ options: { inflationDest: "alice" } });
    const badInflation = new Map(TEST_ADDRESSES);
    badInflation.set("alice", INVALID_CHECKSUM_G);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(inflationPlan, "account-options:carol"), "drifted", "update"),
        baseContext({ addresses: badInflation }),
      ),
      "ADDRESS_INVALID",
    );

    const signerPlan = buildPlan({
      options: { signers: [{ type: "account", alias: "alice", weight: 1 }] },
    });
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(signerPlan, "account-options:carol"), "drifted", "update"),
        baseContext({ addresses: badInflation }),
      ),
      "SIGNER_ADDRESS_UNAVAILABLE",
    );

    const optionsStep = getStep(signerPlan, "account-options:carol");
    if (optionsStep.kind !== "accountOptions") {
      throw new Error("Expected accountOptions step.");
    }
    const directSigner: ExecutionPlanStep = {
      ...optionsStep,
      options: {
        signers: [{ type: "ed25519PublicKey", publicKey: INVALID_CHECKSUM_G, weight: 1 }],
      },
    };
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(directSigner, "drifted", "update"),
        baseContext(),
      ),
      "SIGNER_ADDRESS_UNAVAILABLE",
    );

    const sacPlan = buildPlan();
    const badSacSource = new Map(TEST_ADDRESSES);
    badSacSource.set("alice", INVALID_CHECKSUM_G);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(sacPlan, "sac:0"), "missing", "deploySac"),
        baseContext({ addresses: badSacSource }),
      ),
      "ADDRESS_INVALID",
    );

    const trustlineStep = getStep(sacPlan, "trustline:0");
    if (trustlineStep.kind !== "trustline") {
      throw new Error("Expected trustline step.");
    }
    const badCode: ExecutionPlanStep = {
      ...trustlineStep,
      trustline: {
        ...trustlineStep.trustline,
        resolvedAsset: { ...trustlineStep.trustline.resolvedAsset, code: "BAD CODE!" },
      },
    };
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(badCode, "missing", "establishTrustline"),
        baseContext(),
      ),
      "INVALID_INPUT",
    );
  });

  it("rejects unknown account creation and fabricated payment action combinations", () => {
    const plan = buildPlan();
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "account:bob"), "unknown", "create"),
        baseContext(),
      ),
      "NOT_EXECUTABLE",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "unknown", "payment"),
        paymentContext(plan),
      ),
      "INCONSISTENT_ACTION",
    );
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "payment:0"), "drifted", "none"),
        paymentContext(plan),
      ),
      "INCONSISTENT_ACTION",
    );

    // Actual reconciler combination: options on a not-yet-created account.
    const optionsResult = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "missing", "update"),
      baseContext(),
    );
    expect(optionsResult.ok).toBe(true);
  });

  it("stamps atomic:false and global application order, and freezes returned requests", () => {
    const plan = buildSequencePlan();
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "account:carol"), "missing", "create"),
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      ],
      baseContext({ plan }),
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.requests.map((entry) => entry.atomic)).toEqual([false, false, false]);
    expect(batch.requests.map((entry) => entry.applicationOrder)).toEqual([0, 1, 2]);
    expect(Object.isFrozen(batch.requests)).toBe(true);
    for (const entry of batch.requests) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.request)).toBe(true);
      expect(Object.isFrozen(entry.request.sourceAccount)).toBe(true);
    }
  });

  it("emits an isolated frozen payment identity copy", () => {
    const plan = buildPlan();
    const supplied = { ...baseIdentity() };
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      paymentContext(plan, { paymentIdentities: new Map([["payment:0", supplied]]) }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request = result.requests[0];
    if (request?.kind !== "payment") {
      throw new Error("Expected payment request.");
    }
    expect(Object.isFrozen(request.paymentIdentity)).toBe(true);
    supplied.payloadFingerprint = "0".repeat(64);
    expect(request.paymentIdentity.payloadFingerprint).toBe(baseIdentity().payloadFingerprint);
  });

  it("does not echo secret-shaped step ids, aliases, or flag names", () => {
    const plan = buildPlan();
    const bob = getStep(plan, "account:bob");
    const secretIdStep: ExecutionPlanStep = { ...bob, id: TEST_ONLY_FAKE_SECRET };
    const idResult = mapExecutionStepToRequests(
      reconciled(secretIdStep, "missing", "create"),
      baseContext(),
    );
    expectErrorCode(idResult, "INVALID_INPUT");
    expect(JSON.stringify(idResult)).not.toContain(TEST_ONLY_FAKE_SECRET);
    if (!idResult.ok) {
      expect(idResult.error.stepId).toBeUndefined();
    }

    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const secretAliasStep: ExecutionPlanStep = {
      ...paymentStep,
      payment: { ...paymentStep.payment, from: TEST_ONLY_FAKE_SECRET },
    };
    const aliasResult = mapExecutionStepToRequests(
      reconciled(secretAliasStep, "unknown", "none"),
      paymentContext(plan),
    );
    expectErrorCode(aliasResult, "ADDRESS_UNAVAILABLE");
    expect(JSON.stringify(aliasResult)).not.toContain(TEST_ONLY_FAKE_SECRET);

    expect(() =>
      mapFlagListToMask([TEST_ONLY_FAKE_SECRET] as unknown as Parameters<typeof mapFlagListToMask>[0]),
    ).toThrow(InvalidInputError);
    try {
      mapFlagListToMask([TEST_ONLY_FAKE_SECRET] as unknown as Parameters<typeof mapFlagListToMask>[0]);
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidInputError);
      expect(error instanceof Error ? error.message : "").not.toContain(TEST_ONLY_FAKE_SECRET);
    }
  });

  it("integrates mapped payment DTO with the real builder; options map to one convergence request", async () => {
    const plan = buildPlan({
      options: {
        homeDomain: "reseed.local",
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
        ],
      },
    });
    const optionsResult = mapExecutionStepToRequests(
      reconciled(getStep(plan, "account-options:carol"), "drifted", "update"),
      baseContext(),
    );
    expect(optionsResult.ok).toBe(true);
    if (!optionsResult.ok) return;
    // Atomic convergence (ADR-0010 D5): exactly one request; the adapter
    // builds the differential multi-op transaction from it at prepare time
    // (covered by setoptions-execution.test.ts).
    expect(optionsResult.requests).toHaveLength(1);
    expect(optionsResult.requests[0]?.kind).toBe("setOptionsConvergence");

    const paymentResult = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      paymentContext(plan),
    );
    expect(paymentResult.ok).toBe(true);
    if (!paymentResult.ok) return;
    const paymentRequest = paymentResult.requests[0];
    if (paymentRequest?.kind !== "payment") {
      throw new Error("Expected payment request.");
    }
    const builtPayment = await buildPaymentTransaction(paymentRequest.request);
    expect(builtPayment.signed).toBe(false);
    expect(builtPayment.submitted).toBe(false);
    expect(builtPayment.operationType).toBe("payment");
    expect(builtPayment.transactionSequence).toBe("21");
  });

  it("classifies a null payment identity as a malformed identity", () => {
    const plan = buildPlan();
    const result = mapExecutionStepToRequests(
      reconciled(getStep(plan, "payment:0"), "unknown", "none"),
      paymentContext(plan, {
        paymentIdentities: new Map([
          ["payment:0", null as unknown as PaymentIdentity],
        ]),
      }),
    );
    expectErrorCode(result, "PAYMENT_IDENTITY_MISMATCH");
    if (!result.ok) {
      expect(result.error.message).toContain("malformed");
    }
  });

  it("fails closed on source sequence overflow at the int64 boundary", () => {
    const plan = buildPlan();
    const maxSequences = new Map(TEST_SEQUENCES);
    maxSequences.set(PK_A, "9223372036854775806");
    const batch = mapExecutionStepsToRequests(
      [
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      ],
      baseContext({ plan, sourceAccountSequences: maxSequences }),
    );
    expect(batch.ok).toBe(false);
    expect("requests" in batch).toBe(false);
    if (!batch.ok) {
      expect(batch.errors.map((error) => error.code)).toEqual(["INVALID_INPUT"]);
    }

    const overMax = new Map(TEST_SEQUENCES);
    overMax.set(PK_A, "9223372036854775807");
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "account:bob"), "missing", "create"),
        baseContext({ sourceAccountSequences: overMax }),
      ),
      "INVALID_INPUT",
    );
  });

  it("rejects invalid-checksum trustline holders and SAC issuers", () => {
    const plan = buildPlan();
    const badHolder = new Map(TEST_ADDRESSES);
    badHolder.set("bob", INVALID_CHECKSUM_G);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "trustline:0"), "missing", "establishTrustline"),
        baseContext({ addresses: badHolder }),
      ),
      "ADDRESS_INVALID",
    );

    const issuedSacPlan = buildPlan({ sacs: [{ asset: "usdc", source: "bob" }] });
    const badIssuer = new Map(TEST_ADDRESSES);
    badIssuer.set("alice", INVALID_CHECKSUM_G);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(issuedSacPlan, "sac:0"), "missing", "deploySac"),
        baseContext({ addresses: badIssuer }),
      ),
      "ADDRESS_INVALID",
    );
  });

  it("freezes nested asset and signer DTOs and stamps step metadata", () => {
    const trustlinePlan = buildPlan();
    const trustlineResult = mapExecutionStepToRequests(
      reconciled(getStep(trustlinePlan, "trustline:0"), "missing", "establishTrustline"),
      baseContext(),
    );
    expect(trustlineResult.ok).toBe(true);
    if (!trustlineResult.ok) return;
    const trustlineRequest = trustlineResult.requests[0];
    if (trustlineRequest?.kind !== "changeTrust") {
      throw new Error("Expected changeTrust request.");
    }
    expect(Object.isFrozen(trustlineRequest.request.asset)).toBe(true);
    expect(trustlineRequest.stepRequestIndex).toBe(0);
    expect(trustlineRequest.stepRequestCount).toBe(1);

    const signerPlan = buildPlan({
      options: { signers: [{ type: "account", alias: "alice", weight: 1 }] },
    });
    const signerResult = mapExecutionStepToRequests(
      reconciled(getStep(signerPlan, "account-options:carol"), "drifted", "update"),
      baseContext(),
    );
    expect(signerResult.ok).toBe(true);
    if (!signerResult.ok) return;
    const signerRequest = signerResult.requests[0];
    if (signerRequest?.kind !== "setOptionsConvergence") {
      throw new Error("Expected setOptionsConvergence request.");
    }
    expect(Object.isFrozen(signerRequest.request.options)).toBe(true);
    expect(Object.isFrozen(signerRequest.request.options.signers)).toBe(true);
  });

  it("rejects fabricated drifted+create and equivalent pairings without producing requests", () => {
    const plan = buildPlan();
    const fabricated: readonly (readonly [string, ReconciledPlanStep["status"], ReconciledPlanStep["action"]["kind"]])[] = [
      ["account:bob", "drifted", "create"],
      ["account-options:carol", "drifted", "create"],
      ["trustline:0", "missing", "create"],
      ["sac:0", "drifted", "deploySac"],
      ["sac:0", "missing", "none"],
      ["payment:0", "missing", "create"],
    ];
    for (const [stepId, status, action] of fabricated) {
      const context = stepId.startsWith("payment") ? paymentContext(plan) : baseContext({ plan });
      const result = mapExecutionStepToRequests(
        reconciled(getStep(plan, stepId), status, action),
        context,
      );
      expectErrorCode(result, "INCONSISTENT_ACTION");
      expect("requests" in result).toBe(false);
    }
  });

  it("accepts every legitimate mappable combination and rejects every other pairing", () => {
    const plan = buildPlan();
    const statuses = ["present", "missing", "drifted", "unknown"] as const;
    const actions = [
      "none",
      "create",
      "fund",
      "update",
      "establishTrustline",
      "deploySac",
      "payment",
    ] as const;
    // Exactly the combinations the reconciler emits that this mapper
    // supports, per step kind (see assertRecognizedStatusAction).
    const supported: ReadonlyMap<string, ReadonlySet<string>> = new Map([
      ["account:bob", new Set(["missing+create"])],
      ["account-options:carol", new Set(["missing+update", "drifted+update"])],
      ["asset:usdc", new Set()],
      [
        "trustline:0",
        new Set(["missing+establishTrustline", "drifted+establishTrustline"]),
      ],
      ["sac:0", new Set(["missing+deploySac"])],
      ["payment:0", new Set(["unknown+none"])],
    ]);
    for (const [stepId, supportedPairs] of supported) {
      const step = getStep(plan, stepId);
      const context = stepId.startsWith("payment") ? paymentContext(plan) : baseContext({ plan });
      for (const status of statuses) {
        for (const action of actions) {
          const pair = `${status}+${action}`;
          const result = mapExecutionStepToRequests(
            reconciled(step, status, action),
            context,
          );
          if (supportedPairs.has(pair)) {
            expect(result.ok, `${stepId} ${pair}`).toBe(true);
            if (result.ok) {
              expect(result.requests.length).toBeGreaterThan(0);
            }
          } else {
            expect(result.ok, `${stepId} ${pair}`).toBe(false);
            expect("requests" in result, `${stepId} ${pair}`).toBe(false);
            if (!result.ok) {
              expect(result.error).toBeInstanceOf(ExecutionRequestMappingError);
            }
          }
        }
      }
    }
  });

  it("rejects unknown signer types without producing requests", () => {
    const plan = buildPlan();
    const optionsStep = getStep(plan, "account-options:carol");
    if (optionsStep.kind !== "accountOptions") {
      throw new Error("Expected accountOptions step.");
    }
    const bogusSigner: ExecutionPlanStep = {
      ...optionsStep,
      options: {
        signers: [{ type: "unknownSignerType", weight: 1 }],
      } as unknown as ManifestAccountOptions,
    };
    const result = mapExecutionStepToRequests(
      reconciled(bogusSigner, "drifted", "update"),
      baseContext(),
    );
    expectErrorCode(result, "SIGNER_ADDRESS_UNAVAILABLE");
    expect("requests" in result).toBe(false);
    if (!result.ok) {
      expect(result.error.message).not.toContain("unknownSignerType");
    }

    // Legitimate signer types remain accepted exactly as before.
    const legitSigner: ExecutionPlanStep = {
      ...optionsStep,
      options: { signers: [{ type: "account", alias: "alice", weight: 1 }] },
    };
    const legitResult = mapExecutionStepToRequests(
      reconciled(legitSigner, "drifted", "update"),
      baseContext(),
    );
    expect(legitResult.ok).toBe(true);
  });

  it("rejects unknown signer types in the validateMappedSigner default branch", () => {
    const plan = buildPlan();
    const step = getStep(plan, "account-options:carol");
    const bogus = { type: "unknownSignerType", weight: 1 } as unknown as SetOptionsSignerInput;
    let caught: unknown;
    try {
      validateMappedSigner(step, bogus);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExecutionRequestMappingError);
    if (caught instanceof ExecutionRequestMappingError) {
      expect(caught.code).toBe("INVALID_INPUT");
      expect(caught.message).toBe("Unsupported signer type.");
      expect(caught.message).not.toContain("unknownSignerType");
    }

    // Every supported mapped signer type still validates.
    const legitimate: readonly SetOptionsSignerInput[] = [
      { type: "ed25519PublicKey", publicKey: PK_A, weight: 1 },
      { type: "sha256Hash", hashHex: "a".repeat(64), weight: 1 },
      { type: "preAuthTx", hashHex: "b".repeat(64), weight: 1 },
      { type: "signedPayload", payloadStrKey: TEST_ONLY_SIGNED_PAYLOAD, weight: 1 },
    ];
    for (const signer of legitimate) {
      expect(() => {
        validateMappedSigner(step, signer);
      }).not.toThrow();
    }
  });

  it("rejects invalid runtime statuses for asset and SAC steps", () => {
    const plan = buildPlan();
    const bogusStatus = "bogus-status" as unknown as ReconciledPlanStep["status"];

    const assetResult = mapExecutionStepToRequests(
      reconciled(getStep(plan, "asset:usdc"), bogusStatus, "none"),
      baseContext(),
    );
    expectErrorCode(assetResult, "INCONSISTENT_ACTION");
    expect("requests" in assetResult).toBe(false);

    // Legitimate asset combinations keep their previous rejections.
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "asset:usdc"), "missing", "none"),
        baseContext(),
      ),
      "UNSUPPORTED_ACTION",
    );

    for (const action of ["none", "deploySac"] as const) {
      const sacResult = mapExecutionStepToRequests(
        reconciled(getStep(plan, "sac:0"), bogusStatus, action),
        baseContext(),
      );
      expectErrorCode(sacResult, "INCONSISTENT_ACTION");
      expect("requests" in sacResult).toBe(false);
    }

    // Legitimate SAC combinations behave exactly as before.
    const legitSac = mapExecutionStepToRequests(
      reconciled(getStep(plan, "sac:0"), "missing", "deploySac"),
      baseContext(),
    );
    expect(legitSac.ok).toBe(true);
    expectErrorCode(
      mapExecutionStepToRequests(
        reconciled(getStep(plan, "sac:0"), "drifted", "none"),
        baseContext(),
      ),
      "INCONSISTENT_ACTION",
    );
  });

  it("rejects identities with extra own fields or inherited components", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");
    const valid = baseIdentity();

    const withExtra = { ...valid, note: TEST_ONLY_FAKE_SECRET } as PaymentIdentity;
    expectErrorCode(
      mapExecutionStepToRequests(
        payment,
        paymentContext(plan, { paymentIdentities: new Map([["payment:0", withExtra]]) }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );

    const inherited = Object.create(valid) as PaymentIdentity;
    expectErrorCode(
      mapExecutionStepToRequests(
        payment,
        paymentContext(plan, { paymentIdentities: new Map([["payment:0", inherited]]) }),
      ),
      "PAYMENT_IDENTITY_MISMATCH",
    );
  });

  it("rejects identities with non-enumerable, symbol-keyed, or custom-prototype fields", () => {
    const plan = buildPlan();
    const payment = reconciled(getStep(plan, "payment:0"), "unknown", "none");
    const valid = baseIdentity();

    const withHidden = { ...valid };
    Object.defineProperty(withHidden, "note", {
      value: TEST_ONLY_FAKE_SECRET,
      enumerable: false,
    });
    const hiddenResult = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, {
        paymentIdentities: new Map([["payment:0", withHidden]]),
      }),
    );
    expectErrorCode(hiddenResult, "PAYMENT_IDENTITY_MISMATCH");
    expect(JSON.stringify(hiddenResult)).not.toContain(TEST_ONLY_FAKE_SECRET);

    const withSymbol = {
      ...valid,
      [Symbol("note")]: TEST_ONLY_FAKE_SECRET,
    } as PaymentIdentity;
    const symbolResult = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, { paymentIdentities: new Map([["payment:0", withSymbol]]) }),
    );
    expectErrorCode(symbolResult, "PAYMENT_IDENTITY_MISMATCH");
    if (!symbolResult.ok) {
      expect(symbolResult.error.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    }

    const customPrototype: PaymentIdentity = { ...valid };
    Object.setPrototypeOf(customPrototype, { inheritedNote: TEST_ONLY_FAKE_SECRET });
    const prototypeResult = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, {
        paymentIdentities: new Map([["payment:0", customPrototype]]),
      }),
    );
    expectErrorCode(prototypeResult, "PAYMENT_IDENTITY_MISMATCH");
    if (!prototypeResult.ok) {
      expect(prototypeResult.error.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    }

    // A null-prototype plain object with exactly the four fields is accepted.
    const nullPrototype: PaymentIdentity = { ...valid };
    Object.setPrototypeOf(nullPrototype, null);
    const accepted = mapExecutionStepToRequests(
      payment,
      paymentContext(plan, {
        paymentIdentities: new Map([["payment:0", nullPrototype]]),
      }),
    );
    expect(accepted.ok).toBe(true);
  });

  it("rejects payment payload substitutions in source and destination", () => {
    const plan = buildPlan();
    const paymentStep = getStep(plan, "payment:0");
    if (paymentStep.kind !== "payment") {
      throw new Error("Expected payment step.");
    }

    const cases = [
      {
        payment: { ...paymentStep.payment, from: "carol" },
        identityInput: { ...DEFAULT_PAYMENT_IDENTITY_INPUT, sourceAccount: PK_C },
      },
      {
        payment: { ...paymentStep.payment, to: "alice" },
        identityInput: { ...DEFAULT_PAYMENT_IDENTITY_INPUT, destinationAccount: PK_A },
      },
    ];

    for (const testCase of cases) {
      const substituted: ExecutionPlanStep = { ...paymentStep, payment: testCase.payment };
      const substitutedIdentity = derivePaymentIdentitiesForManifest([
        testCase.identityInput,
      ])[0] as PaymentIdentity;
      expectErrorCode(
        mapExecutionStepToRequests(
          reconciled(substituted, "unknown", "none"),
          paymentContext(plan, {
            paymentIdentities: new Map([["payment:0", substitutedIdentity]]),
          }),
        ),
        "INCONSISTENT_ACTION",
      );
    }
  });
});
