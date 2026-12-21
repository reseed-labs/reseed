import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deriveAttemptId,
  transitionAttempt,
  type ExecutorAttemptHistory,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import {
  createFilesystemExecutorEvidenceStore,
  ExecutorEvidenceStoreError,
  writeAllSync,
  type ExecutorEvidenceStore,
  type FilesystemExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-evidence-store-seed-do-not-use";
const TEST_ONLY_FAKE_SECRET = `S${"A".repeat(55)}`;
const TS1 = "2026-12-07T00:00:00.000Z";
const TS2 = "2026-12-07T00:01:00.000Z";

const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "alice",
}).publicKey;

interface AttemptSeeds {
  readonly logical: string;
  readonly occurrence: string;
  readonly fingerprint: string;
  readonly txHash: string;
}

function makeAttempt(
  seeds: AttemptSeeds,
  overrides: Partial<TransactionAttemptEvidence> = {},
): TransactionAttemptEvidence {
  const attemptNumber = overrides.attemptNumber ?? 1;
  return {
    version: 1,
    attemptId: deriveAttemptId(seeds.logical, seeds.occurrence, attemptNumber),
    logicalIntentId: seeds.logical,
    occurrenceId: seeds.occurrence,
    payloadFingerprint: seeds.fingerprint,
    stepId: "account:bob",
    stepKind: "account",
    actionKind: "create",
    attemptNumber,
    stage: "intent_recorded",
    txHash: seeds.txHash,
    sourceAccount: PK_A,
    transactionSequence: "11",
    operationTypes: ["createAccount"],
    pollAttempts: 0,
    recordedAt: TS1,
    updatedAt: TS1,
    resubmissionProhibited: true,
    ...overrides,
  };
}

const ATTEMPT_A = makeAttempt({
  logical: "a".repeat(64),
  occurrence: "b".repeat(64),
  fingerprint: "c".repeat(64),
  txHash: "d".repeat(64),
});
const ATTEMPT_B = makeAttempt(
  {
    logical: "e".repeat(64),
    occurrence: "f".repeat(64),
    fingerprint: "1".repeat(64),
    txHash: "2".repeat(64),
  },
  { stepId: "trustline:0", stepKind: "trustline", actionKind: "establishTrustline" },
);

let tempDir: string;
let storePath: string;
let store: ExecutorEvidenceStore;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "reseed-evidence-store-"));
  storePath = join(tempDir, "evidence.json");
  store = createFilesystemExecutorEvidenceStore({ path: storePath, network: "testnet" });
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  expect(existsSync(tempDir)).toBe(false);
});

async function captureStoreError(promise: Promise<unknown>): Promise<ExecutorEvidenceStoreError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExecutorEvidenceStoreError);
    return error as ExecutorEvidenceStoreError;
  }
  throw new Error("Expected evidence store call to reject, but it resolved.");
}

describe("filesystem executor evidence store", () => {
  it.each(["before-write", "after-intent", "after-send", "after-response"])(
    "preserves the recoverable boundary when a child process exits %s", async (phase) => {
      // Test-only public attempt fixtures. The send marker replaces RPC. A
      // hard exit deliberately skips the child's normal finally blocks.
      const pending = transitionAttempt(ATTEMPT_B, {
        stage: "pending", outcome: "pending", sendStatus: "PENDING", pollAttempts: 0, updatedAt: TS2,
      });
      if (!pending.ok) throw new Error("Invalid pending fixture.");
      await store.persist(ATTEMPT_A);
      const before = readFileSync(storePath);
      const marker = join(tempDir, "send-marker");
      const child = spawnSync(process.execPath, ["--input-type=module", "--eval", `
        import { writeFileSync, readFileSync } from "node:fs";
        import { createFilesystemExecutorEvidenceStore } from "./apps/cli/dist/executor-evidence-store.js";
        const { phase, path, marker, intent, pending } = JSON.parse(readFileSync(0, "utf8"));
        const store = createFilesystemExecutorEvidenceStore({ path, network: "testnet" });
        if (phase === "before-write") await store.withHistory(() => process.exit(91));
        await store.persist(intent);
        if (phase === "after-intent") process.exit(91);
        writeFileSync(marker, intent.txHash, { flag: "wx" });
        if (phase === "after-send") process.exit(91);
        await store.persist(pending);
        process.exit(91);
      `], {
        input: JSON.stringify({ phase, path: storePath, marker, intent: ATTEMPT_B, pending: pending.attempt }),
        timeout: 15_000,
      });
      expect(child.status).toBe(91);
      expect(existsSync(marker)).toBe(phase === "after-send" || phase === "after-response");
      if (phase === "before-write") {
        expect(readFileSync(storePath)).toEqual(before);
        await expect(store.persist(ATTEMPT_B)).rejects.toMatchObject({ code: "LOCK_CONTENDED" });
        expect(readFileSync(storePath)).toEqual(before);
        return;
      }
      const { attempts } = await store.load();
      expect(attempts).toHaveLength(2);
      expect(attempts.find((a) => a.attemptId === ATTEMPT_B.attemptId)).toMatchObject({
        stage: phase === "after-response" ? "pending" : "intent_recorded",
        txHash: ATTEMPT_B.txHash, resubmissionProhibited: true,
      });
    }, 20_000,
  );

  it("records one funding intent across instances and preserves it on later writes", async () => {
    const first = createFilesystemExecutorEvidenceStore({ path: storePath, network: "testnet" });
    const second = createFilesystemExecutorEvidenceStore({ path: storePath, network: "testnet" });
    expect(await first.beginFriendbotFunding(PK_A, "account:alice")).toBe(true);
    expect(await second.beginFriendbotFunding(PK_A, "account:alice")).toBe(false);
    await first.persist(ATTEMPT_A);
    expect((await second.snapshot()).funding[0]?.stage).toBe("intent_recorded");
    await second.confirmFriendbotFunding(PK_A, "d".repeat(64));
    const snapshot = await first.snapshot();
    expect(snapshot.format.version).toBe(2);
    expect(snapshot.funding[0]).toMatchObject({ accountId: PK_A, stage: "verified", transactionHash: "d".repeat(64) });
    expect(await first.beginFriendbotFunding(PK_A, "account:alice")).toBe(false);
    const baseline = "a".repeat(64);
    expect(await first.beginFriendbotFunding(PK_A, "account:alice", baseline)).toBe(true);
    expect(await second.beginFriendbotFunding(PK_A, "account:alice", baseline)).toBe(false);
    await second.confirmFriendbotFunding(PK_A);
    expect(await first.beginFriendbotFunding(PK_A, "account:alice", baseline)).toBe(false);
    expect((await first.snapshot()).funding).toHaveLength(2);
  });
  it("migrates explicitly, retains history on later writes and detects tampering", async () => {
    const versioned: FilesystemExecutorEvidenceStore = createFilesystemExecutorEvidenceStore({
      path: storePath, network: "testnet",
    });
    await expect(versioned.migrateToV2()).rejects.toMatchObject({ code: "STORE_INVALID" });
    await versioned.persist(ATTEMPT_A);
    const original = readFileSync(storePath, "utf8");
    expect(await versioned.inspectFormat()).toEqual({ exists: true, version: 1, attemptCount: 1 });
    expect(readFileSync(storePath, "utf8")).toBe(original);
    expect(await versioned.migrateToV2()).toEqual({ exists: true, version: 2, attemptCount: 1 });
    const migrated = readFileSync(storePath, "utf8");
    const envelope = JSON.parse(migrated) as { format: string; version: number; sha256: string };
    expect(envelope).toMatchObject({ format: "reseed-evidence", version: 2 });
    expect(envelope.sha256).toMatch(/^[a-f0-9]{64}$/);
    await versioned.migrateToV2();
    expect(readFileSync(storePath, "utf8")).toBe(migrated);
    await versioned.persist(ATTEMPT_B);
    expect((await versioned.load()).attempts).toHaveLength(2);
    expect((await versioned.inspectFormat()).version).toBe(2);
    const tampered = readFileSync(storePath, "utf8").replace('"attemptNumber": 1', '"attemptNumber": 2');
    writeFileSync(storePath, tampered);
    await expect(versioned.load()).rejects.toMatchObject({ code: "STORE_CORRUPT" });
    await expect(versioned.migrateToV2()).rejects.toMatchObject({ code: "STORE_CORRUPT" });
    expect(readFileSync(storePath, "utf8")).toBe(tampered);
  });
  it("initializes empty history for a genuinely absent file without creating it on load", async () => {
    const loaded = await store.load();
    expect(loaded).toEqual({
      version: 1,
      network: "testnet",
      networkPassphrase: getExpectedPassphrase("testnet"),
      attempts: [],
    });
    expect(existsSync(storePath)).toBe(false);

    await store.persist(ATTEMPT_A);
    expect(existsSync(storePath)).toBe(true);
    const reloaded = await store.load();
    expect(reloaded.attempts).toEqual([ATTEMPT_A]);
  });

  it("upserts attempts by attemptId without duplicating or losing records", async () => {
    await store.persist(ATTEMPT_A);
    await store.persist(ATTEMPT_B);

    const transitioned = transitionAttempt(ATTEMPT_A, {
      stage: "pending",
      outcome: "pending",
      sendStatus: "PENDING",
      pollAttempts: 0,
      updatedAt: TS2,
    });
    expect(transitioned.ok).toBe(true);
    if (!transitioned.ok) return;
    await store.persist(transitioned.attempt);

    const loaded = await store.load();
    expect(loaded.attempts).toHaveLength(2);
    const a = loaded.attempts.find((entry) => entry.attemptId === ATTEMPT_A.attemptId);
    expect(a?.stage).toBe("pending");
    expect(loaded.attempts.some((entry) => entry.attemptId === ATTEMPT_B.attemptId)).toBe(true);
  });

  it("serializes sequential withHistory appends without lost updates", async () => {
    await store.withHistory((history) => ({
      history: { ...history, attempts: [...history.attempts, ATTEMPT_A] },
      result: history.attempts.length,
    }));
    const secondCount = await store.withHistory((history) => ({
      history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
      result: history.attempts.length,
    }));
    expect(secondCount).toBe(1);
    const loaded = await store.load();
    expect(loaded.attempts.map((entry) => entry.attemptId).sort()).toEqual(
      [ATTEMPT_A.attemptId, ATTEMPT_B.attemptId].sort(),
    );
  });

  it("fails fast under lock contention, then the retry preserves both updates", async () => {
    await store.persist(ATTEMPT_A);
    const lockPath = `${storePath}.lock`;
    writeFileSync(lockPath, "held-by-test\n", "utf8");

    const contended = await captureStoreError(
      store.withHistory((history) => ({
        history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
        result: undefined,
      })),
    );
    expect(contended.code).toBe("LOCK_CONTENDED");
    // The contended transaction wrote nothing.
    rmSync(lockPath, { force: true });
    const afterContention = await store.load();
    expect(afterContention.attempts.map((entry) => entry.attemptId)).toEqual([
      ATTEMPT_A.attemptId,
    ]);

    // Retry after release: both updates survive.
    await store.withHistory((history) => ({
      history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
      result: undefined,
    }));
    const loaded = await store.load();
    expect(loaded.attempts).toHaveLength(2);
  });

  it("releases the lock and writes nothing when the callback throws", async () => {
    await store.persist(ATTEMPT_A);
    const before = readFileSync(storePath, "utf8");
    const error = await captureStoreError(
      store.withHistory(() => {
        throw new Error(`callback failed with ${TEST_ONLY_FAKE_SECRET}`);
      }),
    );
    expect(error.code).toBe("STORE_INVALID");
    expect(error.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(readFileSync(storePath, "utf8")).toBe(before);
    expect(existsSync(`${storePath}.lock`)).toBe(false);

    const recovered = await store.withHistory((history) => ({
      history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
      result: "recovered",
    }));
    expect(recovered).toBe("recovered");
    expect((await store.load()).attempts).toHaveLength(2);
  });

  it("runtime-rejects thenable callbacks without writing and releases the lock", async () => {
    await store.persist(ATTEMPT_A);
    const before = readFileSync(storePath, "utf8");
    const asyncCallback = (history: ExecutorAttemptHistory) =>
      Promise.resolve({
        history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
        result: undefined,
      });
    const error = await captureStoreError(
      store.withHistory(
        asyncCallback as unknown as Parameters<ExecutorEvidenceStore["withHistory"]>[0],
      ),
    );
    expect(error.code).toBe("STORE_INVALID");
    expect(readFileSync(storePath, "utf8")).toBe(before);
    expect(existsSync(`${storePath}.lock`)).toBe(false);

    await store.withHistory((history) => ({
      history: { ...history, attempts: [...history.attempts, ATTEMPT_B] },
      result: undefined,
    }));
    expect((await store.load()).attempts).toHaveLength(2);
  });

  it("prevents in-place mutation of the loaded history from bypassing validation", async () => {
    await store.persist(ATTEMPT_A);
    const before = readFileSync(storePath, "utf8");
    const error = await captureStoreError(
      store.withHistory((history) => {
        (history.attempts as TransactionAttemptEvidence[]).push(ATTEMPT_B);
        return { result: undefined };
      }),
    );
    expect(error.code).toBe("STORE_INVALID");
    expect(readFileSync(storePath, "utf8")).toBe(before);
    expect(existsSync(`${storePath}.lock`)).toBe(false);
    expect((await store.load()).attempts).toHaveLength(1);
  });

  it("rejects an invalid returned history without writing", async () => {
    await store.persist(ATTEMPT_A);
    const before = readFileSync(storePath, "utf8");
    const error = await captureStoreError(
      store.withHistory((history) => ({
        history: { ...history, attempts: [...history.attempts, ATTEMPT_A] },
        result: undefined,
      })),
    );
    expect(error.code).toBe("STORE_INVALID");
    expect(readFileSync(storePath, "utf8")).toBe(before);
  });

  it("fails closed on corrupt JSON without modifying the file", async () => {
    writeFileSync(storePath, "{not json\n", "utf8");
    const error = await captureStoreError(store.load());
    expect(error.code).toBe("STORE_CORRUPT");
    expect(error.reason).toBe("invalid_format");
    expect(readFileSync(storePath, "utf8")).toBe("{not json\n");
    // No silent reset: a second load fails identically.
    const again = await captureStoreError(store.load());
    expect(again.code).toBe("STORE_CORRUPT");
    expect(readFileSync(storePath, "utf8")).toBe("{not json\n");
  });

  it("fails closed on network mismatch and forbidden material", async () => {
    const wrongNetwork: ExecutorAttemptHistory = {
      version: 1,
      network: "futurenet",
      networkPassphrase: getExpectedPassphrase("futurenet"),
      attempts: [],
    };
    writeFileSync(storePath, `${JSON.stringify(wrongNetwork)}\n`, "utf8");
    const mismatch = await captureStoreError(store.load());
    expect(mismatch.code).toBe("STORE_CORRUPT");
    expect(mismatch.reason).toBe("network_mismatch");

    const forbidden = {
      version: 1,
      network: "testnet",
      networkPassphrase: getExpectedPassphrase("testnet"),
      attempts: [{ ...ATTEMPT_A, transactionXdr: "AAAA" }],
    };
    writeFileSync(storePath, `${JSON.stringify(forbidden)}\n`, "utf8");
    const forbiddenError = await captureStoreError(store.load());
    expect(forbiddenError.code).toBe("STORE_CORRUPT");
    expect(forbiddenError.reason).toBe("forbidden_material");
  });

  it("rejects secret-bearing records on persist without writing", async () => {
    const secretAttempt = {
      ...ATTEMPT_A,
      transactionXdr: TEST_ONLY_FAKE_SECRET,
    } as unknown as TransactionAttemptEvidence;
    const error = await captureStoreError(store.persist(secretAttempt));
    expect(error.code).toBe("STORE_INVALID");
    expect(error.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(existsSync(storePath)).toBe(false);
  });

  it("never follows a symlink destination or symlink parent directory", async () => {
    const victimPath = join(tempDir, "victim.txt");
    writeFileSync(victimPath, "victim-sentinel\n", "utf8");
    symlinkSync(victimPath, storePath);

    const loadError = await captureStoreError(store.load());
    expect(loadError.code).toBe("STORE_UNREADABLE");
    const persistError = await captureStoreError(store.persist(ATTEMPT_A));
    expect(persistError.code).toBe("STORE_UNREADABLE");
    expect(readFileSync(victimPath, "utf8")).toBe("victim-sentinel\n");

    const realDir = join(tempDir, "real");
    const linkDir = join(tempDir, "link");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(realDir);
    symlinkSync(realDir, linkDir, "dir");
    const viaLink = createFilesystemExecutorEvidenceStore({
      path: join(linkDir, "evidence.json"),
      network: "testnet",
    });
    const parentError = await captureStoreError(viaLink.load());
    expect(parentError.code).toBe("STORE_INVALID");
    expect(existsSync(join(realDir, "evidence.json"))).toBe(false);
  });

  it("fails closed when the parent directory does not exist", async () => {
    const orphan = createFilesystemExecutorEvidenceStore({
      path: join(tempDir, "missing-dir", "evidence.json"),
      network: "testnet",
    });
    const error = await captureStoreError(orphan.load());
    expect(error.code).toBe("STORE_UNREADABLE");
    expect(existsSync(join(tempDir, "missing-dir"))).toBe(false);
  });

  it("round-trips evidence larger than the 64 KiB read buffer exactly", async () => {
    const attempts = Array.from({ length: 200 }, (_, index) =>
      makeAttempt({
        logical: (index + 1).toString(16).padStart(64, "0"),
        occurrence: (index + 1000).toString(16).padStart(64, "0"),
        fingerprint: (index + 2000).toString(16).padStart(64, "0"),
        txHash: (index + 3000).toString(16).padStart(64, "0"),
      }),
    );
    const history: ExecutorAttemptHistory = {
      version: 1,
      network: "testnet",
      networkPassphrase: getExpectedPassphrase("testnet"),
      attempts,
    };
    const serialized = `${JSON.stringify(history, null, 2)}\n`;
    expect(Buffer.byteLength(serialized, "utf8")).toBeGreaterThan(64 * 1024);
    writeFileSync(storePath, serialized, "utf8");

    const loaded = await store.load();
    expect(loaded.attempts).toHaveLength(200);
    const byAttemptId = new Map(attempts.map((attempt) => [attempt.attemptId, attempt]));
    for (const loadedAttempt of loaded.attempts) {
      expect(loadedAttempt).toEqual(byAttemptId.get(loadedAttempt.attemptId));
    }
  });

  it("writes exactly the selected byte view without a Node Buffer requirement", () => {
    const file = join(tempDir, "view.bin");
    const fd = openSync(file, "w");
    try {
      const view = new Uint8Array([99, 0, 128, 255, 99]).subarray(1, 4);
      writeAllSync(fd, view, (handle, bytes, offset, length, position) =>
        writeSync(handle, bytes, offset, Math.min(1, length), position),
      );
    } finally {
      closeSync(fd);
    }
    expect([...readFileSync(file)]).toEqual([0, 128, 255]);
  });

  it("writeAllSync completes partial writes and fails closed on zero or throwing writers", () => {
    const partialPath = join(tempDir, "partial.bin");
    const fd = openSync(partialPath, "w");
    try {
      writeAllSync(fd, Buffer.from("hello world, partial writes"), (f, b, o, l, p) =>
        writeSync(f, b, o, Math.min(5, l), p),
      );
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(partialPath, "utf8")).toBe("hello world, partial writes");

    const failingFd = openSync(partialPath, "w");
    try {
      let zeroCaught: unknown;
      try {
        writeAllSync(failingFd, Buffer.from("data"), () => 0);
      } catch (error) {
        zeroCaught = error;
      }
      expect(zeroCaught).toBeInstanceOf(ExecutorEvidenceStoreError);
      if (zeroCaught instanceof ExecutorEvidenceStoreError) {
        expect(zeroCaught.code).toBe("STORE_WRITE_FAILED");
      }

      let throwCaught: unknown;
      try {
        writeAllSync(failingFd, Buffer.from("data"), () => {
          throw new Error("boom-secret-marker");
        });
      } catch (error) {
        throwCaught = error;
      }
      expect(throwCaught).toBeInstanceOf(ExecutorEvidenceStoreError);
      if (throwCaught instanceof ExecutorEvidenceStoreError) {
        expect(throwCaught.code).toBe("STORE_WRITE_FAILED");
        expect(throwCaught.message).not.toContain("boom-secret-marker");
      }
    } finally {
      closeSync(failingFd);
    }
  });

  it.runIf(process.platform !== "win32")(
    "leaves previous evidence unchanged and cleans temp files on write failure",
    async () => {
      await store.persist(ATTEMPT_A);
      const before = readFileSync(storePath, "utf8");
      chmodSync(tempDir, 0o500);
      try {
        const error = await captureStoreError(store.persist(ATTEMPT_B));
        expect(["STORE_WRITE_FAILED", "STORE_UNREADABLE"]).toContain(error.code);
      } finally {
        chmodSync(tempDir, 0o700);
      }
      expect(readFileSync(storePath, "utf8")).toBe(before);
      expect(readdirSync(tempDir).sort()).toEqual(["evidence.json"]);
    },
  );

  it("does not unlink a replacement lock file when releasing its own lock", async () => {
    await store.persist(ATTEMPT_A);
    const lockPath = `${storePath}.lock`;
    await store.withHistory((history) => {
      // Simulate another holder replacing the lock file mid-transaction.
      rmSync(lockPath, { force: true });
      writeFileSync(lockPath, "replacement-holder\n", "utf8");
      return { result: history.attempts.length };
    });
    expect(readFileSync(lockPath, "utf8")).toBe("replacement-holder\n");
    rmSync(lockPath, { force: true });
    expect((await store.load()).attempts).toHaveLength(1);
    expect(existsSync(lockPath)).toBe(false);
  });
});
