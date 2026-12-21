import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as stellar from "@reseed-labs/stellar";
import {
  buildClassicOperationsTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
  type SubmitSignedTransactionInput,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type ExecutorAttemptHistory,
  type LedgerStateReader,
  type ManifestAccountOptions,
} from "@reseed-labs/core";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  createExecutorTransactionPortAdapter,
  evaluateLedgerAuthorization,
  runCli,
  CLI_EXIT_CODES,
  type CliRpcClient,
} from "../src/index.js";
import {
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";
import type { ExecutorRpcClient } from "../src/executor-rpc-client.js";
import { buildPendingUnsignedTransactions, differentialSetOptionsToClassicInputs } from "../src/seed-helpers.js";
import {
  compareSignerHints,
  signerHintBytes,
} from "../src/executor-transaction-adapter.js";
import { computeDifferentialSetOptionsOperations } from "@reseed-labs/core";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-setoptions-execution-test-seed";
function pk(alias: string): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias,
  }).publicKey;
}
const PK_ADMIN = pk("admin");
const PK_HOLDER = pk("holder");
const PK_OTHER = pk("other");

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function observedEntry(overrides: Partial<DecodedAccountEntry> = {}): DecodedAccountEntry {
  return {
    type: "account",
    accountId: PK_ADMIN,
    balanceStroops: "100000000",
    sequence: "100",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 1 },
    signers: [],
    ...overrides,
  };
}

function makeCoreReader(adminEntry: DecodedAccountEntry): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) =>
      Promise.resolve(accountId === PK_ADMIN ? adminEntry : observedEntry({ accountId })),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function derivedManifest(options: ManifestAccountOptions): Record<string, unknown> {
  return {
    version: 1,
    network: "testnet",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [
      { alias: "admin", source: "derived", options },
      { alias: "holder", source: "derived" },
      { alias: "outsider", source: "external", publicKey: PK_OTHER },
    ],
  };
}

interface FakeRpc {
  readonly client: ExecutorRpcClient;
  readonly sendSignedTransaction: Mock<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >;
  readonly getTransactionStatus: Mock<
    (txHash: string) => Promise<TransactionObservationResult>
  >;
  readonly getAccountEntry: Mock<(accountId: string) => Promise<DecodedAccountEntry | null>>;
}

function makeFakeRpc(adminEntry: DecodedAccountEntry): FakeRpc {
  const sendSignedTransaction = vi.fn<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >(() => Promise.reject(new Error("send mock not configured")));
  const getTransactionStatus = vi.fn<(txHash: string) => Promise<TransactionObservationResult>>(
    () => Promise.reject(new Error("observe mock not configured")),
  );
  const getAccountEntry = vi.fn(
    (accountId: string): Promise<DecodedAccountEntry | null> =>
      Promise.resolve(accountId === PK_ADMIN ? adminEntry : observedEntry({ accountId })),
  );
  const client = {
    config: { name: "testnet" as SupportedNetwork, passphrase: getExpectedPassphrase("testnet") },
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "20",
      }),
    getAccountEntry,
    sendSignedTransaction,
    getTransactionStatus,
  } as unknown as ExecutorRpcClient;
  return { client, sendSignedTransaction, getTransactionStatus, getAccountEntry };
}

describe("multi-op SetOptions adapter preparation (ADR-0010 D5)", () => {
  const options: ManifestAccountOptions = {
    homeDomain: "new.example",
    signers: [{ type: "account", alias: "holder", weight: 2 }],
  };

  it("prepares one atomic transaction equal to the independent classic build+sign", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const manifest = derivedManifest(options);
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.status).toBe("drifted");

    const fake = makeFakeRpc(entry);
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      rpcClient: fake.client,
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    expect(prepared.actionKind).toBe("update");
    // Differential: stage-1 signer addition + stage-2 homeDomain bundle.
    expect(prepared.operationTypes).toEqual(["setOptions", "setOptions"]);
    expect(prepared.sourceAccount).toBe(PK_ADMIN);

    const differential = computeDifferentialSetOptionsOperations(
      entry,
      options,
      new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
    );
    const built = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      operations: differentialSetOptionsToClassicInputs(differential),
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(signed.txHash);
  });

  it("fails closed when the differential is empty at prepare time", async () => {
    const manifest = derivedManifest({ homeDomain: "new.example" });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    // Reconcile against a stale entry (drifted), but prepare observes the
    // already-converged entry: zero differential ops must fail closed.
    const staleReport = await reconcileExecutionPlan(plan, makeCoreReader(observedEntry()), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = staleReport.steps.find((s) => s.step.id === "account-options:admin");
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([["admin", PK_ADMIN]]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      rpcClient: makeFakeRpc(observedEntry({ homeDomain: "new.example" })).client,
    });
    await expect(
      adapter.prepare({ step: step as NonNullable<typeof step>, allowPayments: false }),
    ).rejects.toThrow(/already converged/);
  });

  it("fails closed when derived signer weight cannot authorize the final master decrease", async () => {
    // Stage 3 raises high to 10; stage 4 (masterWeight -> 0) then needs
    // weight 10 at that point. The only sufficient co-signer is the external
    // outsider account, which Reseed cannot sign with — the selection
    // simulation exhausts derived candidates and fails closed.
    const manifest = derivedManifest({
      thresholds: { masterWeight: 0, high: 10 },
      signers: [{ type: "account", alias: "outsider", weight: 10 }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(observedEntry()), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["outsider", PK_OTHER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      rpcClient: makeFakeRpc(observedEntry()).client,
    });
    await expect(
      adapter.prepare({ step: step as NonNullable<typeof step>, allowPayments: false }),
    ).rejects.toThrow(/Insufficient derived signer weight/);
  });

  it("authorizes via an existing derived signer the desired options do not redeclare", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    // Master weight 0, medium/high 5, and holder (derived) already on-ledger
    // with weight 5. Desired options only change homeDomain and do NOT
    // redeclare the holder signer — it must still be an eligible candidate.
    const manifest = derivedManifest({ homeDomain: "new.example" });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 5, high: 5 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 5 }],
    });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.status).toBe("drifted");

    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      rpcClient: makeFakeRpc(entry).client,
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    expect(prepared.operationTypes).toEqual(["setOptions"]);

    const built = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      operations: [{ kind: "setOptions", homeDomain: "new.example" }],
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "holder", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    // Signed by the existing holder signer alone (master weight is 0).
    expect(prepared.txHash).toBe(signed.txHash);
  });

  it("handles existing-signer weight reduction and removal in sequence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const manifest = derivedManifest({
      thresholds: { high: 3 },
      signers: [{ type: "account", alias: "holder", weight: 3 }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 5 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 5 }],
    });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.status).toBe("drifted");
    expect(reconciled?.action.kind).toBe("update");

    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      rpcClient: makeFakeRpc(entry).client,
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    // Stage-3 threshold op, then holder weight reduction 5 -> 3.
    expect(prepared.operationTypes).toEqual(["setOptions", "setOptions"]);

    const built = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      operations: [
        { kind: "setOptions", highThreshold: 3 },
        {
          kind: "setOptions",
          signer: { type: "ed25519PublicKey", publicKey: PK_HOLDER, weight: 3 },
        },
      ],
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [
        { kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED },
        { kind: "derived", alias: "holder", rootSeed: TEST_ONLY_ROOT_SEED },
      ],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(signed.txHash);
  });

  it("authorizes signer removal with the pre-removal weight and no surplus signatures", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    // Holder (derived, weight 5) is removed via weight: 0 while high drops
    // 5 -> 1. The thresholds op needs the full pre-removal weight (5) to
    // authorize; the removal op then needs only the lowered threshold (1).
    // Selection must include master + holder — and NOT the unrelated derived
    // "extra" account — proven by exact signed-XDR equality at submit.
    const manifest = {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          options: {
            thresholds: { high: 1 },
            signers: [{ type: "account", alias: "holder", weight: 0 }],
          },
        },
        { alias: "holder", source: "derived" },
        { alias: "extra", source: "derived" },
        { alias: "outsider", source: "external", publicKey: PK_OTHER },
      ],
    };
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 5 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 5 }],
    });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.status).toBe("drifted");
    expect(reconciled?.action.kind).toBe("update");

    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpc(entry);
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
        ["extra", pk("extra")],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      evidenceStore: memory.store,
      rpcClient: fake.client,
      now: () => "2026-12-12T00:00:00.000Z",
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    expect(prepared.operationTypes).toEqual(["setOptions", "setOptions"]);

    const built = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      operations: [
        { kind: "setOptions", highThreshold: 1 },
        {
          kind: "setOptions",
          signer: { type: "ed25519PublicKey", publicKey: PK_HOLDER, weight: 0 },
        },
      ],
    });
    const minimalSigned = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      // Holder alone is the minimal exact-consumption subset: its weight 5
      // authorizes the thresholds op at working high 5 and the removal op
      // at lowered high 1; adding the master signature would be surplus.
      signers: [{ kind: "derived", alias: "holder", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    const surplusSigned = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [
        { kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED },
        { kind: "derived", alias: "holder", rootSeed: TEST_ONLY_ROOT_SEED },
        { kind: "derived", alias: "extra", rootSeed: TEST_ONLY_ROOT_SEED },
      ],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(minimalSigned.txHash);

    fake.sendSignedTransaction.mockResolvedValue({
      outcome: "pending",
      ambiguous: true,
      resubmissionProhibited: true,
      network: "testnet",
      txHash: prepared.txHash,
      sourceAccount: prepared.sourceAccount,
      transactionSequence: prepared.transactionSequence,
      operationCount: 2,
      sendAttempts: 1,
      pollAttempts: 0,
      sendStatus: "PENDING",
      diagnostic: "",
    });
    await adapter.submit({ prepared, allowPayments: false });
    const submittedXdr = fake.sendSignedTransaction.mock.calls[0]?.[0]
      ?.signedTransactionXdr as string;
    // Exact signer set: master + pre-removal holder weight, nothing surplus.
    expect(submittedXdr).toBe(minimalSigned.transactionXdr);
    expect(submittedXdr).not.toBe(surplusSigned.transactionXdr);
    expect(memory.getHistory().attempts[0]?.operationTypes).toEqual([
      "setOptions",
      "setOptions",
    ]);
  });

  it("selects the existing derived signer alone when master weight is 0", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    // Master weight already 0 on ledger; holder (derived, weight 5) is the
    // only positive-weight signature available. Selection must not pick the
    // zero-weight master key as a sufficient subset.
    const manifest = derivedManifest({ homeDomain: "rotated.example" });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 0, high: 0 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 5 }],
    });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.status).toBe("drifted");

    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpc(entry);
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      evidenceStore: memory.store,
      rpcClient: fake.client,
      now: () => "2026-12-12T00:00:00.000Z",
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue({
      outcome: "pending",
      ambiguous: true,
      resubmissionProhibited: true,
      network: "testnet",
      txHash: prepared.txHash,
      sourceAccount: prepared.sourceAccount,
      transactionSequence: prepared.transactionSequence,
      operationCount: 1,
      sendAttempts: 1,
      pollAttempts: 0,
      sendStatus: "PENDING",
      diagnostic: "",
    });
    await adapter.submit({ prepared, allowPayments: false });
    const submittedXdr = fake.sendSignedTransaction.mock.calls[0]?.[0]
      ?.signedTransactionXdr as string;

    const built = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      operations: [{ kind: "setOptions", homeDomain: "rotated.example" }],
    });
    const holderSigned = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "holder", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    const masterSigned = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(submittedXdr).toBe(holderSigned.transactionXdr);
    expect(submittedXdr).not.toBe(masterSigned.transactionXdr);
  });
});

describe("signer hint ordering (byte-wise, PR #165 final review)", () => {
  it("breaks an equal four-byte hint by full public key without dropping either signer", () => {
    // Synthetic test-only base32 fixtures for the ordering function. These
    // strings never enter a transaction or the public-key validator.
    const first = "GA" + "A".repeat(54);
    const second = "GB" + "A".repeat(54);
    expect(signerHintBytes(first)).toEqual([0, 0, 0, 0]);
    expect(signerHintBytes(second)).toEqual(signerHintBytes(first));
    expect(compareSignerHints(first, second)).toBe(-1);
    expect(compareSignerHints(second, first)).toBe(1);
    expect([second, first].sort(compareSignerHints)).toEqual([first, second]);
  });

  it("orders hints by numeric bytes even when decimal-string order differs", () => {
    // Find a derived-key pair whose first hint byte crosses a digit-count
    // boundary (e.g. 9 vs 10), where ","-joined decimal-string comparison
    // ("9,..." > "10,...") disagrees with true byte ordering (9 < 10).
    const keys = Array.from({ length: 400 }, (_, i) => pk(`hint-${String(i)}`));
    let pair: readonly [string, string] | undefined;
    for (const a of keys) {
      for (const b of keys) {
        if (a === b) continue;
        const ha = signerHintBytes(a);
        const hb = signerHintBytes(b);
        const byteOrder = (ha[0] ?? 0) - (hb[0] ?? 0);
        const stringOrder = ha.join(",") < hb.join(",") ? -1 : ha.join(",") > hb.join(",") ? 1 : 0;
        if (byteOrder !== 0 && Math.sign(byteOrder) !== Math.sign(stringOrder)) {
          pair = [a, b];
          break;
        }
      }
      if (pair !== undefined) break;
    }
    expect(pair, "a digit-boundary hint pair exists in the deterministic key stream").toBeDefined();
    const [a, b] = pair as readonly [string, string];
    const ha = signerHintBytes(a);
    const hb = signerHintBytes(b);
    // Byte order decides; string order would give the opposite answer.
    expect(Math.sign(compareSignerHints(a, b))).toBe(Math.sign((ha[0] ?? 0) - (hb[0] ?? 0)));
    expect(Math.sign(compareSignerHints(b, a))).toBe(-Math.sign(compareSignerHints(a, b)));
    expect(compareSignerHints(a, a)).toBe(0);
  });
});

describe("sequential ledger authorization simulation (ADR-0010 D5)", () => {
  const entry = observedEntry();
  const entries = new Map([[PK_ADMIN, entry]]);

  it("accepts correctly ordered add-then-raise sequences", () => {
    const decision = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_ADMIN,
      operations: [
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { signer: { type: "ed25519", key: PK_HOLDER, weight: 5 } },
        },
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { highThreshold: 5 },
        },
      ],
      entriesByAccountId: entries,
      signerPublicKeys: [PK_ADMIN, PK_HOLDER],
    });
    expect(decision.authorized).toBe(true);
  });

  it("rejects mis-ordered raise-before-add sequences", () => {
    const decision = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_ADMIN,
      operations: [
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { highThreshold: 5 },
        },
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { signer: { type: "ed25519", key: PK_HOLDER, weight: 5 } },
        },
      ],
      entriesByAccountId: entries,
      signerPublicKeys: [PK_ADMIN, PK_HOLDER],
    });
    expect(decision.authorized).toBe(false);
    if (!decision.authorized) {
      expect(decision.reason).toBe("INSUFFICIENT_WEIGHT");
    }
  });

  it("authorizes masterWeight removal executed by co-signer weight alone", () => {
    const withSigner = observedEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 3 },
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 3 }],
    });
    const authorized = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_ADMIN,
      operations: [
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { masterWeight: 0 },
        },
      ],
      entriesByAccountId: new Map([[PK_ADMIN, withSigner]]),
      signerPublicKeys: [PK_HOLDER],
    });
    expect(authorized.authorized).toBe(true);

    const insufficient = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_ADMIN,
      operations: [
        {
          operationType: "setOptions",
          sourceAccountId: PK_ADMIN,
          requiresHighThreshold: true,
          setOptions: { masterWeight: 0 },
        },
      ],
      entriesByAccountId: new Map([[PK_ADMIN, withSigner]]),
      signerPublicKeys: [PK_ADMIN],
    });
    expect(insufficient.authorized).toBe(false);
  });
});

// --- Lifecycle submit rig (mirrors claimable-execution.test.ts) ---

function makeMemoryEvidenceStore(): {
  readonly store: ExecutorEvidenceStore;
  readonly getHistory: () => ExecutorAttemptHistory;
} {
  let history: ExecutorAttemptHistory = {
    version: 1,
    network: "testnet",
    networkPassphrase: getExpectedPassphrase("testnet"),
    attempts: [],
  };
  const freezeDeep = (value: unknown): void => {
    if (value !== null && typeof value === "object") {
      for (const child of Object.values(value)) freezeDeep(child);
      Object.freeze(value);
    }
  };
  const store: ExecutorEvidenceStore = {
    load: () => Promise.resolve(structuredClone(history)),
    persist: (attempt) => {
      history = {
        ...history,
        attempts: [
          ...history.attempts.filter((existing) => existing.attemptId !== attempt.attemptId),
          structuredClone(attempt),
        ],
      };
      return Promise.resolve();
    },
    withHistory: (fn) => {
      try {
        const frozen: ExecutorAttemptHistory = structuredClone(history);
        freezeDeep(frozen);
        const outcome = fn(frozen);
        if ("history" in outcome) {
          const validated = validateAttemptHistory(outcome.history, "testnet");
          if (!validated.ok) {
            throw new ExecutorEvidenceStoreError(
              "STORE_INVALID",
              "Evidence history returned by the transaction callback is invalid.",
            );
          }
          history = validated.history;
        }
        return Promise.resolve(outcome.result);
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error("Evidence store operation failed."),
        );
      }
    },
  };
  return { store, getHistory: () => structuredClone(history) };
}

describe("fresh SetOptions observations (ADR-0010 D4/D5)", () => {
  const holder = { type: "ed25519", key: PK_HOLDER, weight: 1 } as const;
  const initial = observedEntry({ signers: [holder] });
  // The master can still authorize the high-threshold change in both
  // cases, but disabling it would leave insufficient weight afterward.
  const unsafe = [
    { scenario: "loss of the unlisted signer", changed: observedEntry() },
    {
      scenario: "an increased medium threshold",
      changed: observedEntry({ ...initial, thresholds: { ...initial.thresholds, medium: 2 } }),
    },
  ];

  async function setup(
    options: ManifestAccountOptions = { thresholds: { masterWeight: 0 } },
    source = initial,
    downstream: Record<string, unknown> = {},
    extraAliases: string[] = [],
  ) {
    const manifest = derivedManifest(options);
    const plan = validateAndBuildExecutionPlan({
      ...manifest, ...downstream,
      accounts: [
        ...(manifest["accounts"] as unknown[]),
        ...extraAliases.map((alias) => ({ alias, source: "derived" })),
      ],
    });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(source), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const target = report.steps.find((s) => s.step.id === "account-options:admin");
    if (target?.action.kind !== "update") throw new Error("Expected a safe initial update.");
    const addresses = new Map([["admin", PK_ADMIN], ["holder", PK_HOLDER], ["outsider", PK_OTHER]]);
    for (const alias of extraAliases) addresses.set(alias, pk(alias));
    const memory = makeMemoryEvidenceStore();
    const rpc = makeFakeRpc(source);
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: report.steps,
      addresses,
      sourceAccountSequences: new Map([[PK_ADMIN, initial.sequence], [PK_HOLDER, initial.sequence]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      evidenceStore: memory.store,
      rpcClient: rpc.client,
    });
    const provider = {
      getAccountEntry: rpc.getAccountEntry,
      getAccountSummary: vi.fn(() => Promise.resolve(initial)),
    };
    return {
      rpc, memory, addresses,
      prepare: () => adapter.prepare({ step: target.step, allowPayments: false }),
      submit: (prepared: Awaited<ReturnType<typeof adapter.prepare>>) =>
        adapter.submit({ prepared, allowPayments: false }),
      preview: (network: SupportedNetwork = "testnet") =>
        buildPendingUnsignedTransactions(plan, report, { ...provider, config: { name: network } }, addresses),
    };
  }

  it("refuses a master decrease that leaves only an external key for a pending bump", async () => {
    const source = observedEntry({ signers: [{ ...holder, key: PK_OTHER }] });
    const rig = await setup({ thresholds: { masterWeight: 0 } }, source, {
      bumpSequences: [{ account: "admin", bumpTo: "200" }],
    });
    const preview = (await rig.preview())[0];
    expect(preview).toMatchObject({ status: "failed", transactions: [] });
    expect(preview?.reason).toContain("bump:0");
    const attempt = rig.prepare();
    await expect(attempt).rejects.toMatchObject({ code: "BUILD_FAILED" });
    await expect(attempt).rejects.toThrow("bump:0");
    expect(rig.memory.getHistory().attempts).toEqual([]);
    expect(rig.rpc.sendSignedTransaction).not.toHaveBeenCalled();
  });

  it("checks a path payment even though reconciliation gives it no action", async () => {
    const rig = await setup({ thresholds: { medium: 2 } }, initial, {
      pathPayments: [{
        type: "strictSend", from: "admin", to: "holder",
        sendAsset: "native", destAsset: "native", sendAmount: "1", destMin: "1",
      }],
    });
    await expect(rig.prepare()).rejects.toThrow("weight 2");
  });

  it("skips a satisfied bump and a pending bump from another account", async () => {
    const rig = await setup({ thresholds: { masterWeight: 0 } }, initial, {
      bumpSequences: [{ account: "admin", bumpTo: "99" }, { account: "holder", bumpTo: "200" }],
    });
    await expect(rig.prepare()).resolves.toMatchObject({ operationTypes: ["setOptions"] });
  });

  it("checks the low threshold even for a pending medium operation", async () => {
    const rig = await setup({ thresholds: { low: 2 } }, initial, {
      payments: [{ from: "admin", to: "holder", asset: "native", amount: "1" }],
    });
    await expect(rig.prepare()).rejects.toThrow("weight 2");
  });

  const extraAliases = Array.from({ length: 11 }, (_, i) => `candidate-${String(i)}`);
  it("uses an observed unlisted derived signer among 13 candidates", async () => {
    const source = observedEntry({
      thresholds: { masterWeight: 0, low: 1, medium: 1, high: 1 },
      signers: [{ ...holder, key: pk("candidate-10") }],
    });
    const rig = await setup({ homeDomain: "next.example" }, source, {}, extraAliases);
    await expect(rig.prepare()).resolves.toMatchObject({ operationTypes: ["setOptions"] });
  });

  it("rejects a greedy selection that oversigns the source stage", async () => {
    const source = observedEntry({
      thresholds: { masterWeight: 1, low: 1, medium: 2, high: 1 },
      signers: [holder],
    });
    const rig = await setup({ homeDomain: "next.example" }, source, {}, extraAliases);
    await expect(rig.prepare()).rejects.toMatchObject({ code: "SIGNING_FAILED" });
    expect(rig.memory.getHistory().attempts).toEqual([]);
  });

  it("fails closed when only an external signer has weight among 13 derived candidates", async () => {
    const source = observedEntry({
      thresholds: { masterWeight: 0, low: 1, medium: 1, high: 1 },
      signers: [{ ...holder, key: PK_OTHER }],
    });
    const rig = await setup({ homeDomain: "next.example" }, source, {}, extraAliases);
    await expect(rig.prepare()).rejects.toMatchObject({ code: "SIGNING_FAILED" });
    expect(rig.memory.getHistory().attempts).toEqual([]);
  });

  it("blocks a replacement if the last free slot disappears before preview, signing or send", async () => {
    const keys = Array.from({ length: 20 }, (_, i) => ({
      type: "ed25519" as const, key: pk(`slot-${String(i)}`), weight: 1,
    }));
    const rig = await setup({
      signers: [
        { type: "ed25519PublicKey", publicKey: pk("slot-0"), weight: 0 },
        { type: "account", alias: "holder", weight: 1 },
      ],
    }, observedEntry({ signers: keys.slice(0, 19) }));
    const full = observedEntry({ signers: keys });
    rig.rpc.getAccountEntry.mockResolvedValueOnce(full).mockResolvedValueOnce(full);
    expect(await rig.preview()).toMatchObject([{ status: "failed", transactions: [] }]);
    await expect(rig.prepare()).rejects.toMatchObject({ code: "BUILD_FAILED" });
    const prepared = await rig.prepare();
    expect(prepared.operationTypes).toEqual(["setOptions", "setOptions"]);
    rig.rpc.getAccountEntry.mockResolvedValueOnce(full);
    await expect(rig.submit(prepared)).rejects.toMatchObject({
      code: "SUBMISSION_BLOCKED", authorizationReason: "SIGNER_LOCKOUT_RISK",
    });
    expect(rig.rpc.sendSignedTransaction.mock.calls.length).toBe(0);
    expect(rig.memory.getHistory().attempts).toEqual([]);
  });

  it("refuses stale clawback changes when the issuer loses revocability", async () => {
    const rig = await setup({ setFlags: ["clawbackEnabled"] }, observedEntry({ flags: 2 }));
    const fresh = observedEntry({ flags: 0 });
    rig.rpc.getAccountEntry.mockResolvedValueOnce(fresh).mockResolvedValueOnce(fresh);
    const [preview] = await rig.preview();
    expect(preview).toMatchObject({ status: "failed", transactions: [] });
    expect(preview?.reason).toContain("INVALID_RESULTING_ACCOUNT_FLAGS");
    await expect(rig.prepare()).rejects.toMatchObject({ code: "BUILD_FAILED" });
    const prepared = await rig.prepare();
    rig.rpc.getAccountEntry.mockResolvedValueOnce(fresh);
    await expect(rig.submit(prepared)).rejects.toMatchObject({
      code: "SUBMISSION_BLOCKED", authorizationReason: "INVALID_RESULTING_ACCOUNT_FLAGS",
    });
    expect(rig.rpc.sendSignedTransaction.mock.calls.length).toBe(0);
    expect(rig.memory.getHistory().attempts).toEqual([]);
  });

  const unavailable = [
    { scenario: "a missing account", changed: null },
    { scenario: "a mismatched account", changed: observedEntry({ ...initial, accountId: PK_OTHER }) },
    { scenario: "an RPC failure", changed: undefined },
  ];

  it.each([...unsafe, ...unavailable])("refuses preview and preparation after $scenario", async ({ changed }) => {
    const { rpc, memory, prepare, preview } = await setup();
    if (changed === undefined) {
      rpc.getAccountEntry.mockRejectedValueOnce(new Error("unavailable")).mockRejectedValueOnce(new Error("unavailable"));
    } else {
      rpc.getAccountEntry.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
    }
    const build = vi.spyOn(stellar, "buildClassicOperationsTransaction");
    const sign = vi.spyOn(stellar, "signTransactionInMemory");
    try {
      expect(await preview()).toMatchObject([{ status: "failed", transactions: [] }]);
      await expect(prepare()).rejects.toMatchObject({ code: "BUILD_FAILED" });
      expect(build.mock.calls.length).toBe(0);
      expect(sign.mock.calls.length).toBe(0);
      expect(rpc.sendSignedTransaction.mock.calls.length).toBe(0);
      expect(memory.getHistory().attempts).toEqual([]);
      // The failed prepare must release its sequence reservation.
      expect((await prepare()).operationTypes).toEqual(["setOptions"]);
      expect(sign.mock.calls.length).toBe(1);
    } finally {
      build.mockRestore();
      sign.mockRestore();
    }
  });

  it("never drops an unresolved signer removal while previewing a domain change", async () => {
    const rig = await setup({
      signers: [{ type: "account", alias: "holder", weight: 0 }],
      homeDomain: "new.example",
    });
    rig.addresses.delete("holder");
    expect(await rig.preview()).toMatchObject([{ status: "failed", transactions: [] }]);
    await expect(rig.prepare()).rejects.toMatchObject({ code: "MAPPING_FAILED" });
  });

  it("requires an explicit sequence snapshot to match the preparation read", async () => {
    const { rpc, prepare } = await setup();
    rpc.getAccountEntry.mockResolvedValueOnce(observedEntry({ ...initial, sequence: "101" }));
    await expect(prepare()).rejects.toMatchObject({ code: "BUILD_FAILED" });
    expect((await prepare()).transactionSequence).toBe("101");
  });

  it("rejects a different source even when RPC would return that account", async () => {
    const rig = await setup();
    rig.addresses.set("admin", PK_HOLDER);
    expect(await rig.preview()).toMatchObject([{ status: "failed", transactions: [] }]);
    await expect(rig.prepare()).rejects.toMatchObject({ code: "BUILD_FAILED" });
    expect(rig.rpc.getAccountEntry.mock.calls.length).toBe(0);
  });

  it("validates the preview provider network before using a sequence snapshot", async () => {
    const rig = await setup();
    expect(await rig.preview("futurenet")).toMatchObject([
      { status: "failed", errorCode: "VALIDATION_ERROR", transactions: [] },
    ]);
    expect(rig.rpc.getAccountEntry.mock.calls.length).toBe(0);
  });

  it("refuses a stale preview instead of reporting an empty built transaction", async () => {
    const rig = await setup({ homeDomain: "changed.example" });
    rig.rpc.getAccountEntry.mockResolvedValueOnce(observedEntry({ ...initial, homeDomain: "changed.example" }));
    expect(await rig.preview()).toMatchObject([{ status: "failed", transactions: [] }]);
  });

  it("can add a lost declared signer before signing but never inserts it after signing", async () => {
    const options: ManifestAccountOptions = {
      thresholds: { masterWeight: 0 },
      signers: [{ type: "account", alias: "holder", weight: 1 }],
    };
    const early = await setup(options);
    early.rpc.getAccountEntry.mockResolvedValueOnce(observedEntry());
    expect((await early.prepare()).operationTypes).toEqual(["setOptions", "setOptions"]);

    const late = await setup(options);
    const prepared = await late.prepare();
    expect(prepared.operationTypes).toEqual(["setOptions"]);
    late.rpc.getAccountEntry.mockResolvedValueOnce(observedEntry());
    await expect(late.submit(prepared)).rejects.toMatchObject({
      code: "SUBMISSION_BLOCKED", authorizationReason: "SIGNER_LOCKOUT_RISK",
    });
    expect(late.rpc.sendSignedTransaction.mock.calls.length).toBe(0);
    expect(late.memory.getHistory().attempts).toEqual([]);
  });

  it.each([
    ...unsafe, ...unavailable,
    {
      scenario: "a changed but still sufficient signer weight",
      changed: observedEntry({ signers: [{ ...holder, weight: 2 }] }),
    },
    {
      scenario: "a changed source sequence",
      changed: observedEntry({ ...initial, sequence: "101" }),
    },
  ])("refuses submission after $scenario before recording intent", async ({ changed }) => {
    const { rpc, memory, prepare, submit } = await setup();
    const prepared = await prepare();
    const before = memory.getHistory();
    const lock = vi.spyOn(memory.store, "withHistory");
    if (changed === undefined) rpc.getAccountEntry.mockRejectedValueOnce(new Error("unavailable"));
    else rpc.getAccountEntry.mockResolvedValueOnce(changed);
    await expect(submit(prepared)).rejects.toMatchObject({ code: "SUBMISSION_BLOCKED" });
    expect(lock.mock.calls.length).toBe(0);
    expect(memory.getHistory()).toEqual(before);
    expect(rpc.sendSignedTransaction.mock.calls.length).toBe(0);
    // The same object can pass a fresh authorization check after a pre-send
    // refusal. A real send must still consume exactly one recorded intent.
    rpc.sendSignedTransaction.mockResolvedValue({
      outcome: "pending", ambiguous: true, resubmissionProhibited: true,
      network: "testnet", txHash: prepared.txHash, sourceAccount: prepared.sourceAccount,
      transactionSequence: prepared.transactionSequence, operationCount: 1,
      sendAttempts: 1, pollAttempts: 0, sendStatus: "PENDING", diagnostic: "",
    });
    await submit(prepared);
    expect(rpc.sendSignedTransaction.mock.calls.length).toBe(1);
    expect(memory.getHistory().attempts.map((a) => a.txHash)).toEqual([prepared.txHash]);
  });

  it("blocks an already converged domain change without rebuilding or sending", async () => {
    const { rpc, memory, prepare, submit } = await setup({ homeDomain: "changed.example" });
    const prepared = await prepare();
    rpc.getAccountEntry.mockResolvedValueOnce(observedEntry({ ...initial, homeDomain: "changed.example" }));
    await expect(submit(prepared)).rejects.toMatchObject({ code: "SUBMISSION_BLOCKED" });
    expect(rpc.sendSignedTransaction.mock.calls.length).toBe(0);
    expect(memory.getHistory().attempts).toEqual([]);
  });
});

describe("convergence submit authorization (ADR-0010 D5)", () => {
  it.each([
    { scenario: "change the domain", high: 1, change: { homeDomain: "new.example" } },
    { scenario: "disable the master at zero thresholds", high: 0, change: { thresholds: { masterWeight: 0 } } },
  ])("submits one envelope to add a signer and $scenario", async ({ high, change }) => {
    const manifest = derivedManifest({
      ...change,
      signers: [{ type: "account", alias: "holder", weight: 2 }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const step = plan.steps.find((candidate) => candidate.kind === "accountOptions");
    expect(step).toBeDefined();
    const entry = observedEntry({ thresholds: { masterWeight: 1, low: 0, medium: 0, high } });
    const report = await reconcileExecutionPlan(plan, makeCoreReader(entry), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "account-options:admin");
    expect(reconciled?.action.kind).toBe("update");

    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpc(entry);
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
      evidenceStore: memory.store,
      rpcClient: fake.client,
      now: () => "2026-12-12T00:00:00.000Z",
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue({
      outcome: "pending",
      ambiguous: true,
      resubmissionProhibited: true,
      network: "testnet",
      txHash: prepared.txHash,
      sourceAccount: prepared.sourceAccount,
      transactionSequence: prepared.transactionSequence,
      operationCount: 2,
      sendAttempts: 1,
      pollAttempts: 0,
      sendStatus: "PENDING",
      diagnostic: "",
    });
    await adapter.submit({ prepared, allowPayments: false });
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
    expect(memory.getHistory().attempts).toHaveLength(1);
    expect(memory.getHistory().attempts[0]?.operationTypes).toEqual([
      "setOptions",
      "setOptions",
    ]);
  });
});

describe("account option refusals (ADR-0010 D3/D4)", () => {
  it.each([
    ...["verify", "dry-run", "live"].flatMap((mode) => [
      { mode, lossAt: "reconciliation", safeReads: 0, code: "SIGNER_LOCKOUT_RISK" },
      { mode, lossAt: "reconciliation", safeReads: 0, code: "INVALID_RESULTING_ACCOUNT_FLAGS" },
    ]),
    { mode: "live", lossAt: "prepare", safeReads: 1, code: "SIGNER_LOCKOUT_RISK" },
    { mode: "live", lossAt: "submit", safeReads: 2, code: "SIGNER_LOCKOUT_RISK" },
  ])("preserves files in $mode on $code at $lossAt", async ({ mode, lossAt, safeReads, code }) => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-lockout-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "manifest.json");
    const evidencePath = join(dir, "evidence.json");
    const checkpointPath = join(dir, "checkpoint.json");
    const network = "testnet";
    const networkPassphrase = getExpectedPassphrase(network);
    const evidence = JSON.stringify({ version: 1, network, networkPassphrase, attempts: [] });
    const checkpoint = JSON.stringify({
      network, networkPassphrase, ledgerSequence: 1000, ledgerId: "ledger-1000",
      closeTime: "1700001000", oldestLedger: 100, protocolVersion: "23",
    });
    const options: ManifestAccountOptions = code === "INVALID_RESULTING_ACCOUNT_FLAGS"
      ? { setFlags: ["clawbackEnabled"] }
      : { thresholds: { masterWeight: 0 } };
    await writeFile(manifestPath, JSON.stringify(derivedManifest(options)));
    await writeFile(evidencePath, evidence);
    await writeFile(checkpointPath, checkpoint);

    const admin = observedEntry({ thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 } });
    const withHolder = observedEntry({
      ...admin,
      signers: [{ type: "ed25519", key: PK_HOLDER, weight: 1 }],
    });
    let reads = 0;
    const rpc = makeFakeRpc(admin);
    const client: CliRpcClient = {
      ...makeCoreReader(admin),
      getAccountEntry: (accountId) => {
        if (accountId !== PK_ADMIN) return Promise.resolve(observedEntry({ accountId }));
        return Promise.resolve(++reads <= safeReads ? withHolder : admin);
      },
      config: { name: network },
      getHealth: () => Promise.resolve({
        status: "healthy", latestLedger: 1200, oldestLedger: 100, ledgerRetentionWindow: 120960,
      }),
      getLatestLedger: () => Promise.resolve({
        id: "ledger-1200", sequence: 1200, protocolVersion: "23", closeTime: "1700001200",
      }),
      getAccountSummary: (accountId) => Promise.resolve({ ...admin, accountId }),
      sendSignedTransaction: rpc.sendSignedTransaction,
      getTransactionStatus: rpc.getTransactionStatus,
    };
    const sign = vi.spyOn(stellar, "signTransactionInMemory");
    const stdout: string[] = [];
    try {
      const exit = await runCli(
        [
          mode === "verify" ? "verify" : "apply", manifestPath, "--json",
          "--write-checkpoint", checkpointPath,
          ...(mode === "dry-run" ? ["--dry-run"] : []),
          ...(mode === "live" ? ["--evidence-store", evidencePath] : []),
        ],
        { stdout: (line) => stdout.push(line), stderr: () => undefined },
        { env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED }, createRpcClient: () => client },
      );
      const payload = JSON.parse(stdout.join("\n")) as {
        diagnostics: { code: string }[];
        unsignedTransactions?: unknown[];
      };
      expect(exit).toBe(lossAt === "reconciliation"
        ? CLI_EXIT_CODES.RECONCILIATION_MISMATCH
        : CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      const codes = payload.diagnostics.map((d) => d.code);
      expect(codes).toContain(code);
      expect(payload).toMatchObject({ signed: lossAt === "submit", submitted: false });
      if (mode === "verify") {
        expect(codes).toContain("CHECKPOINT_WRITE_SKIPPED");
      } else {
        expect(payload.unsignedTransactions).toEqual([]);
      }
      expect(sign.mock.calls.length).toBe(lossAt === "submit" ? 1 : 0);
      expect(rpc.sendSignedTransaction.mock.calls.length).toBe(0);
      expect(await readFile(evidencePath, "utf8")).toBe(evidence);
      expect(await readFile(checkpointPath, "utf8")).toBe(checkpoint);
    } finally {
      sign.mockRestore();
    }
  });
});

describe("dry-run SetOptions convergence preview (ADR-0010 D5)", () => {
  it("builds one unsigned multi-op preview transaction and submits nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-setoptions-dryrun-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "options-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          {
            alias: "admin",
            source: "external",
            publicKey: PK_ADMIN,
            options: {
              homeDomain: "new.example",
              signers: [{ type: "account", alias: "holder", weight: 2 }],
            },
          },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
      }),
      "utf8",
    );

    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const fakeRpc: CliRpcClient = {
      config: { name: "testnet", rpcUrl: "https://soroban-testnet.stellar.org" },
      getNetwork: () =>
        Promise.resolve({
          network: "testnet" as const,
          passphrase: getExpectedPassphrase("testnet"),
          protocolVersion: "23",
        }),
      getHealth: () =>
        Promise.resolve({
          status: "healthy",
          latestLedger: 1200,
          oldestLedger: 100,
          ledgerRetentionWindow: 120960,
        }),
      getLatestLedger: () =>
        Promise.resolve({
          id: "ledger-1200",
          sequence: 1200,
          protocolVersion: "23",
          closeTime: "1700001000",
        }),
      getAccountEntry: (accountId: string) =>
        Promise.resolve(observedEntry({ accountId })),
      getTrustlineEntry: () => Promise.resolve(null),
      getContractDataEntry: () => Promise.resolve(null),
      getAccountSummary: (accountId: string) =>
        Promise.resolve({
          accountId,
          sequence: "100",
          balanceStroops: "100000000",
          numSubEntries: 0,
        }),
      sendSignedTransaction: sendSpy,
      getTransactionStatus: (txHash) =>
        Promise.resolve({
          outcome: "success" as const,
          ambiguous: false,
          network: "testnet" as const,
          txHash,
          getStatus: "SUCCESS" as const,
          resultCode: "txSuccess",
          ledger: 1200,
          diagnostic: "",
        }),
    };

    const stdoutLines: string[] = [];
    const exit = await runCli(
      [
        "apply",
        manifestPath,
        "--dry-run",
        "--rpc-url",
        "https://soroban-testnet.stellar.org",
        "--json",
      ],
      { stdout: (line) => stdoutLines.push(line), stderr: () => undefined },
      { env: {}, createRpcClient: () => fakeRpc },
    );

    expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy).not.toHaveBeenCalled();
    const payload = JSON.parse(stdoutLines.join("\n")) as {
      unsignedTransactions?: {
        stepId: string;
        status: string;
        transactions: { operationType: string; signed: boolean; submitted: boolean }[];
      }[];
    };
    const preview = payload.unsignedTransactions?.find(
      (entry) => entry.stepId === "account-options:admin",
    );
    expect(preview?.status).toBe("built");
    expect(preview?.transactions).toHaveLength(1);
    expect(preview?.transactions[0]?.signed).toBe(false);
    expect(preview?.transactions[0]?.submitted).toBe(false);
  });

  it.each([
    { observation: "missing", entry: null, status: "deferred", exitCode: CLI_EXIT_CODES.SUCCESS },
    { observation: "mismatched", entry: observedEntry({ accountId: PK_OTHER }), status: "failed", exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR },
  ])("marks a $observation account preview as $status when funding is pending", async ({ entry, status, exitCode }) => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-setoptions-dryrun-deferred-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "options-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          {
            alias: "admin",
            source: "derived",
            funding: { method: "friendbot" },
            options: { homeDomain: "new.example" },
          },
        ],
      }),
      "utf8",
    );

    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const fakeRpc: CliRpcClient = {
      config: { name: "testnet", rpcUrl: "https://soroban-testnet.stellar.org" },
      getNetwork: () =>
        Promise.resolve({
          network: "testnet" as const,
          passphrase: getExpectedPassphrase("testnet"),
          protocolVersion: "23",
        }),
      getHealth: () =>
        Promise.resolve({
          status: "healthy",
          latestLedger: 1200,
          oldestLedger: 100,
          ledgerRetentionWindow: 120960,
        }),
      getLatestLedger: () =>
        Promise.resolve({
          id: "ledger-1200",
          sequence: 1200,
          protocolVersion: "23",
          closeTime: "1700001000",
        }),
      // The initial observation schedules funding. The second is the preview.
      getAccountEntry: vi.fn<() => Promise<DecodedAccountEntry | null>>()
        .mockResolvedValueOnce(null)
        .mockResolvedValue(entry),
      getTrustlineEntry: () => Promise.resolve(null),
      getContractDataEntry: () => Promise.resolve(null),
      getAccountSummary: (accountId: string) =>
        Promise.resolve({
          accountId,
          sequence: "100",
          balanceStroops: "100000000",
          numSubEntries: 0,
        }),
      sendSignedTransaction: sendSpy,
      getTransactionStatus: (txHash) =>
        Promise.resolve({
          outcome: "success" as const,
          ambiguous: false,
          network: "testnet" as const,
          txHash,
          getStatus: "SUCCESS" as const,
          resultCode: "txSuccess",
          ledger: 1200,
          diagnostic: "",
        }),
    };

    const stdoutLines: string[] = [];
    const exit = await runCli(
      [
        "apply",
        manifestPath,
        "--dry-run",
        "--rpc-url",
        "https://soroban-testnet.stellar.org",
        "--json",
      ],
      { stdout: (line) => stdoutLines.push(line), stderr: () => undefined },
      {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => fakeRpc,
      },
    );

    expect(exit).toBe(exitCode);
    expect(sendSpy).not.toHaveBeenCalled();
    const payload = JSON.parse(stdoutLines.join("\n")) as {
      unsignedTransactions?: { stepId: string; status: string }[];
    };
    const preview = payload.unsignedTransactions?.find(
      (entry) => entry.stepId === "account-options:admin",
    );
    expect(preview?.status).toBe(status);
  });
});
