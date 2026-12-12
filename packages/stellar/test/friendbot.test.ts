import { Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import * as stellarPublicBarrel from "../src/index.js";
import {
  DEFAULT_FRIENDBOT_BASE_DELAY_MS,
  DEFAULT_FRIENDBOT_MAX_DELAY_MS,
  DEFAULT_FRIENDBOT_URLS,
  DEFAULT_QUICKSTART_FRIENDBOT_MAX_RETRIES,
  FriendbotClient,
  FriendbotRequestError,
  InvalidInputError,
  MAX_FRIENDBOT_DELAY_MS,
  MAX_FRIENDBOT_RETRIES,
  MainnetRefusedError,
  NetworkMismatchError,
  UnsupportedNetworkError,
  computeBackoffDelayMs,
  validateFriendbotUrl,
  type SupportedNetwork,
} from "../src/index.js";
import {
  createFriendbotClientWithTransport,
  type FriendbotHttpResponse,
  type FriendbotTransportAdapter,
} from "../src/friendbot.js";

function makeJsonResponse(status: number, body: unknown): FriendbotHttpResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: () => Promise.resolve(body),
  };
}

function makeRawFailureResponse(status: number, rawBodyText: string): FriendbotHttpResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: () => Promise.reject(new SyntaxError(`Unexpected token in ${rawBodyText}`)),
  };
}

async function captureThrown(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to reject.");
}

describe("packages/stellar FriendbotClient", () => {
  it("funds accounts cleanly, prefers RPC getNetwork().friendbotUrl, and marks accountVerifiedOnLedger=false", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const txHash = "a".repeat(64);
    const requestedUrls: string[] = [];

    const rpcGetNetwork = vi.fn(() =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: Networks.TESTNET,
        protocolVersion: "23",
        friendbotUrl: "https://custom-friendbot.example.org/faucet",
      }),
    );

    const client = createFriendbotClientWithTransport(
      "testnet",
      {
        fetch: (url) => {
          requestedUrls.push(url);
          return Promise.resolve(
            makeJsonResponse(200, {
              hash: txHash,
              ledger: 456,
              successful: true,
              envelope_xdr: "ignored-raw-xdr",
            }),
          );
        },
        sleep: vi.fn(() => Promise.resolve()),
      },
      { rpcClient: { getNetwork: rpcGetNetwork } },
    );

    const result = await client.fundAccount(accountId);
    expect(rpcGetNetwork).toHaveBeenCalledTimes(1);
    expect(requestedUrls).toEqual([
      `https://custom-friendbot.example.org/faucet?addr=${accountId}`,
    ]);
    expect(result).toEqual({
      status: "funded",
      network: "testnet",
      accountId,
      endpointUrl: "https://custom-friendbot.example.org/faucet",
      attempts: 1,
      transactionHash: txHash,
      ledger: 456,
      successful: true,
      accountVerifiedOnLedger: false,
    });

    // Falls back to documented default URL when rpcClient.getNetwork() omits friendbotUrl.
    const futurenetUrls: string[] = [];
    const fallbackClient = createFriendbotClientWithTransport(
      "futurenet",
      {
        fetch: (url) => {
          futurenetUrls.push(url);
          return Promise.resolve(makeJsonResponse(200, { hash: txHash }));
        },
      },
      {
        rpcClient: {
          getNetwork: () =>
            Promise.resolve({
              network: "futurenet",
              passphrase: Networks.FUTURENET,
              protocolVersion: "23",
            }),
        },
      },
    );

    const futurenetResult = await fallbackClient.fundAccount(accountId);
    expect(futurenetUrls).toEqual([
      `${DEFAULT_FRIENDBOT_URLS.futurenet}?addr=${accountId}`,
    ]);
    expect(futurenetResult.endpointUrl).toBe(DEFAULT_FRIENDBOT_URLS.futurenet);
    expect(futurenetResult.accountVerifiedOnLedger).toBe(false);
  });

  it("retries Quickstart HTTP 502 warmup failures with deterministic backoff until success", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const txHash = "b".repeat(64);
    const delays: number[] = [];
    const statuses = [502, 502, 200];
    let callIndex = 0;

    const client = createFriendbotClientWithTransport("quickstart", {
      fetch: () => {
        const status = statuses[callIndex++] ?? 500;
        return Promise.resolve(
          status === 200
            ? makeJsonResponse(200, { hash: txHash, successful: true })
            : makeRawFailureResponse(status, "502 Bad Gateway"),
        );
      },
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });

    const result = await client.fundAccount(accountId);
    expect(result.attempts).toBe(3);
    expect(result.transactionHash).toBe(txHash);
    expect(result.endpointUrl).toBe(DEFAULT_FRIENDBOT_URLS.quickstart);
    expect(delays).toEqual([
      DEFAULT_FRIENDBOT_BASE_DELAY_MS,
      DEFAULT_FRIENDBOT_BASE_DELAY_MS * 2,
    ]);
  });

  it("retries Quickstart HTTP 503 warmup failures until success", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const delays: number[] = [];
    const statuses = [503, 200];
    let callIndex = 0;

    const client = createFriendbotClientWithTransport("quickstart", {
      fetch: () => {
        const status = statuses[callIndex++] ?? 500;
        return Promise.resolve(
          status === 200
            ? makeJsonResponse(200, { hash: "c".repeat(64), successful: true })
            : makeRawFailureResponse(status, "503 Service Unavailable"),
        );
      },
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });

    const result = await client.fundAccount(accountId);
    expect(result.attempts).toBe(2);
    expect(delays).toEqual([DEFAULT_FRIENDBOT_BASE_DELAY_MS]);
  });

  it("throws a typed sanitized FriendbotRequestError when Quickstart retries are exhausted", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const delays: number[] = [];
    let calls = 0;

    const client = createFriendbotClientWithTransport("quickstart", {
      fetch: () => {
        calls++;
        return Promise.resolve(
          makeRawFailureResponse(503, "RAW_UPSTREAM_BODY_INTERNAL_TRACE_999"),
        );
      },
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });

    let caught: unknown;
    try {
      await client.fundAccount(accountId);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FriendbotRequestError);
    const err = caught as FriendbotRequestError;
    expect(err.statusCode).toBe(503);
    expect(err.attempts).toBe(1 + DEFAULT_QUICKSTART_FRIENDBOT_MAX_RETRIES);
    expect(err.retryable).toBe(true);
    expect(calls).toBe(1 + DEFAULT_QUICKSTART_FRIENDBOT_MAX_RETRIES);
    expect(delays).toEqual([500, 1000, 2000, 4000, 4000]);
    expect(err.message).not.toContain("RAW_UPSTREAM_BODY_INTERNAL_TRACE_999");
    expect(err.message).not.toContain(accountId);
  });

  it("does not retry unrelated HTTP status codes or non-quickstart 502/503 responses", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();

    for (const status of [400, 404, 429, 500, 504]) {
      const sleepSpy = vi.fn(() => Promise.resolve());
      let calls = 0;
      const client = createFriendbotClientWithTransport("quickstart", {
        fetch: () => {
          calls++;
          return Promise.resolve(makeRawFailureResponse(status, `HTTP ${String(status)} body`));
        },
        sleep: sleepSpy,
      });

      let caught: unknown;
      try {
        await client.fundAccount(accountId);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(FriendbotRequestError);
      const err = caught as FriendbotRequestError;
      expect(err.statusCode).toBe(status);
      expect(err.attempts).toBe(1);
      expect(err.retryable).toBe(false);
      expect(calls).toBe(1);
      expect(sleepSpy).not.toHaveBeenCalled();
    }

    // Testnet/futurenet default to 0 warmup retries even on 502/503.
    for (const network of ["testnet", "futurenet"] as const) {
      let calls = 0;
      const sleepSpy = vi.fn(() => Promise.resolve());
      const client = createFriendbotClientWithTransport(network, {
        fetch: () => {
          calls++;
          return Promise.resolve(makeRawFailureResponse(503, "unavailable"));
        },
        sleep: sleepSpy,
      });
      await expect(client.fundAccount(accountId)).rejects.toThrow(FriendbotRequestError);
      expect(calls).toBe(1);
      expect(sleepSpy).not.toHaveBeenCalled();
    }

    // HTTP 200 with successful=false or malformed JSON shape must fail cleanly.
    const unsuccessfulClient = createFriendbotClientWithTransport("quickstart", {
      fetch: () =>
        Promise.resolve(makeJsonResponse(200, { hash: "d".repeat(64), successful: false })),
    });
    await expect(unsuccessfulClient.fundAccount(accountId)).rejects.toThrow(
      FriendbotRequestError,
    );

    const invalidShapeClient = createFriendbotClientWithTransport("quickstart", {
      fetch: () => Promise.resolve(makeJsonResponse(200, ["not-an-object"])),
    });
    await expect(invalidShapeClient.fundAccount(accountId)).rejects.toThrow(
      FriendbotRequestError,
    );
  });

  it("rejects invalid account addresses including contracts and secret seeds without echoing secrets", async () => {
    // Test-only ephemeral secret seed and deterministic contract ID.
    const secret = Keypair.random().secret();
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 7));
    const fetchSpy = vi.fn<NonNullable<FriendbotTransportAdapter["fetch"]>>();
    const client = createFriendbotClientWithTransport("quickstart", { fetch: fetchSpy });

    for (const badAccount of ["", "not-a-key", contractId, secret]) {
      let caught: unknown;
      try {
        await client.fundAccount(badAccount);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InvalidInputError);
      expect((caught as Error).message).not.toContain(secret);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces quickstart/testnet/futurenet only and refuses mainnet & mismatched passphrases", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();

    for (const mainnetName of ["mainnet", "pubnet", "public", "MAINNET"]) {
      expect(() => new FriendbotClient(mainnetName as SupportedNetwork)).toThrow(
        MainnetRefusedError,
      );
    }

    for (const badNetwork of ["devnet", "local", ""]) {
      expect(() => new FriendbotClient(badNetwork as SupportedNetwork)).toThrow(
        UnsupportedNetworkError,
      );
    }

    expect(() => validateFriendbotUrl("testnet", "https://mainnet.friendbot.org/")).toThrow(
      MainnetRefusedError,
    );
    expect(() => validateFriendbotUrl("testnet", "https://pubnet.friendbot.org/")).toThrow(
      MainnetRefusedError,
    );

    const mainnetRpcClient = createFriendbotClientWithTransport(
      "testnet",
      { fetch: vi.fn() },
      {
        rpcClient: {
          getNetwork: () =>
            Promise.resolve({
              network: "testnet",
              passphrase: Networks.PUBLIC,
              protocolVersion: "23",
              friendbotUrl: "https://friendbot.stellar.org/",
            }),
        },
      },
    );
    await expect(mainnetRpcClient.fundAccount(accountId)).rejects.toThrow(MainnetRefusedError);

    const mismatchedRpcClient = createFriendbotClientWithTransport(
      "testnet",
      { fetch: vi.fn() },
      {
        rpcClient: {
          getNetwork: () =>
            Promise.resolve({
              network: "testnet",
              passphrase: Networks.STANDALONE,
              protocolVersion: "23",
            }),
        },
      },
    );
    await expect(mismatchedRpcClient.fundAccount(accountId)).rejects.toThrow(
      NetworkMismatchError,
    );
  });

  it("handles invalid or missing Friendbot URLs strictly", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const horizonHostPrefix = "horizon";

    for (const badUrl of [
      "",
      "   ",
      "not-a-valid-url",
      "ftp://friendbot.stellar.org/",
      "https://user:pass@friendbot.stellar.org/",
      "https://friendbot.stellar.org/?token=secret",
      "https://friendbot.stellar.org/#frag",
      `https://${horizonHostPrefix}-testnet.stellar.org/friendbot`,
    ]) {
      expect(() =>
        new FriendbotClient("testnet", { friendbotUrl: badUrl }),
      ).toThrow(InvalidInputError);
    }

    // HTTP is rejected on testnet/futurenet and non-loopback quickstart.
    expect(() =>
      new FriendbotClient("testnet", { friendbotUrl: "http://friendbot.stellar.org/" }),
    ).toThrow(InvalidInputError);
    expect(() =>
      new FriendbotClient("futurenet", {
        friendbotUrl: "http://friendbot-futurenet.stellar.org/",
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      new FriendbotClient("quickstart", { friendbotUrl: "http://192.168.1.10:8000/friendbot" }),
    ).toThrow(InvalidInputError);

    // Loopback HTTP is permitted on quickstart.
    expect(validateFriendbotUrl("quickstart", "http://127.0.0.1:8000/friendbot")).toBe(
      "http://127.0.0.1:8000/friendbot",
    );

    // Missing RPC friendbotUrl with allowDefaultFallback=false must reject cleanly.
    const missingFromRpc = createFriendbotClientWithTransport(
      "quickstart",
      { fetch: vi.fn() },
      {
        allowDefaultFallback: false,
        rpcClient: {
          getNetwork: () =>
            Promise.resolve({
              network: "quickstart",
              passphrase: Networks.STANDALONE,
              protocolVersion: "23",
            }),
        },
      },
    );
    await expect(missingFromRpc.fundAccount(accountId)).rejects.toThrow(InvalidInputError);

    const noEndpointConfigured = createFriendbotClientWithTransport(
      "quickstart",
      { fetch: vi.fn() },
      { allowDefaultFallback: false },
    );
    await expect(noEndpointConfigured.fundAccount(accountId)).rejects.toThrow(
      InvalidInputError,
    );
  });

  it("handles deterministic timeouts and transport network failures cleanly", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const clearTimeoutSpy = vi.fn();

    // 1. Deterministic timeout triggered immediately by injected scheduleTimeout.
    const timeoutClient = createFriendbotClientWithTransport(
      "quickstart",
      {
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            if (init.signal.aborted) {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              reject(abortErr);
              return;
            }
            init.signal.addEventListener("abort", () => {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              reject(abortErr);
            });
          }),
        scheduleTimeout: (cb) => {
          cb();
          return 99;
        },
        clearTimeout: clearTimeoutSpy,
      },
      { timeoutMs: 2500 },
    );

    let timeoutCaught: unknown;
    try {
      await timeoutClient.fundAccount(accountId);
    } catch (error) {
      timeoutCaught = error;
    }
    expect(timeoutCaught).toBeInstanceOf(FriendbotRequestError);
    const timeoutErr = timeoutCaught as FriendbotRequestError;
    expect(timeoutErr.message).toContain("timed out after 2500ms");
    expect(timeoutErr.attempts).toBe(1);
    expect(timeoutErr.retryable).toBe(false);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(99);

    // 2. Network transport error does not retry and sanitizes cause.
    const sleepSpy = vi.fn(() => Promise.resolve());
    const networkClient = createFriendbotClientWithTransport("quickstart", {
      fetch: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:8000")),
      sleep: sleepSpy,
    });
    await expect(networkClient.fundAccount(accountId)).rejects.toThrow(FriendbotRequestError);
    expect(sleepSpy).not.toHaveBeenCalled();
  });

  it("redacts secrets, credentials, query strings, and raw response bodies across errors and DTOs", async () => {
    // Test-only ephemeral secrets and credentials (never funded or committed).
    const fakeSecret = Keypair.random().secret();
    const accountId = Keypair.random().publicKey();
    const rawBodyToken = "SUPER_SENSITIVE_RAW_BODY_TEXT_12345";

    // Case A: Raw HTTP 400 body never leaks.
    const httpErrClient = createFriendbotClientWithTransport("quickstart", {
      fetch: () =>
        Promise.resolve(
          makeRawFailureResponse(
            400,
            `${rawBodyToken} ${fakeSecret} Bearer jwt.secret.tok https://u:pw@host?k=v`,
          ),
        ),
    });
    let httpCaught: unknown;
    try {
      await httpErrClient.fundAccount(accountId);
    } catch (error) {
      httpCaught = error;
    }
    expect(httpCaught).toBeInstanceOf(FriendbotRequestError);
    const httpErr = httpCaught as FriendbotRequestError;
    expect(httpErr.message).not.toContain(rawBodyToken);
    expect(httpErr.message).not.toContain(fakeSecret);
    expect(httpErr.cause).toBeUndefined();

    // Case B: HTTP 200 returning corrupted JSON with V8 SyntaxError raw-body snippet never leaks.
    const corrupt200Client = createFriendbotClientWithTransport("quickstart", {
      fetch: () => Promise.resolve(makeRawFailureResponse(200, `${rawBodyToken} ${fakeSecret}`)),
    });
    let corruptCaught: unknown;
    try {
      await corrupt200Client.fundAccount(accountId);
    } catch (error) {
      corruptCaught = error;
    }
    expect(corruptCaught).toBeInstanceOf(FriendbotRequestError);
    const corruptErr = corruptCaught as FriendbotRequestError;
    expect(corruptErr.message).not.toContain(rawBodyToken);
    expect(corruptErr.message).not.toContain(fakeSecret);
    expect(corruptErr.cause).toBeUndefined();

    // Case C: Transport error containing secrets, Bearer tokens, URL creds, and raw response/request objects.
    const rawTransportErr = Object.assign(
      new Error(
        `Request failed: https://admin:toppw@localhost:8000/friendbot?addr=${accountId}&secret=drop Bearer my.jwt.tok ${fakeSecret}`,
      ),
      {
        code: "ECONNRESET",
        response: { status: 502, body: rawBodyToken },
        request: { headers: { Authorization: `Bearer ${fakeSecret}` } },
      },
    );
    const transportClient = createFriendbotClientWithTransport("quickstart", {
      fetch: () => Promise.reject(rawTransportErr),
    });
    let transportCaught: unknown;
    try {
      await transportClient.fundAccount(accountId);
    } catch (error) {
      transportCaught = error;
    }
    expect(transportCaught).toBeInstanceOf(FriendbotRequestError);
    const tErr = transportCaught as FriendbotRequestError;
    expect(tErr.message).not.toContain(fakeSecret);
    expect(tErr.message).not.toContain(accountId);
    expect(tErr.message).not.toContain("toppw");
    expect(tErr.message).not.toContain("my.jwt.tok");
    expect(tErr.message).not.toContain("secret=drop");
    expect(tErr.message).not.toContain("addr=");
    expect(tErr.message).toContain("[REDACTED_SECRET]");
    expect(tErr.message).toContain("Bearer [REDACTED_TOKEN]");

    const sanitizedCause = tErr.cause as Error & { response?: unknown; request?: unknown };
    expect(sanitizedCause).toBeInstanceOf(Error);
    expect(sanitizedCause.message).not.toContain(fakeSecret);
    expect(sanitizedCause.message).not.toContain(accountId);
    expect(sanitizedCause.message).not.toContain("toppw");
    expect(sanitizedCause.message).not.toContain("secret=drop");
    expect(sanitizedCause.message).not.toContain("addr=");
    expect(sanitizedCause.response).toBeUndefined();
    expect(sanitizedCause.request).toBeUndefined();
  });

  it("enforces bounded retry/backoff limits and hides internal transport helpers from barrel exports", async () => {
    expect("createFriendbotClientWithTransport" in stellarPublicBarrel).toBe(false);

    // Zero retries boundary: 1 attempt total, 0 sleeps.
    const accountId = Keypair.random().publicKey();
    const zeroRetrySleeps: number[] = [];
    let zeroRetryCalls = 0;
    const zeroRetryClient = createFriendbotClientWithTransport(
      "quickstart",
      {
        fetch: () => {
          zeroRetryCalls++;
          return Promise.resolve(makeRawFailureResponse(502, "warming up"));
        },
        sleep: (ms) => {
          zeroRetrySleeps.push(ms);
          return Promise.resolve();
        },
      },
      { maxRetries: 0 },
    );
    await expect(zeroRetryClient.fundAccount(accountId)).rejects.toThrow(FriendbotRequestError);
    expect(zeroRetryCalls).toBe(1);
    expect(zeroRetrySleeps).toEqual([]);

    // Maximum retries boundary (MAX_FRIENDBOT_RETRIES = 10): 11 attempts total, 10 capped sleeps.
    const maxRetrySleeps: number[] = [];
    let maxRetryCalls = 0;
    const maxRetryClient = createFriendbotClientWithTransport(
      "quickstart",
      {
        fetch: () => {
          maxRetryCalls++;
          return Promise.resolve(makeRawFailureResponse(503, "still booting"));
        },
        sleep: (ms) => {
          maxRetrySleeps.push(ms);
          return Promise.resolve();
        },
      },
      {
        maxRetries: MAX_FRIENDBOT_RETRIES,
        baseDelayMs: 500,
        maxDelayMs: DEFAULT_FRIENDBOT_MAX_DELAY_MS,
      },
    );
    await expect(maxRetryClient.fundAccount(accountId)).rejects.toThrow(FriendbotRequestError);
    expect(maxRetryCalls).toBe(1 + MAX_FRIENDBOT_RETRIES);
    expect(maxRetrySleeps).toEqual([500, 1000, 2000, 4000, 4000, 4000, 4000, 4000, 4000, 4000]);
    expect(computeBackoffDelayMs(20, 500, 4000)).toBe(4000);

    // Reject out-of-range numeric options and non-quickstart warmup retries.
    expect(() => new FriendbotClient("quickstart", { maxRetries: -1 })).toThrow(InvalidInputError);
    expect(
      () => new FriendbotClient("quickstart", { maxRetries: MAX_FRIENDBOT_RETRIES + 1 }),
    ).toThrow(InvalidInputError);
    expect(() => new FriendbotClient("quickstart", { maxRetries: 1.5 })).toThrow(InvalidInputError);
    expect(() => new FriendbotClient("quickstart", { timeoutMs: 0 })).toThrow(InvalidInputError);
    expect(() => new FriendbotClient("quickstart", { baseDelayMs: -1 })).toThrow(InvalidInputError);
    expect(
      () => new FriendbotClient("quickstart", { baseDelayMs: 5000, maxDelayMs: 1000 }),
    ).toThrow(InvalidInputError);
    expect(() => new FriendbotClient("testnet", { maxRetries: 1 })).toThrow(InvalidInputError);
  });

  it("validates public computeBackoffDelayMs inputs and edge boundaries", () => {
    // Valid boundary cases
    expect(computeBackoffDelayMs(0, 0, 0)).toBe(0);
    expect(computeBackoffDelayMs(0, 500, 4000)).toBe(500);
    expect(computeBackoffDelayMs(3, 500, 4000)).toBe(4000);
    expect(computeBackoffDelayMs(2000, 0, 4000)).toBe(0);
    expect(computeBackoffDelayMs(1000, 500, 4000)).toBe(4000);
    expect(
      computeBackoffDelayMs(0, MAX_FRIENDBOT_DELAY_MS, MAX_FRIENDBOT_DELAY_MS),
    ).toBe(MAX_FRIENDBOT_DELAY_MS);
    expect(
      computeBackoffDelayMs(10, MAX_FRIENDBOT_DELAY_MS, MAX_FRIENDBOT_DELAY_MS),
    ).toBe(MAX_FRIENDBOT_DELAY_MS);

    // Invalid retryIndex values
    for (const badRetry of [-1, 0.5, Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => computeBackoffDelayMs(badRetry, 500, 4000)).toThrow(InvalidInputError);
    }

    // Invalid baseDelayMs / maxDelayMs values
    for (const badDelay of [-1, 1.5, Number.NaN, Infinity, -Infinity, MAX_FRIENDBOT_DELAY_MS + 1]) {
      expect(() => computeBackoffDelayMs(0, badDelay, MAX_FRIENDBOT_DELAY_MS)).toThrow(
        InvalidInputError,
      );
      expect(() => computeBackoffDelayMs(0, 0, badDelay)).toThrow(InvalidInputError);
    }

    expect(() => computeBackoffDelayMs(0, 1000, 500)).toThrow(InvalidInputError);
  });

  it("forbids HTTP redirects (redirect: error), never retries redirects, and redacts account/query params", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const observedInits: { method: string; redirect: string }[] = [];

    // 1. Fetch called with redirect: "error" and rejects when transport aborts on redirect.
    const sleepSpy = vi.fn(() => Promise.resolve());
    const redirectRejectedClient = createFriendbotClientWithTransport("quickstart", {
      fetch: (_url, init) => {
        observedInits.push({ method: init.method, redirect: init.redirect });
        return Promise.reject(
          new TypeError(
            `Unexpected redirect from /friendbot?addr=${accountId}&foo=bar to https://evil.example/steal?addr=${accountId}`,
          ),
        );
      },
      sleep: sleepSpy,
    });

    let caughtRedirectErr: unknown;
    try {
      await redirectRejectedClient.fundAccount(accountId);
    } catch (error) {
      caughtRedirectErr = error;
    }
    expect(observedInits).toEqual([{ method: "GET", redirect: "error" }]);
    expect(sleepSpy).not.toHaveBeenCalled();
    expect(caughtRedirectErr).toBeInstanceOf(FriendbotRequestError);
    const err = caughtRedirectErr as FriendbotRequestError;
    expect(err.attempts).toBe(1);
    expect(err.retryable).toBe(false);
    expect(err.message).toContain("disallowed HTTP redirect");
    expect(err.message).not.toContain(accountId);
    expect(err.message).not.toContain("addr=");
    expect(err.message).not.toContain("foo=bar");
    expect((err.cause as Error).message).not.toContain(accountId);
    expect((err.cause as Error).message).not.toContain("addr=");
    expect((err.cause as Error).message).not.toContain("foo=bar");

    // 2. Explicit 3xx response status must never retry or succeed.
    for (const status of [301, 302, 307, 308]) {
      let calls = 0;
      const client3xx = createFriendbotClientWithTransport("quickstart", {
        fetch: (_url, init) => {
          calls++;
          expect(init.redirect).toBe("error");
          return Promise.resolve({
            status,
            ok: false,
            redirected: false,
            json: () => Promise.resolve({}),
          });
        },
        sleep: sleepSpy,
      });
      await expect(client3xx.fundAccount(accountId)).rejects.toThrow(FriendbotRequestError);
      expect(calls).toBe(1);
    }

    // 3. Even a response claiming ok=true & redirected=true must never succeed as funded.
    const transparentRedirectClient = createFriendbotClientWithTransport("testnet", {
      fetch: () =>
        Promise.resolve({
          status: 200,
          ok: true,
          redirected: true,
          json: () => Promise.resolve({ hash: "a".repeat(64), successful: true }),
        }),
    });
    await expect(transparentRedirectClient.fundAccount(accountId)).rejects.toThrow(
      FriendbotRequestError,
    );
  });

  it("accepts IPv6 loopback HTTP on quickstart and rejects non-loopback IPv6/IPv4 HTTP endpoints", () => {
    // Test-only literal loopback URLs; no network request is made.
    expect(validateFriendbotUrl("quickstart", "http://[::1]:8000/friendbot")).toBe(
      "http://[::1]:8000/friendbot",
    );
    expect(
      validateFriendbotUrl("quickstart", "http://[0:0:0:0:0:0:0:1]:8000/friendbot"),
    ).toBe("http://[::1]:8000/friendbot");
    expect(validateFriendbotUrl("quickstart", "http://localhost:8000/friendbot")).toBe(
      "http://localhost:8000/friendbot",
    );
    expect(
      () =>
        new FriendbotClient("quickstart", {
          friendbotUrl: "http://[::1]:8000/friendbot",
        }),
    ).not.toThrow();

    for (const nonLoopbackUrl of [
      "http://[2001:db8::1]:8000/friendbot",
      "http://[fe80::1]:8000/friendbot",
      "http://192.168.1.10:8000/friendbot",
      "http://10.0.0.1:8000/friendbot",
      "http://8.8.8.8:8000/friendbot",
    ]) {
      expect(() => validateFriendbotUrl("quickstart", nonLoopbackUrl)).toThrow(
        InvalidInputError,
      );
      expect(
        () =>
          new FriendbotClient("quickstart", {
            friendbotUrl: nonLoopbackUrl,
          }),
      ).toThrow(InvalidInputError);
    }

    // Loopback HTTP remains quickstart-only, even for IPv6.
    for (const network of ["testnet", "futurenet"] as const) {
      expect(() =>
        validateFriendbotUrl(network, "http://[::1]:8000/friendbot"),
      ).toThrow(InvalidInputError);
    }
  });

  it("rejects credentialed or query-bearing RPC friendbot URLs before fetch without echoing secrets", async () => {
    // Test-only ephemeral account public key.
    const accountId = Keypair.random().publicKey();
    const hostileCases = [
      {
        url: "https://friendbot-user:friendbot-pass@friendbot.example.org/faucet",
        secrets: ["friendbot-user", "friendbot-pass"],
      },
      {
        url: "https://friendbot.example.org/faucet?token=friendbot-query-secret",
        secrets: ["friendbot-query-secret"],
      },
      {
        url: "https://friendbot.example.org/faucet#friendbot-fragment-secret",
        secrets: ["friendbot-fragment-secret"],
      },
    ];

    for (const hostileCase of hostileCases) {
      const fetchSpy = vi.fn<NonNullable<FriendbotTransportAdapter["fetch"]>>();
      const client = createFriendbotClientWithTransport(
        "testnet",
        { fetch: fetchSpy },
        {
          rpcClient: {
            getNetwork: () =>
              Promise.resolve({
                network: "testnet",
                passphrase: Networks.TESTNET,
                protocolVersion: "23",
                friendbotUrl: hostileCase.url,
              }),
          },
        },
      );

      const endpointError = await captureThrown(client.resolveEndpointUrl());
      expect(endpointError).toBeInstanceOf(InvalidInputError);

      const fundingError = await captureThrown(client.fundAccount(accountId));
      expect(fundingError).toBeInstanceOf(InvalidInputError);

      expect(fetchSpy).not.toHaveBeenCalled();
      for (const secret of hostileCase.secrets) {
        expect((endpointError as Error).message).not.toContain(secret);
        expect((fundingError as Error).message).not.toContain(secret);
      }
    }
  });

  it("rejects ephemeral S... StrKey account identifiers and redacts them from error text", async () => {
    // Test-only ephemeral secret seed; never funded or committed.
    const secret = Keypair.random().secret();
    expect(StrKey.isValidEd25519SecretSeed(secret)).toBe(true);

    const fetchSpy = vi.fn<NonNullable<FriendbotTransportAdapter["fetch"]>>();
    const client = createFriendbotClientWithTransport("quickstart", { fetch: fetchSpy });

    const caught = await captureThrown(client.fundAccount(secret));
    expect(caught).toBeInstanceOf(InvalidInputError);
    const error = caught as InvalidInputError;
    expect(error.message).toContain("G...");
    expect(error.message).not.toContain(secret);
    expect(error.stack ?? "").not.toContain(secret);
    expect(error.cause).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
