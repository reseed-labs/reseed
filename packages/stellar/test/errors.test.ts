import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  ExternalSignerUnsupportedError,
  FriendbotRequestError,
  InvalidInputError,
  InvalidRpcUrlError,
  MainnetRefusedError,
  NetworkMismatchError,
  PaymentOptInRequiredError,
  RpcRequestError,
  SourceAccountNotFoundError,
  StellarBoundaryError,
  UnsupportedLedgerEntryError,
  UnsupportedNetworkError,
  sanitizeErrorCause,
  sanitizeErrorMessage,
} from "../src/index.js";

function serializeCauseChain(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let i = 0; i < 10 && current !== undefined; i++) {
    if (current instanceof Error) {
      parts.push(current.name, current.message, current.stack ?? "");
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string" || typeof code === "number") {
        parts.push(String(code));
      } else if (code !== undefined) {
        parts.push(JSON.stringify(code));
      }
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(JSON.stringify(current));
      break;
    }
  }
  return parts.join("\n");
}

describe("packages/stellar error & cause-chain sanitization", () => {
  it("sanitizes secret seeds, bearer tokens, and URL credentials in error messages", () => {
    // Test-only ephemeral secret key (never funded or committed).
    const testSecret = Keypair.random().secret();
    const raw = `Request failed with Bearer super-secret.jwt.token at https://user:pw@rpc.example.org/v1?apiKey=xyz#frag using ${testSecret}`;
    const sanitized = sanitizeErrorMessage(raw);

    expect(sanitized).not.toContain(testSecret);
    expect(sanitized).not.toContain("super-secret.jwt.token");
    expect(sanitized).not.toContain("pw");
    expect(sanitized).not.toContain("apiKey=xyz");
    expect(sanitized).toContain("[REDACTED_SECRET]");
    expect(sanitized).toContain("Bearer [REDACTED_TOKEN]");
    expect(sanitized).toContain("https://[REDACTED_USER]@rpc.example.org/v1");
  });

  it.each(["", '"', "'"])("removes Basic authorization values with delimiter %j", (delimiter) => {
    const testOnlyHeaderValue = Buffer.from("test-only-user:placeholder-password").toString("base64");
    const message = `Authorization: Basic ${delimiter}${testOnlyHeaderValue}${delimiter}`;
    const cause = `Proxy-Authorization: basic ${delimiter}${testOnlyHeaderValue}${delimiter}`;
    const error = new StellarBoundaryError("TEST", message, { cause });

    expect(error.message).toBe("Authorization: Basic [REDACTED_TOKEN]");
    expect(error.cause).toBe("Proxy-Authorization: basic [REDACTED_TOKEN]");
  });

  it("redacts the full URL userinfo while preserving the host and path", () => {
    const url = "https://test-only-user:fake@password@rpc.example.org/rpc@v1?placeholder=value";
    expect(sanitizeErrorMessage(url)).toBe("https://[REDACTED_USER]@rpc.example.org/rpc@v1");
    expect(sanitizeErrorMessage("https://rpc.example.org/rpc@v1")).toBe("https://rpc.example.org/rpc@v1");
  });

  it("preserves debugging metadata while scrubbing secrets across multi-level Error cause chains", () => {
    // Test-only ephemeral secrets (never funded or committed).
    const rootSecret = Keypair.random().secret();
    const midSecret = Keypair.random().secret();

    const rootCause = Object.assign(
      new Error(`Root failure at https://admin:topsecret@node.local/rpc?token=1 with ${rootSecret}`),
      {
        code: "ECONNREFUSED",
        // Simulate HTTP library attaching sensitive headers/config on the raw error
        config: { headers: { Authorization: `Bearer ${rootSecret}` } },
      },
    );
    rootCause.name = "FetchError";

    const midCause = new Error(`Wrapper failed for seed=${midSecret}`, { cause: rootCause });
    midCause.name = "TransportError";

    const boundaryErr = new RpcRequestError(
      "getHealth",
      `Failed with ${midSecret} at https://u:p@node.local/rpc?k=v`,
      { cause: midCause },
    );

    // 1. Surfaced message is sanitized
    expect(boundaryErr.message).not.toContain(midSecret);
    expect(boundaryErr.message).not.toContain(rootSecret);
    expect(boundaryErr.message).not.toContain("k=v");
    expect(boundaryErr.message).toContain("[REDACTED_SECRET]");

    // 2. Full serialized cause chain (messages, stacks, props) contains zero secrets
    const serialized = serializeCauseChain(boundaryErr);
    expect(serialized).not.toContain(rootSecret);
    expect(serialized).not.toContain(midSecret);
    expect(serialized).not.toContain("topsecret");
    expect(serialized).not.toContain("token=1");

    // 3. Useful debugging context is preserved cleanly
    expect(boundaryErr.cause).toBeInstanceOf(Error);
    const sanitizedMid = boundaryErr.cause as Error;
    expect(sanitizedMid).not.toBe(midCause);
    expect(sanitizedMid.name).toBe("TransportError");
    expect(sanitizedMid.message).toContain("[REDACTED_SECRET]");
    expect(sanitizedMid.stack).toContain("TransportError");

    const sanitizedRoot = sanitizedMid.cause as Error & { code?: string; config?: unknown };
    expect(sanitizedRoot).toBeInstanceOf(Error);
    expect(sanitizedRoot).not.toBe(rootCause);
    expect(sanitizedRoot.name).toBe("FetchError");
    expect(sanitizedRoot.code).toBe("ECONNREFUSED");
    expect(sanitizedRoot.message).toContain("https://[REDACTED_USER]@node.local/rpc");
    // Raw HTTP client config/headers must not be copied onto the sanitized cause
    expect(sanitizedRoot.config).toBeUndefined();
  });

  it("sanitizes string causes, object causes, cycles, and deep chains", () => {
    // Test-only ephemeral secret (never funded or committed).
    const secret = Keypair.random().secret();

    const strCauseErr = new StellarBoundaryError("TEST", "outer", {
      cause: `raw string cause ${secret}`,
    });
    expect(strCauseErr.cause).toBe("raw string cause [REDACTED_SECRET]");

    const objCauseErr = new StellarBoundaryError("TEST", "outer", {
      cause: { name: "UpstreamError", message: `bad ${secret}`, code: "502", headers: { x: secret } },
    });
    const sanitizedObjCause = objCauseErr.cause as Error & { code?: string; headers?: unknown };
    expect(sanitizedObjCause).toBeInstanceOf(Error);
    expect(sanitizedObjCause.name).toBe("UpstreamError");
    expect(sanitizedObjCause.code).toBe("502");
    expect(sanitizedObjCause.message).toBe("bad [REDACTED_SECRET]");
    expect(sanitizedObjCause.headers).toBeUndefined();

    const opaqueErr = new StellarBoundaryError("TEST", "outer", {
      cause: { secretField: secret },
    });
    expect(opaqueErr.cause).toBe("[REDACTED_OBJECT_CAUSE]");

    const cyclic: { message: string; cause?: unknown } = { message: `cycle ${secret}` };
    cyclic.cause = cyclic;
    const sanitizedCycle = sanitizeErrorCause(cyclic) as Error;
    expect(sanitizedCycle.message).toBe("cycle [REDACTED_SECRET]");
    expect(sanitizedCycle.cause).toBe("[CYCLIC_CAUSE]");
  });
});

// Test-only, protocol-shaped canaries; never funded, committed, or logged.
const TEST_ONLY_SECRET = `S${"F".repeat(55)}`;
const TEST_ONLY_BEARER = "Bearer error-table-bearer-canary";
const TEST_ONLY_CREDENTIALED_URL =
  "https://error-user:error-pass@rpc.example.org/rpc?apiKey=error-query-canary#error-fragment-canary";
const TEST_ONLY_HOSTILE = `${TEST_ONLY_SECRET} ${TEST_ONLY_BEARER} ${TEST_ONLY_CREDENTIALED_URL}`;
const TEST_ONLY_CANARIES: readonly string[] = [
  TEST_ONLY_SECRET,
  "error-table-bearer-canary",
  "error-user",
  "error-pass",
  "error-query-canary",
  "error-fragment-canary",
];

interface ErrorInvariantCase {
  readonly label: string;
  readonly expectedCode: string;
  readonly create: (hostile: string) => StellarBoundaryError;
  readonly acceptsCause?: boolean;
}

const ERROR_INVARIANT_CASES: readonly ErrorInvariantCase[] = [
  {
    label: "MainnetRefusedError",
    expectedCode: "MAINNET_REFUSED",
    create: (hostile) => new MainnetRefusedError(hostile),
  },
  {
    label: "UnsupportedNetworkError",
    expectedCode: "UNSUPPORTED_NETWORK",
    create: (hostile) => new UnsupportedNetworkError(hostile),
  },
  {
    label: "NetworkMismatchError",
    expectedCode: "NETWORK_MISMATCH",
    create: (hostile) => new NetworkMismatchError("testnet", hostile),
  },
  {
    label: "InvalidRpcUrlError",
    expectedCode: "INVALID_RPC_URL",
    create: (hostile) => new InvalidRpcUrlError(hostile),
  },
  {
    label: "InvalidInputError",
    expectedCode: "INVALID_INPUT",
    create: (hostile) => new InvalidInputError(hostile),
  },
  {
    label: "UnsupportedLedgerEntryError",
    expectedCode: "UNSUPPORTED_LEDGER_ENTRY",
    create: (hostile) => new UnsupportedLedgerEntryError(hostile),
  },
  {
    label: "RpcRequestError",
    expectedCode: "RPC_REQUEST_FAILED",
    acceptsCause: true,
    create: (hostile) =>
      new RpcRequestError("getHealth", hostile, { cause: new Error(hostile) }),
  },
  {
    label: "FriendbotRequestError",
    expectedCode: "FRIENDBOT_REQUEST_FAILED",
    acceptsCause: true,
    create: (hostile) =>
      new FriendbotRequestError(
        hostile,
        { statusCode: 400, attempts: 2, retryable: true },
        { cause: new Error(hostile) },
      ),
  },
  {
    label: "SourceAccountNotFoundError",
    expectedCode: "SOURCE_ACCOUNT_NOT_FOUND",
    create: (hostile) => new SourceAccountNotFoundError(hostile),
  },
  {
    label: "ExternalSignerUnsupportedError",
    expectedCode: "EXTERNAL_SIGNER_UNSUPPORTED",
    create: (hostile) => new ExternalSignerUnsupportedError(hostile, hostile),
  },
  {
    label: "PaymentOptInRequiredError",
    expectedCode: "PAYMENT_OPT_IN_REQUIRED",
    create: (hostile) => new PaymentOptInRequiredError(hostile as "sign"),
  },
];

describe("packages/stellar typed error subclass invariants", () => {
  it("table-drives every exported subclass code, name, inheritance, and metadata", () => {
    const instances = ERROR_INVARIANT_CASES.map((errorCase) => ({
      errorCase,
      error: errorCase.create(TEST_ONLY_HOSTILE),
    }));

    expect(instances).toHaveLength(11);

    const seenCodes = new Set<string>();
    for (const { errorCase, error } of instances) {
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(StellarBoundaryError);
      expect(error).toBeInstanceOf(error.constructor);
      expect(error.name).toBe(error.constructor.name);
      expect(error.name).toBe(errorCase.label);
      expect(error.code).toBe(errorCase.expectedCode);
      expect(error.code).toMatch(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/);
      expect(seenCodes.has(error.code)).toBe(false);
      seenCodes.add(error.code);
    }
    expect(seenCodes.size).toBe(ERROR_INVARIANT_CASES.length);
  });

  it("redacts seeds, Bearer tokens, and URL credentials from messages and accepted causes", () => {
    for (const errorCase of ERROR_INVARIANT_CASES) {
      const error = errorCase.create(TEST_ONLY_HOSTILE);

      expect(error.message).toContain("[REDACTED_SECRET]");
      expect(error.message).toContain("Bearer [REDACTED_TOKEN]");
      expect(error.message).toContain("https://[REDACTED_USER]@rpc.example.org/rpc");
      for (const canary of TEST_ONLY_CANARIES) {
        expect(error.message).not.toContain(canary);
      }

      if (errorCase.acceptsCause === true) {
        expect(error.cause).toBeInstanceOf(Error);
        const causeText = serializeCauseChain(error.cause);
        for (const canary of TEST_ONLY_CANARIES) {
          expect(causeText).not.toContain(canary);
        }
        expect((error.cause as Error).message).toContain("[REDACTED_SECRET]");
      } else {
        expect(error.cause).toBeUndefined();
      }
    }
  });
});
