import { Keypair, Networks, Transaction, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TX_POLL_INTERVAL_MS,
  DEFAULT_TX_POLL_MAX_ATTEMPTS,
  DEFAULT_TX_POLL_TIMEOUT_MS,
  ExternalSignerUnsupportedError,
  InvalidInputError,
  MAX_SEND_TRANSACTION_RETRIES,
  MAX_TX_POLL_ATTEMPTS,
  MAX_TX_POLL_INTERVAL_MS,
  MAX_TX_POLL_TIMEOUT_MS,
  MainnetRefusedError,
  PaymentOptInRequiredError,
  RpcRequestError,
  UnsupportedNetworkError,
  buildClassicOperationsTransaction,
  buildCreateClaimableBalanceTransaction,
  buildCreateAccountTransaction,
  buildOfferTransaction,
  buildPaymentTransaction,
  buildSetOptionsTransaction,
  deriveAccountPublicKey,
  isChangeTrustLowReserveResult,
  signTransactionInMemory,
  type SupportedNetwork,
  type TransactionSignerInput,
} from "../src/index.js";
import { createRpcClientWithAdapter, type RpcServerAdapter } from "../src/rpc-client.js";

// Test-only seed vector defined in ADR-0001 §3.2 (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeBaseRpcAdapter(
  network: "quickstart" | "testnet" | "futurenet",
  overrides: Partial<RpcServerAdapter> = {},
): RpcServerAdapter {
  const passphrase =
    network === "quickstart"
      ? Networks.STANDALONE
      : network === "testnet"
        ? Networks.TESTNET
        : Networks.FUTURENET;
  return {
    getHealth: () =>
      Promise.resolve({
        status: "healthy",
        latestLedger: 300,
        oldestLedger: 1,
        ledgerRetentionWindow: 1000,
      }),
    getNetwork: () =>
      Promise.resolve({
        passphrase,
        protocolVersion: "23",
      }),
    getLatestLedger: () => Promise.reject(new Error("Unexpected getLatestLedger")),
    getLedgerEntries: () => Promise.resolve({ latestLedger: 300, entries: [] }),
    ...overrides,
  };
}

function makeTxResultXdr(
  variant: "txSuccess" | "txBadSeq" | "txFailed",
): xdr.TransactionResult {
  if (variant === "txSuccess") {
    return new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: xdr.TransactionResultExt.v0(),
    });
  }
  if (variant === "txFailed") {
    return new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txFailed([]),
      ext: xdr.TransactionResultExt.v0(),
    });
  }
  return new xdr.TransactionResult({
    feeCharged: 100n,
    result: xdr.TransactionResultResult.txBadSeq(),
    ext: xdr.TransactionResultExt.v0(),
  });
}

describe("packages/stellar in-memory signing and bounded RPC submission (P2-2)", () => {
  it("identifies a ChangeTrust reserve failure from exact failed-transaction XDR", () => {
    const resultFor = (operation: xdr.OperationResultTr): string =>
      new xdr.TransactionResult({
        feeCharged: 100n,
        result: xdr.TransactionResultResult.txFailed([xdr.OperationResult.opInner(operation)]),
        ext: xdr.TransactionResultExt.v0(),
      }).toXdr("base64");
    expect(isChangeTrustLowReserveResult(resultFor(
      xdr.OperationResultTr.changeTrust(xdr.ChangeTrustResult.changeTrustLowReserve()),
    ))).toBe(true);
    expect(isChangeTrustLowReserveResult(resultFor(
      xdr.OperationResultTr.setOptions(xdr.SetOptionsResult.setOptionsLowReserve()),
    ))).toBe(false);
    expect(isChangeTrustLowReserveResult(makeTxResultXdr("txSuccess").toXdr("base64"))).toBe(false);
    expect(isChangeTrustLowReserveResult("malformed")).toBe(false);
  });

  it("signs unsigned single-op and multi-op transactions in memory via reseed-kdf-v1 without exposing secrets or claiming threshold authorization", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const issuer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "issuer",
    });
    const recipientPk = Keypair.random().publicKey();

    const unsigned = await buildClassicOperationsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "40" },
      operations: [
        { kind: "createAccount", destination: recipientPk, startingBalance: "15" },
        {
          kind: "setOptions",
          homeDomain: "signed.reseed.test",
          operationSource: issuer.publicKey,
        },
      ],
    });

    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: unsigned.transactionXdr,
      signers: [
        { kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED },
        { kind: "derived", alias: "issuer", rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet" },
        // Duplicate signer entry should be deduplicated deterministically.
        { kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED },
      ],
    });

    expect(signed.signed).toBe(true);
    expect(signed.submitted).toBe(false);
    expect(signed.authorizationVerified).toBe(false);
    expect(signed.network).toBe("testnet");
    expect(signed.networkPassphrase).toBe(Networks.TESTNET);
    expect(signed.sourceAccount).toBe(deployer.publicKey);
    expect(signed.transactionSequence).toBe("41");
    expect(signed.operationCount).toBe(2);
    expect(signed.operationTypes).toEqual(["createAccount", "setOptions"]);
    expect(signed.signerPublicKeys).toEqual([deployer.publicKey, issuer.publicKey]);
    expect(signed.signatureCount).toBe(2);
    expect(signed.txHash).toMatch(/^[0-9a-f]{64}$/);

    // Verify envelope XDR signatures against SDK without ever exposing private keys in DTO.
    const sdkTx = new Transaction(signed.transactionXdr, Networks.TESTNET);
    expect(Buffer.from(sdkTx.hash()).toString("hex")).toBe(signed.txHash);
    expect(sdkTx.signatures).toHaveLength(2);

    const serialized = JSON.stringify(signed);
    expect(serialized).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(serialized).not.toMatch(/(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/);
    expect(JSON.parse(serialized)).toEqual(signed);
  });

  it("rejects mainnet, cross-network signers, malformed XDR, empty signers, and external signers cleanly", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "deployer",
    });
    const destPk = Keypair.random().publicKey();
    const unsigned = await buildCreateAccountTransaction({
      network: "quickstart",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "1" },
      destination: destPk,
      startingBalance: "10",
    });

    for (const mainnetName of ["mainnet", "pubnet", "public", "MAINNET"]) {
      expect(() =>
        signTransactionInMemory({
          network: mainnetName as SupportedNetwork,
          transactionXdr: unsigned.transactionXdr,
          signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
        }),
      ).toThrow(MainnetRefusedError);
    }

    expect(() =>
      signTransactionInMemory({
        network: "devnet" as SupportedNetwork,
        transactionXdr: unsigned.transactionXdr,
        signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
      }),
    ).toThrow(UnsupportedNetworkError);

    expect(() =>
      signTransactionInMemory({
        network: "quickstart",
        transactionXdr: unsigned.transactionXdr,
        signers: [
          { kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet" },
        ],
      }),
    ).toThrow(InvalidInputError);

    expect(() =>
      signTransactionInMemory({
        network: "quickstart",
        transactionXdr: unsigned.transactionXdr,
        signers: [],
      }),
    ).toThrow(InvalidInputError);

    expect(() =>
      signTransactionInMemory({
        network: "quickstart",
        transactionXdr: "not-valid-base64!",
        signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
      }),
    ).toThrow(InvalidInputError);

    // External signers abort with typed ExternalSignerUnsupportedError before derivation/signing.
    const externalPk = Keypair.random().publicKey();
    try {
      signTransactionInMemory({
        network: "quickstart",
        transactionXdr: unsigned.transactionXdr,
        signers: [{ kind: "external", publicKey: externalPk, alias: "treasury" }],
      });
      throw new Error("Expected ExternalSignerUnsupportedError");
    } catch (error) {
      expect(error).toBeInstanceOf(ExternalSignerUnsupportedError);
      const extErr = error as ExternalSignerUnsupportedError;
      expect(extErr.code).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
      expect(extErr.publicKey).toBe(externalPk);
      expect(extErr.alias).toBe("treasury");
      expect(extErr.message).toContain(externalPk);
      expect(extErr.message).toContain("treasury");
    }
  });

  it("requires independent create authorization while allowing claim receipts", async () => {
    const signer = { kind: "derived", alias: "issuer", rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet" } as const;
    const accountId = deriveAccountPublicKey(signer).publicKey;
    const sourceAccount = { kind: "snapshot", accountId, sequence: "1" } as const;
    const common = { network: signer.network, sourceAccount };
    const create = { kind: "createClaimableBalance", asset: { type: "native" }, amount: "1",
      claimants: [{ destination: accountId, predicate: { type: "unconditional" } }] } as const;
    const built = await buildCreateClaimableBalanceTransaction({ ...common, ...create });
    const claim = { kind: "claimClaimableBalance", balanceIdHex: built.predictedBalanceIdHex } as const;
    const receipt = await buildClassicOperationsTransaction({ ...common, operations: [claim] });
    expect(signTransactionInMemory({ network: signer.network, transactionXdr: receipt.transactionXdr,
      signers: [signer] }).operationTypes).toEqual(["claimClaimableBalance"]);
    const input = { network: signer.network, transactionXdr: built.transactionXdr, signers: [signer] };
    expect(() => signTransactionInMemory(input)).toThrow(PaymentOptInRequiredError);
    const signed = signTransactionInMemory({ ...input, allowPayments: true });
    const send = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>();
    const client = createRpcClientWithAdapter("testnet", makeBaseRpcAdapter("testnet", { sendTransaction: send }));
    const submission = { signedTransactionXdr: signed.transactionXdr };
    await expect(client.sendSignedTransaction(submission)).rejects.toThrow(PaymentOptInRequiredError);
    await expect(client.submitAndPollTransaction({ ...submission, allowPayments: false }))
      .rejects.toThrow(PaymentOptInRequiredError);
    expect(send).not.toHaveBeenCalled();
    await expect(buildClassicOperationsTransaction({ ...common, operations: [claim, create] }))
      .rejects.toThrow(/allowPayments/);
  });

  it("requires offer opt-in separately at signing and both submission entry points", async () => {
    const signer = { kind: "derived", alias: "seller", rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet" } as const;
    const accountId = deriveAccountPublicKey(signer).publicKey;
    const send = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>();
    const client = createRpcClientWithAdapter("testnet", makeBaseRpcAdapter("testnet", { sendTransaction: send }));
    const variants = [
      { kind: "manageSellOffer", amount: "1", offerId: "0" },
      { kind: "manageBuyOffer", buyAmount: "0", offerId: "23" },
      { kind: "createPassiveSellOffer", amount: "2" },
    ] as const;
    for (const variant of variants) {
      const built = await buildOfferTransaction({
        ...variant, network: "testnet", sourceAccount: { kind: "snapshot", accountId, sequence: "1" },
        price: { n: 1, d: 2 }, selling: { type: "issued", code: "SALE", issuer: accountId },
        buying: { type: "native" },
      });
      const input = { network: signer.network, transactionXdr: built.transactionXdr, signers: [signer] };
      expect(() => signTransactionInMemory(input)).toThrow(PaymentOptInRequiredError);
      const signed = signTransactionInMemory({ ...input, allowPayments: true });
      expect(signed.operationTypes).toEqual([variant.kind]);
      const submission = { signedTransactionXdr: signed.transactionXdr };
      await expect(client.sendSignedTransaction(submission)).rejects.toThrow(PaymentOptInRequiredError);
      await expect(client.submitAndPollTransaction({ ...submission, allowPayments: false }))
        .rejects.toThrow(PaymentOptInRequiredError);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("scrubs secrets from errors and refuses payment signing/submission without explicit allowPayments: true", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const destPk = Keypair.random().publicKey();

    // Test-only secret-shaped seed rejected by derivation and scrubbed in errors.
    const testOnlySecretShape = Keypair.random().secret();
    const unsignedOption = await buildSetOptionsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "1" },
      homeDomain: "secret-check.test",
    });
    try {
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedOption.transactionXdr,
        signers: [{ kind: "derived", alias: "deployer", rootSeed: testOnlySecretShape }],
      });
      throw new Error("Expected InvalidInputError");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidInputError);
      expect((error as Error).message).not.toContain(testOnlySecretShape);
    }

    // Build an unsigned payment XDR; both signer and submitter must enforce allowPayments: true independently.
    const unsignedPayment = await buildPaymentTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "5" },
      destination: destPk,
      asset: { type: "native" },
      amount: "10",
    });

    expect(() =>
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedPayment.transactionXdr,
        signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
      }),
    ).toThrow(PaymentOptInRequiredError);

    const signedPayment = signTransactionInMemory({
      network: "testnet",
      transactionXdr: unsignedPayment.transactionXdr,
      allowPayments: true,
      signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
    });

    const sendSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>();
    const rpcClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", { sendTransaction: sendSpy }),
    );

    // Even a validly pre-signed payment must fail BEFORE calling sendTransaction when allowPayments is omitted.
    await expect(
      rpcClient.sendSignedTransaction({ signedTransactionXdr: signedPayment.transactionXdr }),
    ).rejects.toThrow(PaymentOptInRequiredError);
    await expect(
      rpcClient.submitAndPollTransaction({ signedTransactionXdr: signedPayment.transactionXdr }),
    ).rejects.toThrow(PaymentOptInRequiredError);
    expect(sendSpy).not.toHaveBeenCalled();

    // Unsigned envelopes must also be rejected before calling sendTransaction.
    await expect(
      rpcClient.sendSignedTransaction({ signedTransactionXdr: unsignedOption.transactionXdr }),
    ).rejects.toThrow(InvalidInputError);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("handles sendTransaction PENDING/DUPLICATE/ERROR/TRY_AGAIN_LATER/transport errors conservatively with zero auto-resubmission", async () => {
    expect(MAX_SEND_TRANSACTION_RETRIES).toBe(0);

    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "deployer",
    });
    const unsigned = await buildSetOptionsTransaction({
      network: "quickstart",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "20" },
      homeDomain: "send-tests.reseed",
    });
    const signed = signTransactionInMemory({
      network: "quickstart",
      transactionXdr: unsigned.transactionXdr,
      signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
    });

    // 1. TRY_AGAIN_LATER -> classified as unknown, zero retries.
    const tryAgainSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "TRY_AGAIN_LATER",
        hash: signed.txHash,
        latestLedger: 120,
        latestLedgerCloseTime: 1_700_000_000,
      }),
    );
    const tryAgainClient = createRpcClientWithAdapter(
      "quickstart",
      makeBaseRpcAdapter("quickstart", { sendTransaction: tryAgainSpy }),
    );
    const tryAgainRes = await tryAgainClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(tryAgainSpy).toHaveBeenCalledTimes(1);
    expect(tryAgainRes.outcome).toBe("unknown");
    expect(tryAgainRes.ambiguous).toBe(true);
    expect(tryAgainRes.resubmissionProhibited).toBe(true);
    expect(tryAgainRes.txHash).toBe(signed.txHash);
    expect(tryAgainRes.sendAttempts).toBe(1);
    expect(tryAgainRes.pollAttempts).toBe(0);
    expect(tryAgainRes.sendStatus).toBe("TRY_AGAIN_LATER");

    // 2. ERROR with usable TransactionResult -> failed (non-ambiguous).
    const errorWithResultClient = createRpcClientWithAdapter(
      "quickstart",
      makeBaseRpcAdapter("quickstart", {
        sendTransaction: () =>
          Promise.resolve({
            status: "ERROR",
            hash: signed.txHash,
            latestLedger: 121,
            latestLedgerCloseTime: 1_700_000_005,
            errorResult: makeTxResultXdr("txBadSeq"),
          }),
      }),
    );
    const failedRes = await errorWithResultClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(failedRes.outcome).toBe("failed");
    expect(failedRes.ambiguous).toBe(false);
    expect(failedRes.sendStatus).toBe("ERROR");
    expect(failedRes.resultCode).toBe("txBadSeq");
    expect(failedRes.resultXdr).toBeTruthy();

    // 3. ERROR without reliable TransactionResult -> conservatively classified as unknown.
    const errorIncompleteClient = createRpcClientWithAdapter(
      "quickstart",
      makeBaseRpcAdapter("quickstart", {
        sendTransaction: () =>
          Promise.resolve({
            status: "ERROR",
            hash: signed.txHash,
            latestLedger: 122,
            latestLedgerCloseTime: 1_700_000_010,
          }),
      }),
    );
    const incompleteErrRes = await errorIncompleteClient.sendSignedTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(incompleteErrRes.outcome).toBe("unknown");
    expect(incompleteErrRes.ambiguous).toBe(true);
    expect(incompleteErrRes.txHash).toBe(signed.txHash);

    // 4. Transport/timeout failure during sendTransaction -> unknown with sanitized message, zero retries.
    const secretInTransport = Keypair.random().secret();
    const transportSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.reject(
        new Error(
          `ETIMEDOUT connecting to https://user:pass@rpc.example/rpc?key=1 Bearer tok123 ${secretInTransport}`,
        ),
      ),
    );
    const transportClient = createRpcClientWithAdapter(
      "quickstart",
      makeBaseRpcAdapter("quickstart", { sendTransaction: transportSpy }),
    );
    const transportRes = await transportClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(transportSpy).toHaveBeenCalledTimes(1);
    expect(transportRes.outcome).toBe("unknown");
    expect(transportRes.ambiguous).toBe(true);
    expect(transportRes.resubmissionProhibited).toBe(true);
    expect(transportRes.txHash).toBe(signed.txHash);
    expect(transportRes.diagnostic).not.toContain(secretInTransport);
    expect(transportRes.diagnostic).not.toContain("tok123");
    expect(transportRes.diagnostic).not.toContain("user:pass");
    expect(transportRes.diagnostic).not.toContain("?key=1");

    // 5. sendSignedTransaction single-shot PENDING and DUPLICATE preserve pending without calling getTransaction.
    for (const status of ["PENDING", "DUPLICATE"] as const) {
      const getTxSpy = vi.fn<NonNullable<RpcServerAdapter["getTransaction"]>>();
      const c = createRpcClientWithAdapter(
        "quickstart",
        makeBaseRpcAdapter("quickstart", {
          sendTransaction: () =>
            Promise.resolve({
              status,
              hash: signed.txHash,
              latestLedger: 125,
              latestLedgerCloseTime: 1_700_000_020,
            }),
          getTransaction: getTxSpy,
        }),
      );
      const res = await c.sendSignedTransaction({ signedTransactionXdr: signed.transactionXdr });
      expect(res.outcome).toBe("pending");
      expect(res.ambiguous).toBe(true);
      expect(res.sendStatus).toBe(status);
      expect(res.pollAttempts).toBe(0);
      expect(getTxSpy).not.toHaveBeenCalled();
    }
  });

  it("polls after PENDING and DUPLICATE to SUCCESS, FAILED, NOT_FOUND bounds, timeout, and RPC error", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const unsigned = await buildSetOptionsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "50" },
      homeDomain: "poll.reseed.test",
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: unsigned.transactionXdr,
      allowPayments: false,
      signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    const signedSdkTx = new Transaction(signed.transactionXdr, Networks.TESTNET);
    const envXdr = signedSdkTx.toEnvelope();

    // 1. PENDING -> NOT_FOUND -> SUCCESS
    let pollCountSuccess = 0;
    const sendOnceSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "PENDING",
        hash: signed.txHash,
        latestLedger: 200,
        latestLedgerCloseTime: 1_700_000_100,
      }),
    );
    const successClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: sendOnceSpy,
        getTransaction: (hash) => {
          pollCountSuccess++;
          if (pollCountSuccess === 1) {
            return Promise.resolve({
              status: "NOT_FOUND" as never,
              txHash: hash,
              latestLedger: 200,
              latestLedgerCloseTime: 1_700_000_100,
              oldestLedger: 1,
              oldestLedgerCloseTime: 1_699_990_000,
            });
          }
          return Promise.resolve({
            status: "SUCCESS" as never,
            txHash: hash,
            latestLedger: 201,
            latestLedgerCloseTime: 1_700_000_105,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 201,
            createdAt: 1_700_000_105,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
            resultXdr: makeTxResultXdr("txSuccess"),
            resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
            events: { transactionEventsXdr: [], contractEventsXdr: [] },
          });
        },
      }),
      {},
      { sleep: () => Promise.resolve(), now: () => 1_000 },
    );

    const successRes = await successClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
      pollIntervalMs: 100,
      maxPollAttempts: 5,
      timeoutMs: 5_000,
    });
    expect(sendOnceSpy).toHaveBeenCalledTimes(1);
    expect(successRes.outcome).toBe("success");
    expect(successRes.ambiguous).toBe(false);
    expect(successRes.sendAttempts).toBe(1);
    expect(successRes.pollAttempts).toBe(2);
    expect(successRes.sendStatus).toBe("PENDING");
    expect(successRes.getStatus).toBe("SUCCESS");
    expect(successRes.ledger).toBe(201);
    expect(successRes.resultCode).toBe("txSuccess");
    expect(successRes.resultXdr).toBeTruthy();
    expect(successRes.envelopeXdr).toBe(signed.transactionXdr);

    // 2. DUPLICATE -> NOT_FOUND -> FAILED (reliable resultXdr)
    let pollCountFail = 0;
    const dupFailSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "DUPLICATE",
        hash: signed.txHash,
        latestLedger: 205,
        latestLedgerCloseTime: 1_700_000_110,
      }),
    );
    const failClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: dupFailSpy,
        getTransaction: (hash) => {
          pollCountFail++;
          if (pollCountFail === 1) {
            return Promise.resolve({
              status: "NOT_FOUND" as never,
              txHash: hash,
              latestLedger: 205,
              latestLedgerCloseTime: 1_700_000_110,
              oldestLedger: 1,
              oldestLedgerCloseTime: 1_699_990_000,
            });
          }
          return Promise.resolve({
            status: "FAILED" as never,
            txHash: hash,
            latestLedger: 206,
            latestLedgerCloseTime: 1_700_000_115,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 206,
            createdAt: 1_700_000_115,
            applicationOrder: 2,
            feeBump: false,
            envelopeXdr: envXdr,
            resultXdr: makeTxResultXdr("txFailed"),
            resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
            events: { transactionEventsXdr: [], contractEventsXdr: [] },
          });
        },
      }),
      {},
      { sleep: () => Promise.resolve(), now: () => 2_000 },
    );

    const failRes = await failClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
      pollIntervalMs: 50,
      maxPollAttempts: 4,
    });
    expect(dupFailSpy).toHaveBeenCalledTimes(1);
    expect(failRes.outcome).toBe("failed");
    expect(failRes.ambiguous).toBe(false);
    expect(failRes.pollAttempts).toBe(2);
    expect(failRes.sendStatus).toBe("DUPLICATE");
    expect(failRes.getStatus).toBe("FAILED");
    expect(failRes.resultCode).toBe("txFailed");

    // 3. Exhausting maxPollAttempts with NOT_FOUND -> pending (never claims tx wasn't submitted, zero resubmission).
    const boundedSendSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "PENDING",
        hash: signed.txHash,
        latestLedger: 210,
        latestLedgerCloseTime: 1_700_000_120,
      }),
    );
    const boundedGetSpy = vi.fn<NonNullable<RpcServerAdapter["getTransaction"]>>((hash) =>
      Promise.resolve({
        status: "NOT_FOUND" as never,
        txHash: hash,
        latestLedger: 211,
        latestLedgerCloseTime: 1_700_000_125,
        oldestLedger: 1,
        oldestLedgerCloseTime: 1_699_990_000,
      }),
    );
    const boundedClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: boundedSendSpy,
        getTransaction: boundedGetSpy,
      }),
      {},
      { sleep: () => Promise.resolve(), now: () => 0 },
    );

    const pendingExhausted = await boundedClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
      pollIntervalMs: 10,
      maxPollAttempts: 3,
      timeoutMs: 10_000,
    });
    expect(boundedSendSpy).toHaveBeenCalledTimes(1);
    expect(boundedGetSpy).toHaveBeenCalledTimes(3);
    expect(pendingExhausted.outcome).toBe("pending");
    expect(pendingExhausted.ambiguous).toBe(true);
    expect(pendingExhausted.resubmissionProhibited).toBe(true);
    expect(pendingExhausted.pollAttempts).toBe(3);
    expect(pendingExhausted.getStatus).toBe("NOT_FOUND");
    expect(pendingExhausted.diagnostic).toContain("not proof");

    // 4. Timeout exhaustion (simulated clock) stops cleanly before maxPollAttempts.
    let clockMs = 0;
    const timeoutGetSpy = vi.fn<NonNullable<RpcServerAdapter["getTransaction"]>>((hash) =>
      Promise.resolve({
        status: "NOT_FOUND" as never,
        txHash: hash,
        latestLedger: 220,
        latestLedgerCloseTime: 1_700_000_130,
        oldestLedger: 1,
        oldestLedgerCloseTime: 1_699_990_000,
      }),
    );
    const timeoutClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: () =>
          Promise.resolve({
            status: "PENDING",
            hash: signed.txHash,
            latestLedger: 220,
            latestLedgerCloseTime: 1_700_000_130,
          }),
        getTransaction: timeoutGetSpy,
      }),
      {},
      {
        sleep: (ms) => {
          clockMs += ms;
          return Promise.resolve();
        },
        now: () => clockMs,
      },
    );

    const timeoutRes = await timeoutClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
      pollIntervalMs: 100,
      maxPollAttempts: 20,
      timeoutMs: 250,
    });
    expect(timeoutRes.outcome).toBe("pending");
    expect(timeoutRes.ambiguous).toBe(true);
    expect(timeoutRes.resubmissionProhibited).toBe(true);
    expect(clockMs).toBe(250);
    expect(timeoutRes.pollAttempts).toBe(4); // polls at t=0, 100, 200, 250 -> stops cleanly

    // 5. RPC error during polling -> stops immediately as unknown, preserves txHash, zero resubmission.
    const pollErrSendSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "PENDING",
        hash: signed.txHash,
        latestLedger: 230,
        latestLedgerCloseTime: 1_700_000_140,
      }),
    );
    const pollErrClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: pollErrSendSpy,
        getTransaction: () => Promise.reject(new Error("RPC 503 during poll")),
      }),
    );
    const pollErrRes = await pollErrClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
      pollIntervalMs: 10,
      maxPollAttempts: 5,
    });
    expect(pollErrSendSpy).toHaveBeenCalledTimes(1);
    expect(pollErrRes.outcome).toBe("unknown");
    expect(pollErrRes.ambiguous).toBe(true);
    expect(pollErrRes.txHash).toBe(signed.txHash);
    expect(pollErrRes.pollAttempts).toBe(1);

    // 5b. FAILED without reliable resultXdr during polling -> conservatively classified as unknown.
    const incompleteFailClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: () =>
          Promise.resolve({
            status: "PENDING",
            hash: signed.txHash,
            latestLedger: 235,
            latestLedgerCloseTime: 1_700_000_145,
          }),
        getTransaction: (hash) =>
          Promise.resolve({
            status: "FAILED" as never,
            txHash: hash,
            latestLedger: 236,
            latestLedgerCloseTime: 1_700_000_150,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 236,
            createdAt: 1_700_000_150,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
          } as never),
      }),
    );
    const incompleteFailRes = await incompleteFailClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(incompleteFailRes.outcome).toBe("unknown");
    expect(incompleteFailRes.ambiguous).toBe(true);
    expect(incompleteFailRes.resubmissionProhibited).toBe(true);
    expect(incompleteFailRes.txHash).toBe(signed.txHash);

    // 6. Validate polling limits and exported constants.
    expect(DEFAULT_TX_POLL_INTERVAL_MS).toBe(1_000);
    expect(DEFAULT_TX_POLL_MAX_ATTEMPTS).toBe(30);
    expect(DEFAULT_TX_POLL_TIMEOUT_MS).toBe(30_000);
    for (const badOpts of [
      { pollIntervalMs: -1 },
      { pollIntervalMs: MAX_TX_POLL_INTERVAL_MS + 1 },
      { maxPollAttempts: 0 },
      { maxPollAttempts: MAX_TX_POLL_ATTEMPTS + 1 },
      { timeoutMs: 0 },
      { timeoutMs: MAX_TX_POLL_TIMEOUT_MS + 1 },
    ]) {
      await expect(
        boundedClient.submitAndPollTransaction({
          signedTransactionXdr: signed.transactionXdr,
          ...badOpts,
        }),
      ).rejects.toThrow(InvalidInputError);
    }

    // Mainnet refusal guard on RPC client directly.
    await expect(
      boundedClient.getTransactionStatus("not-a-hash"),
    ).rejects.toThrow(InvalidInputError);

    // Incomplete adapter missing sendTransaction throws RpcRequestError cleanly.
    const incompleteAdapterClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet"),
    );
    await expect(
      incompleteAdapterClient.sendSignedTransaction({ signedTransactionXdr: signed.transactionXdr }),
    ).rejects.toThrow(RpcRequestError);
    await expect(
      incompleteAdapterClient.getTransactionStatus(signed.txHash),
    ).rejects.toThrow(RpcRequestError);
  });

  it("checks exported TransactionSignerInput runtime type rejection without leaking secrets", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "deployer",
    });
    const unsigned = await buildSetOptionsTransaction({
      network: "quickstart",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "9" },
      homeDomain: "runtime.reseed",
    });
    expect(() =>
      signTransactionInMemory({
        network: "quickstart",
        transactionXdr: unsigned.transactionXdr,
        signers: [{ kind: "kms" } as unknown as TransactionSignerInput],
      }),
    ).toThrow(InvalidInputError);
  });

  it("scrubs single and multiple supplied rootSeeds from messages, stacks, and nested causes while preserving typed error subclasses", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const destPk = Keypair.random().publicKey();

    const testOnlySeedA = "test-only-seed-alpha-never-use-in-prod-1234";
    const testOnlySeedB = "test-only-seed-beta-never-use-in-prod-5678";

    const unsignedOption = await buildSetOptionsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "10" },
      homeDomain: "scrub.reseed.test",
    });

    // 1. Multiple supplied rootSeeds scrubbed while ExternalSignerUnsupportedError class & publicKey are preserved.
    const externalPk = Keypair.random().publicKey();
    try {
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedOption.transactionXdr,
        signers: [
          { kind: "derived", alias: "deployer", rootSeed: testOnlySeedA },
          { kind: "derived", alias: "issuer", rootSeed: testOnlySeedB },
          {
            kind: "external",
            publicKey: externalPk,
            alias: `alias-with-${testOnlySeedA}-and-${testOnlySeedB}`,
          },
        ],
      });
      throw new Error("Expected ExternalSignerUnsupportedError");
    } catch (error) {
      expect(error).toBeInstanceOf(ExternalSignerUnsupportedError);
      const extErr = error as ExternalSignerUnsupportedError;
      expect(extErr.code).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
      expect(extErr.publicKey).toBe(externalPk);
      expect(extErr.alias).not.toContain(testOnlySeedA);
      expect(extErr.alias).not.toContain(testOnlySeedB);
      expect(extErr.message).not.toContain(testOnlySeedA);
      expect(extErr.message).not.toContain(testOnlySeedB);
      expect(extErr.stack ?? "").not.toContain(testOnlySeedA);
      expect(extErr.stack ?? "").not.toContain(testOnlySeedB);
    }

    // 2. PaymentOptInRequiredError preserves its typed class and code when rootSeed is also present.
    const unsignedPayment = await buildPaymentTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "11" },
      destination: destPk,
      asset: { type: "native" },
      amount: "5",
    });
    try {
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedPayment.transactionXdr,
        signers: [{ kind: "derived", alias: "deployer", rootSeed: testOnlySeedA }],
      });
      throw new Error("Expected PaymentOptInRequiredError");
    } catch (error) {
      expect(error).toBeInstanceOf(PaymentOptInRequiredError);
      expect((error as PaymentOptInRequiredError).code).toBe("PAYMENT_OPT_IN_REQUIRED");
      expect((error as Error).message).not.toContain(testOnlySeedA);
      expect((error as Error).stack ?? "").not.toContain(testOnlySeedA);
    }

    // 3. Integration-level regression test: force a real signing failure inside
    // Transaction.prototype.sign carrying both supplied rootSeeds and generic secrets
    // across message, stack, and nested causes, exercising signTransactionInMemory()'s catch path.
    const testOnlyRawSecretShape = Keypair.random().secret();
    const leakedBearerToken = "tok_test_secret_9999";
    const leakedRpcUrl = "https://rpcuser:rpcpass@rpc.example.invalid/rpc?apikey=secret99";

    const deepCause = new Error(
      `deep cause leaked ${testOnlySeedB} and ${testOnlyRawSecretShape}`,
    );
    deepCause.stack = `Error: deep ${testOnlySeedB} ${leakedRpcUrl}\n    at deepFrame (signing.ts:1:1)`;

    const midCause = new Error(
      `mid cause leaked ${testOnlySeedA} Bearer ${leakedBearerToken}`,
      { cause: deepCause },
    );
    midCause.stack = `Error: mid ${testOnlySeedA} ${testOnlySeedB}\n    at midFrame (signing.ts:2:2)`;

    const boundaryFailure = new ExternalSignerUnsupportedError(externalPk, "custody-signer");
    Object.defineProperty(boundaryFailure, "message", {
      value: `signing failed for ${testOnlySeedA}, ${testOnlySeedB}, ${testOnlyRawSecretShape}, Bearer ${leakedBearerToken}, ${leakedRpcUrl}`,
      configurable: true,
      writable: true,
    });
    boundaryFailure.stack = `ExternalSignerUnsupportedError: ${testOnlySeedA} ${testOnlySeedB}\n    at signFrame (signing.ts:3:3)`;
    Object.defineProperty(boundaryFailure, "cause", {
      value: midCause,
      configurable: true,
      writable: true,
    });

    const signSpy = vi
      .spyOn(Transaction.prototype, "sign")
      .mockImplementationOnce(() => {
        throw boundaryFailure;
      });

    try {
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedOption.transactionXdr,
        signers: [
          { kind: "derived", alias: "deployer", rootSeed: testOnlySeedA },
          { kind: "derived", alias: "issuer", rootSeed: testOnlySeedB },
        ],
      });
      throw new Error("Expected ExternalSignerUnsupportedError from mocked Transaction.prototype.sign");
    } catch (error) {
      expect(signSpy).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(ExternalSignerUnsupportedError);
      const extErr = error as ExternalSignerUnsupportedError;
      expect(extErr.code).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
      expect(extErr.publicKey).toBe(externalPk);
      expect(extErr.alias).toBe("custody-signer");

      const caughtWithCause = error as Error & {
        cause?: Error & { cause?: Error };
      };
      const surfacedTexts = [
        caughtWithCause.message,
        caughtWithCause.stack ?? "",
        caughtWithCause.cause?.message ?? "",
        caughtWithCause.cause?.stack ?? "",
        caughtWithCause.cause?.cause?.message ?? "",
        caughtWithCause.cause?.cause?.stack ?? "",
      ];

      expect(caughtWithCause.cause?.message).toBeTruthy();
      expect(caughtWithCause.cause?.cause?.message).toBeTruthy();

      for (const text of surfacedTexts) {
        expect(text).not.toContain(testOnlySeedA);
        expect(text).not.toContain(testOnlySeedB);
        expect(text).not.toContain(testOnlyRawSecretShape);
        expect(text).not.toContain(leakedBearerToken);
        expect(text).not.toContain("rpcuser:rpcpass");
        expect(text).not.toContain("apikey=secret99");
      }
    }

    // 4. Non-boundary runtime error inside signTransactionInMemory() wraps into
    // typed InvalidInputError (StellarBoundaryError) with zero leaked seeds or raw cause.
    const unexpectedErr = new Error(`unexpected crash: ${testOnlySeedA} ${testOnlySeedB}`, {
      cause: new Error(`nested raw secret: ${testOnlySeedB}`),
    });
    unexpectedErr.stack = `Error: ${testOnlySeedA}\n    at crashFrame (signing.ts:4:4)`;

    vi.spyOn(Transaction.prototype, "sign").mockImplementationOnce(() => {
      throw unexpectedErr;
    });

    try {
      signTransactionInMemory({
        network: "testnet",
        transactionXdr: unsignedOption.transactionXdr,
        signers: [
          { kind: "derived", alias: "deployer", rootSeed: testOnlySeedA },
          { kind: "derived", alias: "issuer", rootSeed: testOnlySeedB },
        ],
      });
      throw new Error("Expected InvalidInputError");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidInputError);
      expect((error as InvalidInputError).code).toBe("INVALID_INPUT");
      const errWithCause = error as Error & { cause?: unknown };
      expect(errWithCause.message).not.toContain(testOnlySeedA);
      expect(errWithCause.message).not.toContain(testOnlySeedB);
      expect(errWithCause.stack ?? "").not.toContain(testOnlySeedA);
      expect(errWithCause.stack ?? "").not.toContain(testOnlySeedB);
      expect(errWithCause.cause).toBeUndefined();
    }
  });

  it("classifies contradictory RPC status and TransactionResult XDR combinations conservatively as unknown while matching terminal outcomes stay deterministic", async () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const unsigned = await buildSetOptionsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "70" },
      homeDomain: "contradict.reseed.test",
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: unsigned.transactionXdr,
      signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    const envXdr = new Transaction(signed.transactionXdr, Networks.TESTNET).toEnvelope();

    // 1. sendTransaction status ERROR with contradictory txSuccess result -> unknown (not failed).
    const sendContradictSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "ERROR",
        hash: signed.txHash,
        latestLedger: 300,
        latestLedgerCloseTime: 1_700_000_200,
        errorResult: makeTxResultXdr("txSuccess"),
      }),
    );
    const sendContradictClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", { sendTransaction: sendContradictSpy }),
    );
    const sendContradictRes = await sendContradictClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(sendContradictSpy).toHaveBeenCalledTimes(1);
    expect(sendContradictRes.outcome).toBe("unknown");
    expect(sendContradictRes.ambiguous).toBe(true);
    expect(sendContradictRes.resubmissionProhibited).toBe(true);
    expect(sendContradictRes.sendStatus).toBe("ERROR");
    expect(sendContradictRes.resultCode).toBe("txSuccess");
    expect(sendContradictRes.pollAttempts).toBe(0);

    // 2. getTransaction SUCCESS with non-txSuccess results (txFailed, txBadSeq) -> unknown (via direct getTransactionStatus + submitAndPollTransaction).
    for (const badCode of ["txFailed", "txBadSeq"] as const) {
      const sendSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
        Promise.resolve({
          status: "PENDING",
          hash: signed.txHash,
          latestLedger: 301,
          latestLedgerCloseTime: 1_700_000_205,
        }),
      );
      const client = createRpcClientWithAdapter(
        "testnet",
        makeBaseRpcAdapter("testnet", {
          sendTransaction: sendSpy,
          getTransaction: (hash) =>
            Promise.resolve({
              status: "SUCCESS" as never,
              txHash: hash,
              latestLedger: 302,
              latestLedgerCloseTime: 1_700_000_210,
              oldestLedger: 1,
              oldestLedgerCloseTime: 1_699_990_000,
              ledger: 302,
              createdAt: 1_700_000_210,
              applicationOrder: 1,
              feeBump: false,
              envelopeXdr: envXdr,
              resultXdr: makeTxResultXdr(badCode),
              resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
              events: { transactionEventsXdr: [], contractEventsXdr: [] },
            }),
        }),
      );

      const obs = await client.getTransactionStatus(signed.txHash);
      expect(obs.outcome).toBe("unknown");
      expect(obs.ambiguous).toBe(true);
      expect(obs.getStatus).toBe("SUCCESS");
      expect(obs.resultCode).toBe(badCode);

      const polled = await client.submitAndPollTransaction({
        signedTransactionXdr: signed.transactionXdr,
      });
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(polled.outcome).toBe("unknown");
      expect(polled.ambiguous).toBe(true);
      expect(polled.resubmissionProhibited).toBe(true);
      expect(polled.getStatus).toBe("SUCCESS");
      expect(polled.resultCode).toBe(badCode);
    }

    // 3. getTransaction SUCCESS missing resultXdr -> unknown.
    const missingSuccessResultClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        getTransaction: (hash) =>
          Promise.resolve({
            status: "SUCCESS" as never,
            txHash: hash,
            latestLedger: 303,
            latestLedgerCloseTime: 1_700_000_215,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 303,
            createdAt: 1_700_000_215,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
          } as never),
      }),
    );
    const missingSuccessObs = await missingSuccessResultClient.getTransactionStatus(signed.txHash);
    expect(missingSuccessObs.outcome).toBe("unknown");
    expect(missingSuccessObs.ambiguous).toBe(true);
    expect(missingSuccessObs.getStatus).toBe("SUCCESS");

    // 4. getTransaction FAILED with contradictory txSuccess result -> unknown (not failed).
    const failedContradictSpy = vi.fn<NonNullable<RpcServerAdapter["sendTransaction"]>>(() =>
      Promise.resolve({
        status: "PENDING",
        hash: signed.txHash,
        latestLedger: 304,
        latestLedgerCloseTime: 1_700_000_220,
      }),
    );
    const failedContradictClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        sendTransaction: failedContradictSpy,
        getTransaction: (hash) =>
          Promise.resolve({
            status: "FAILED" as never,
            txHash: hash,
            latestLedger: 305,
            latestLedgerCloseTime: 1_700_000_225,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 305,
            createdAt: 1_700_000_225,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
            resultXdr: makeTxResultXdr("txSuccess"),
            resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
            events: { transactionEventsXdr: [], contractEventsXdr: [] },
          }),
      }),
    );
    const failedObs = await failedContradictClient.getTransactionStatus(signed.txHash);
    expect(failedObs.outcome).toBe("unknown");
    expect(failedObs.ambiguous).toBe(true);
    expect(failedObs.getStatus).toBe("FAILED");
    expect(failedObs.resultCode).toBe("txSuccess");

    const failedPolled = await failedContradictClient.submitAndPollTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(failedContradictSpy).toHaveBeenCalledTimes(1);
    expect(failedPolled.outcome).toBe("unknown");
    expect(failedPolled.ambiguous).toBe(true);
    expect(failedPolled.resubmissionProhibited).toBe(true);
    expect(failedPolled.getStatus).toBe("FAILED");
    expect(failedPolled.resultCode).toBe("txSuccess");

    // 5. Direct getTransactionStatus verifies matching valid SUCCESS (txSuccess) and FAILED (txBadSeq).
    const validSuccessClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        getTransaction: (hash) =>
          Promise.resolve({
            status: "SUCCESS" as never,
            txHash: hash,
            latestLedger: 306,
            latestLedgerCloseTime: 1_700_000_230,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 306,
            createdAt: 1_700_000_230,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
            resultXdr: makeTxResultXdr("txSuccess"),
            resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
            events: { transactionEventsXdr: [], contractEventsXdr: [] },
          }),
      }),
    );
    const validSuccessObs = await validSuccessClient.getTransactionStatus(signed.txHash);
    expect(validSuccessObs.outcome).toBe("success");
    expect(validSuccessObs.ambiguous).toBe(false);
    expect(validSuccessObs.resultCode).toBe("txSuccess");

    const validFailedClient = createRpcClientWithAdapter(
      "testnet",
      makeBaseRpcAdapter("testnet", {
        getTransaction: (hash) =>
          Promise.resolve({
            status: "FAILED" as never,
            txHash: hash,
            latestLedger: 307,
            latestLedgerCloseTime: 1_700_000_235,
            oldestLedger: 1,
            oldestLedgerCloseTime: 1_699_990_000,
            ledger: 307,
            createdAt: 1_700_000_235,
            applicationOrder: 1,
            feeBump: false,
            envelopeXdr: envXdr,
            resultXdr: makeTxResultXdr("txBadSeq"),
            resultMetaXdr: xdr.TransactionMeta.fromXdr("AAAAAAAAAAA=", "base64"),
            events: { transactionEventsXdr: [], contractEventsXdr: [] },
          }),
      }),
    );
    const validFailedObs = await validFailedClient.getTransactionStatus(signed.txHash);
    expect(validFailedObs.outcome).toBe("failed");
    expect(validFailedObs.ambiguous).toBe(false);
    expect(validFailedObs.resultCode).toBe("txBadSeq");
  });
});
