import { Address, Asset, Keypair, Networks, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MAX_LEDGER_ENTRIES_PER_REQUEST,
  MainnetRefusedError,
  NetworkMismatchError,
  RpcRequestError,
  StellarRpcClient,
} from "../src/index.js";
import {
  createRpcClientWithAdapter,
  type RpcServerAdapter,
} from "../src/rpc-client.js";

function createDummyLedgerHeader(): xdr.LedgerHeader {
  return new xdr.LedgerHeader({
    ledgerVersion: 23,
    previousLedgerHash: Buffer.alloc(32),
    scpValue: new xdr.StellarValue({
      txSetHash: Buffer.alloc(32),
      closeTime: 1700000000n,
      upgrades: [],
      ext: xdr.StellarValueExt.stellarValueBasic(),
    }),
    txSetResultHash: Buffer.alloc(32),
    bucketListHash: Buffer.alloc(32),
    ledgerSeq: 120,
    totalCoins: 1000n,
    feePool: 0n,
    inflationSeq: 0,
    idPool: 0n,
    baseFee: 100,
    baseReserve: 5000000,
    maxTxSetSize: 100,
    skipList: [Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(32)],
    ext: xdr.LedgerHeaderExt.v0(),
  });
}

function createFakeAdapter(overrides: Partial<RpcServerAdapter> = {}): RpcServerAdapter {
  const header = createDummyLedgerHeader();
  const metadataXdr = xdr.LedgerCloseMeta.v0(
    new xdr.LedgerCloseMetaV0({
      ledgerHeader: new xdr.LedgerHeaderHistoryEntry({
        hash: Buffer.alloc(32),
        header,
        ext: xdr.LedgerHeaderHistoryEntryExt.v0(),
      }),
      txSet: new xdr.TransactionSet({
        previousLedgerHash: Buffer.alloc(32),
        txs: [],
      }),
      txProcessing: [],
      upgradesProcessing: [],
      scpInfo: [],
    }),
  );

  return {
    getHealth: () =>
      Promise.resolve({
        status: "healthy",
        latestLedger: 120,
        oldestLedger: 1,
        ledgerRetentionWindow: 120960,
      }),
    getNetwork: () =>
      Promise.resolve({
        passphrase: Networks.TESTNET,
        protocolVersion: "23",
        friendbotUrl: "https://friendbot.stellar.org/?secret=drop",
      }),
    getLatestLedger: () =>
      Promise.resolve({
        id: "abc123",
        sequence: 120,
        protocolVersion: "23",
        closeTime: "1700000000",
        headerXdr: header,
        metadataXdr,
      }),
    getLedgerEntries: () =>
      Promise.resolve({
        latestLedger: 120,
        entries: [],
      }),
    ...overrides,
  };
}

describe("packages/stellar StellarRpcClient", () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "rejects invalid request timeout %s during construction",
    (timeoutMs) => {
      expect(() => new StellarRpcClient("quickstart", { timeoutMs })).toThrow(InvalidInputError);
    },
  );

  it("accepts both request timeout limits and an omitted timeout", () => {
    expect(() => new StellarRpcClient("quickstart")).not.toThrow();
    expect(() => new StellarRpcClient("quickstart", { timeoutMs: 1 })).not.toThrow();
    expect(() => new StellarRpcClient("quickstart", { timeoutMs: 2_147_483_647 })).not.toThrow();
  });

  it("verifies readiness, redacts friendbot query params, and validates passphrase", async () => {
    const client = createRpcClientWithAdapter("testnet", createFakeAdapter());

    const ready = await client.verifyReady();
    expect(ready.health.status).toBe("healthy");
    expect(ready.health.latestLedger).toBe(120);
    expect(ready.network).toEqual({
      network: "testnet",
      passphrase: Networks.TESTNET,
      protocolVersion: "23",
      friendbotUrl: "https://friendbot.stellar.org/",
    });
  });

  it("refuses mainnet passphrase and rejects mismatched passphrases from getNetwork()", async () => {
    const mainnetNode = createRpcClientWithAdapter(
      "testnet",
      createFakeAdapter({
        getNetwork: () =>
          Promise.resolve({
            passphrase: Networks.PUBLIC,
            protocolVersion: "23",
          }),
      }),
    );
    await expect(mainnetNode.getNetwork()).rejects.toThrow(MainnetRefusedError);

    const mismatchedNode = createRpcClientWithAdapter(
      "quickstart",
      createFakeAdapter({
        getNetwork: () =>
          Promise.resolve({
            passphrase: Networks.FUTURENET,
            protocolVersion: "23",
          }),
      }),
    );
    await expect(mismatchedNode.getNetwork()).rejects.toThrow(NetworkMismatchError);
  });

  it("normalizes numeric runtime protocolVersion and closeTime values from Stellar RPC into strings", async () => {
    const client = createRpcClientWithAdapter(
      "quickstart",
      createFakeAdapter({
        getNetwork: () =>
          Promise.resolve({
            passphrase: Networks.STANDALONE,
            protocolVersion: 30 as unknown as string,
          }),
        getLatestLedger: () =>
          Promise.resolve({
            id: "hash-30",
            sequence: 15,
            protocolVersion: 30 as unknown as string,
            closeTime: 1700000123 as unknown as string,
            headerXdr: createDummyLedgerHeader(),
            metadataXdr: xdr.LedgerCloseMeta.v0(
              new xdr.LedgerCloseMetaV0({
                ledgerHeader: new xdr.LedgerHeaderHistoryEntry({
                  hash: Buffer.alloc(32),
                  header: createDummyLedgerHeader(),
                  ext: xdr.LedgerHeaderHistoryEntryExt.v0(),
                }),
                txSet: new xdr.TransactionSet({
                  previousLedgerHash: Buffer.alloc(32),
                  txs: [],
                }),
                txProcessing: [],
                upgradesProcessing: [],
                scpInfo: [],
              }),
            ),
          }),
      }),
    );

    const net = await client.getNetwork();
    expect(net.protocolVersion).toBe("30");
    const latest = await client.getLatestLedger();
    expect(latest.protocolVersion).toBe("30");
    expect(latest.closeTime).toBe("1700000123");
  });

  it("loads account summary from base64 XDR via getLedgerEntries and returns null when absent", async () => {
    // Test-only ephemeral keypair (never funded or committed).
    const kp = Keypair.random();
    const accountKey = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: kp.xdrPublicKey() }),
    );
    const accountData = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: kp.xdrPublicKey(),
        balance: 100000000000n,
        seqNum: 42n,
        numSubEntries: 2,
        inflationDest: null,
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    );

    const foundClient = createRpcClientWithAdapter(
      "quickstart",
      createFakeAdapter({
        getLedgerEntries: () =>
          Promise.resolve({
            latestLedger: 55,
            entries: [{ key: accountKey, val: accountData, lastModifiedLedgerSeq: 54 }],
          }),
      }),
    );

    await expect(foundClient.getAccountSummary(kp.publicKey())).resolves.toEqual({
      accountId: kp.publicKey(),
      sequence: "42",
      balanceStroops: "100000000000",
      numSubEntries: 2,
    });

    const missingClient = createRpcClientWithAdapter("quickstart", createFakeAdapter());
    await expect(missingClient.getAccountSummary(kp.publicKey())).resolves.toBeNull();
  });

  it("rejects secret keys passed as account IDs without echoing the secret", async () => {
    // Test-only ephemeral keypair (never funded or committed).
    const kp = Keypair.random();
    const secret = kp.secret();
    const client = createRpcClientWithAdapter("quickstart", createFakeAdapter());

    let caught: unknown;
    try {
      await client.getAccountSummary(secret);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).not.toContain(secret);
  });

  it("chunks getLedgerEntriesBase64 at 200 keys and validates base64 LedgerKey XDR", async () => {
    // Test-only ephemeral keypair (never funded or committed).
    const kp = Keypair.random();
    const keyB64 = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: kp.xdrPublicKey() }),
    ).toXdr("base64");

    const spy = vi.fn<RpcServerAdapter["getLedgerEntries"]>(() =>
      Promise.resolve({
        latestLedger: 99,
        entries: [],
      }),
    );
    const client = createRpcClientWithAdapter("testnet", createFakeAdapter({ getLedgerEntries: spy }));

    const keys = Array.from({ length: MAX_LEDGER_ENTRIES_PER_REQUEST + 5 }, () => keyB64);
    const result = await client.getLedgerEntriesBase64(keys);

    expect(result.latestLedger).toBe(99);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0]).toHaveLength(MAX_LEDGER_ENTRIES_PER_REQUEST);
    expect(spy.mock.calls[1]).toHaveLength(5);

    await expect(client.getLedgerEntriesBase64(["not-valid-xdr"])).rejects.toThrow(
      InvalidInputError,
    );
    // Reject non-canonical base64 (whitespace padding, unpadded, non-zero trailing pad bits).
    const b64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const padCharIdx = b64Alphabet.indexOf(keyB64.charAt(keyB64.length - 3));
    const nonZeroPadKeyB64 = `${keyB64.slice(0, -3)}${b64Alphabet.charAt(padCharIdx ^ 1)}==`;
    for (const nonCanonical of [` ${keyB64}`, `${keyB64}\n`, keyB64.replace(/=+$/, ""), nonZeroPadKeyB64]) {
      await expect(client.getLedgerEntriesBase64([nonCanonical])).rejects.toThrow(InvalidInputError);
    }

    // Reject invalid runtime durability on getContractDataEntry without silently mapping to temporary.
    await expect(
      // Test-only deterministic contract ID.
      client.getContractDataEntry(StrKey.encodeContract(Buffer.alloc(32, 1)), {
        kind: "symbol",
        symbol: "Admin",
        durability: "invalid" as "persistent",
      }),
    ).rejects.toThrow(InvalidInputError);
  });

  it("sanitizes secret-shaped strings and URL credentials from RPC errors", async () => {
    // Test-only ephemeral secret string to verify redaction (never logged or committed).
    const fakeSecret = Keypair.random().secret();
    const client = createRpcClientWithAdapter(
      "testnet",
      createFakeAdapter({
        getHealth: () =>
          Promise.reject(
            new Error(
              `Failed calling https://user:pw@rpc.example.org/rpc?key=abc with ${fakeSecret}`,
            ),
          ),
      }),
    );

    let caught: unknown;
    try {
      await client.getHealth();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RpcRequestError);
    const rpcErr = caught as RpcRequestError;
    const message = rpcErr.message;
    expect(message).not.toContain(fakeSecret);
    expect(message).not.toContain("pw");
    expect(message).not.toContain("key=abc");
    expect(message).toContain("[REDACTED_SECRET]");

    expect(rpcErr.cause).toBeInstanceOf(Error);
    const cause = rpcErr.cause as Error;
    expect(cause.message).not.toContain(fakeSecret);
    expect(cause.message).not.toContain("pw");
    expect(cause.message).not.toContain("key=abc");
    expect(cause.message).toContain("[REDACTED_SECRET]");
    expect(cause.stack ?? "").not.toContain(fakeSecret);
  });

  it("exposes getLatestLedger DTO without leaking raw SDK XDR instances", async () => {
    const client = createRpcClientWithAdapter("testnet", createFakeAdapter());
    const ledger = await client.getLatestLedger();
    expect(ledger).toEqual({
      id: "abc123",
      sequence: 120,
      protocolVersion: "23",
      closeTime: "1700000000",
    });

    // Type-level smoke check ensuring RpcServerAdapter aligns with rpc.Server
    const _: (s: rpc.Server) => RpcServerAdapter = (s) => s;
    expect(typeof _).toBe("function");
  });

  it("decodes AccountEntry, TrustLineEntry, and ContractDataEntry via typed RPC helpers and handles missing entries", async () => {
    // Test-only ephemeral keypairs and deterministic contract ID.
    const accountKp = Keypair.random();
    const issuerKp = Keypair.random();
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 9));

    const accountEntryData = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: accountKp.xdrPublicKey(),
        balance: 50000000n,
        seqNum: 7n,
        numSubEntries: 1,
        inflationDest: null,
        flags: 2,
        homeDomain: "test.reseed",
        thresholds: Buffer.from([1, 1, 2, 3]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    );

    const trustlineEntryData = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId: accountKp.xdrPublicKey(),
        asset: new Asset("USDC", issuerKp.publicKey()).toTrustLineXdrObject(),
        balance: 1000n,
        limit: 500000n,
        flags: 1,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    );

    const sacInstanceData = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage: null,
          }),
        ),
      }),
    );

    const presentClient = createRpcClientWithAdapter(
      "testnet",
      createFakeAdapter({
        getLedgerEntries: (key) => {
          switch (key.type) {
            case "account":
              return Promise.resolve({
                latestLedger: 150,
                entries: [{ key, val: accountEntryData, lastModifiedLedgerSeq: 149 }],
              });
            case "trustline":
              return Promise.resolve({
                latestLedger: 150,
                entries: [{ key, val: trustlineEntryData, lastModifiedLedgerSeq: 149 }],
              });
            case "contractData":
              return Promise.resolve({
                latestLedger: 150,
                entries: [{ key, val: sacInstanceData, lastModifiedLedgerSeq: 149 }],
              });
            default:
              return Promise.resolve({ latestLedger: 150, entries: [] });
          }
        },
      }),
    );

    const decodedAccount = await presentClient.getAccountEntry(accountKp.publicKey());
    expect(decodedAccount).toEqual({
      type: "account",
      accountId: accountKp.publicKey(),
      balanceStroops: "50000000",
      sequence: "7",
      numSubEntries: 1,
      inflationDest: null,
      flags: 2,
      homeDomain: "test.reseed",
      thresholds: { masterWeight: 1, low: 1, medium: 2, high: 3 },
      signers: [],
    });

    const decodedTrustline = await presentClient.getTrustlineEntry(accountKp.publicKey(), {
      type: "issued",
      code: "USDC",
      issuer: issuerKp.publicKey(),
    });
    expect(decodedTrustline).toEqual({
      type: "trustline",
      accountId: accountKp.publicKey(),
      asset: { type: "issued", code: "USDC", issuer: issuerKp.publicKey() },
      balanceStroops: "1000",
      limitStroops: "500000",
      flags: 1,
    });

    const decodedInstance = await presentClient.getContractDataEntry(contractId, {
      kind: "instance",
    });
    expect(decodedInstance?.instance).toEqual({
      executable: { type: "stellarAsset" },
    });

    const missingClient = createRpcClientWithAdapter(
      "testnet",
      createFakeAdapter({
        getLedgerEntries: () => Promise.resolve({ latestLedger: 150, entries: [] }),
      }),
    );
    expect(await missingClient.getAccountEntry(accountKp.publicKey())).toBeNull();
    expect(
      await missingClient.getTrustlineEntry(accountKp.publicKey(), {
        type: "issued",
        code: "USDC",
        issuer: issuerKp.publicKey(),
      }),
    ).toBeNull();
    expect(await missingClient.getContractDataEntry(contractId, { kind: "instance" })).toBeNull();

    const asset = { type: "issued", code: "USDC", issuer: issuerKp.publicKey() } as const;
    // Matching codes from different issuers are separate trustlines.
    const otherAsset = { ...asset, issuer: Keypair.random().publicKey() };
    const keyForTrustline = new Asset(asset.code, asset.issuer).toTrustLineXdrObject().toXdr("base64");
    const read = vi.fn((...keys: xdr.LedgerKey[]) => Promise.resolve({
      latestLedger: 150,
      entries: keys.flatMap<rpc.Api.LedgerEntryResult>((key) => {
        if (key.type === "account") return [{ key, val: accountEntryData }];
        if (key.type === "trustline" && key.value.asset.toXdr("base64") === keyForTrustline) {
          return [{ key, val: trustlineEntryData }];
        }
        return [];
      }).reverse(),
    }));
    const inspect = createRpcClientWithAdapter("testnet", createFakeAdapter({ getLedgerEntries: read }));
    expect(await inspect.inspectAccount(accountKp.publicKey(), [otherAsset, asset, asset])).toEqual({
      network: "testnet", latestLedger: 150, accountId: accountKp.publicKey(),
      account: { accountId: accountKp.publicKey(), balanceStroops: "50000000", sequence: "7", numSubEntries: 1 },
      trustlines: [{ asset: otherAsset, entry: null }, { asset, entry: decodedTrustline }],
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]).toHaveLength(3);
    expect(await missingClient.inspectAccount(accountKp.publicKey(), [asset])).toMatchObject({
      account: null, trustlines: [{ asset, entry: null }],
    });

    const inconsistent = createRpcClientWithAdapter("testnet", createFakeAdapter({
      getLedgerEntries: (...keys) => Promise.resolve({
        latestLedger: 150,
        entries: keys.map((key) => ({ key, val: key.type === "account" ? accountEntryData : trustlineEntryData })),
      }),
    }));
    await expect(inconsistent.inspectAccount(accountKp.publicKey(), [otherAsset]))
      .rejects.toThrow("Ledger trustline does not match");

    const mismatchedClient = createRpcClientWithAdapter(
      "testnet",
      createFakeAdapter({
        getLedgerEntries: (key) =>
          Promise.resolve({
            latestLedger: 150,
            entries: [{ key, val: accountEntryData, lastModifiedLedgerSeq: 149 }],
          }),
      }),
    );
    await expect(
      mismatchedClient.getTrustlineEntry(accountKp.publicKey(), {
        type: "issued",
        code: "USDC",
        issuer: issuerKp.publicKey(),
      }),
    ).rejects.toThrow(RpcRequestError);
    await expect(
      mismatchedClient.getContractDataEntry(contractId, { kind: "instance" }),
    ).rejects.toThrow(RpcRequestError);
  });

  it("rejects invalid or oversized inspections before making RPC calls and checks network identity before reading", async () => {
    // Test-only ephemeral addresses.
    const account = Keypair.random().publicKey();
    const issuer = Keypair.random().publicKey();
    const getNetwork = vi.fn(() => Promise.resolve({ passphrase: Networks.FUTURENET, protocolVersion: "23" }));
    const getLedgerEntries = vi.fn(() => Promise.resolve({ latestLedger: 150, entries: [] }));
    const client = createRpcClientWithAdapter("testnet", createFakeAdapter({ getNetwork, getLedgerEntries }));
    await expect(client.inspectAccount("invalid")).rejects.toBeInstanceOf(InvalidInputError);
    await expect(client.inspectAccount(account, Array.from({ length: 200 }, (_, index) => ({
      type: "issued" as const, code: `A${String(index)}`, issuer,
    })))).rejects.toBeInstanceOf(InvalidInputError);
    expect(getNetwork).not.toHaveBeenCalled();
    await expect(client.inspectAccount(account)).rejects.toBeInstanceOf(NetworkMismatchError);
    expect(getLedgerEntries).not.toHaveBeenCalled();
  });
});
