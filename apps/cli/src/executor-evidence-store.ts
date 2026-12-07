/**
 * Filesystem implementation of the core `ExecutorEvidenceStorePort`
 * (ADR-0007 D6), owned by the CLI layer. Core remains pure: this module is
 * the only place that knows the on-disk evidence format.
 *
 * Locking: every operation runs as a lock-scoped transaction — acquire an
 * exclusive lock file, read and validate, (for writes) validate the new
 * history, atomically replace the store file via tmp+rename in the same
 * verified directory, then release the lock. `withHistory()` callbacks are
 * **synchronous**: they receive a deeply frozen defensive copy of the loaded
 * history and return the next history (or none for read-only). Returning a
 * Promise/thenable, throwing, or attempting to mutate the frozen input
 * rejects the transaction without writing and always releases the lock.
 * Callers must never perform RPC or other async work inside the callback;
 * the lock is held only for local file processing.
 *
 * Symlink/TOCTOU hardening: parent directory must be a real directory (not a
 * symlink); store, lock, and temp files are opened with `O_EXCL|O_NOFOLLOW`
 * where supported and verified via `fstat` to be regular files through the
 * opened handle. Evidence is never read through a symlink. Residual risk:
 * path-component races above the verified parent (needing `openat2`-style
 * guarantees unavailable in Node) are mitigated by holding the lock file in
 * that parent and unlinking it only when inode/device ownership verifies
 * against the opened handle — on both the normal release path and
 * acquire-failure cleanup. When ownership cannot be established (e.g. the
 * verification `fstat` itself failed), the lock file is left in place for
 * manual recovery rather than risking deletion of another holder's lock.
 *
 * Durability: temp file is `fsync`ed before rename; directory sync after
 * rename is best-effort (ADR-0007 D6.5 — atomic rename alone is not a
 * power-loss guarantee). The store never contains secrets or XDR
 * (`assertEvidenceRecordSafe` / history validation rejects them), and a
 * corrupt or mismatched store fails closed — it is never silently reset.
 */
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import {
  assertEvidenceRecordSafe,
  validateAttemptHistory,
  type ExecutorAttemptHistory,
  type ExecutorEvidenceIntegrityReason,
  type ExecutorEvidenceStorePort,
  type TransactionAttemptEvidence,
} from "@reseed/core";
import {
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  sanitizeErrorMessage,
  type SupportedNetwork,
} from "@reseed/stellar";

export type ExecutorEvidenceStoreErrorCode =
  | "LOCK_CONTENDED"
  | "STORE_CORRUPT"
  | "STORE_UNREADABLE"
  | "STORE_WRITE_FAILED"
  | "STORE_INVALID";

export class ExecutorEvidenceStoreError extends Error {
  readonly code: ExecutorEvidenceStoreErrorCode;
  readonly reason?: ExecutorEvidenceIntegrityReason;

  constructor(
    code: ExecutorEvidenceStoreErrorCode,
    message: string,
    options: { readonly reason?: ExecutorEvidenceIntegrityReason | undefined } = {},
  ) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
    if (options.reason !== undefined) {
      this.reason = options.reason;
    }
  }
}

export interface ExecutorEvidenceStore extends ExecutorEvidenceStorePort {
  /**
   * Lock-scoped, synchronous read-modify-write transaction. The callback
   * receives a deeply frozen copy of the current history and must return
   * `{result}` (read-only, no write) or `{history, result}` (validated and
   * atomically persisted before the lock is released). Returning a Promise
   * or thenable rejects the transaction without writing.
   */
  withHistory<T>(
    fn: (history: ExecutorAttemptHistory) =>
      | { readonly result: T }
      | { readonly history: ExecutorAttemptHistory; readonly result: T },
  ): Promise<T>;
}

export interface FilesystemExecutorEvidenceStoreDeps {
  /** Explicit evidence file path (directory must already exist). */
  readonly path: string;
  readonly network: SupportedNetwork;
}

const nofollowValue: unknown = Reflect.get(fsConstants, "O_NOFOLLOW");
const NOFOLLOW: number = typeof nofollowValue === "number" ? nofollowValue : 0;

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function"
  );
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object") {
    return;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  Object.freeze(value);
}

function frozenClone<T>(value: T): T {
  const clone: T = structuredClone(value);
  deepFreeze(clone);
  return clone;
}

function corruptError(reason: ExecutorEvidenceIntegrityReason | undefined): ExecutorEvidenceStoreError {
  return new ExecutorEvidenceStoreError(
    "STORE_CORRUPT",
    "Evidence store is corrupt or mismatched.",
    reason !== undefined ? { reason } : {},
  );
}

/**
 * Writes the complete buffer, looping over partial writes. Zero progress or
 * a writer error fails as `STORE_WRITE_FAILED` with a generic message.
 * Exported for direct testing of the partial-write loop.
 */
export function writeAllSync(
  fd: number,
  data: Buffer,
  writeFn?: (
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ) => number,
): void {
  const write = writeFn ?? ((f, b, o, l, p) => writeSync(f, b, o, l, p));
  let offset = 0;
  while (offset < data.length) {
    let written: number;
    try {
      written = write(fd, data, offset, data.length - offset, null);
    } catch {
      throw new ExecutorEvidenceStoreError(
        "STORE_WRITE_FAILED",
        "Evidence store could not be written.",
      );
    }
    if (!Number.isInteger(written) || written <= 0) {
      throw new ExecutorEvidenceStoreError(
        "STORE_WRITE_FAILED",
        "Evidence store could not be written.",
      );
    }
    offset += written;
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

export function createFilesystemExecutorEvidenceStore(
  deps: FilesystemExecutorEvidenceStoreDeps,
): ExecutorEvidenceStore {
  if (typeof deps.path !== "string" || deps.path.length === 0) {
    throw new ExecutorEvidenceStoreError(
      "STORE_INVALID",
      "Evidence store path must be a non-empty string.",
    );
  }
  try {
    assertSupportedNetworkName(deps.network);
    assertNotMainnetPassphrase(getExpectedPassphrase(deps.network));
  } catch {
    throw new ExecutorEvidenceStoreError(
      "STORE_INVALID",
      "Evidence store network is not supported.",
    );
  }
  const storePath = deps.path;
  const lockPath = `${storePath}.lock`;
  const network = deps.network;

  function emptyHistory(): ExecutorAttemptHistory {
    return {
      version: 1,
      network,
      networkPassphrase: getExpectedPassphrase(network),
      attempts: [],
    };
  }

  function verifyParentDir(): string {
    const dir = dirname(storePath);
    let stat: Stats;
    try {
      stat = lstatSync(dir);
    } catch {
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store directory is unavailable.",
      );
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ExecutorEvidenceStoreError(
        "STORE_INVALID",
        "Evidence store parent must be a regular directory.",
      );
    }
    return dir;
  }

  /**
   * Unlinks the lock path only when it still names the exact file (inode +
   * device) this holder created. When ownership cannot be established the
   * file is left for manual recovery rather than risking deletion of
   * another holder's lock. Residual race: a same-inode replacement swapped
   * in between the check and unlink cannot be excluded with pathname-based
   * unlink APIs; the lock directory is trusted composition-root state.
   */
  function unlinkLockIfOwned(ino: number, dev: number): void {
    try {
      const stat = lstatSync(lockPath);
      if (!stat.isSymbolicLink() && stat.ino === ino && stat.dev === dev) {
        unlinkSync(lockPath);
      }
    } catch {
      // Ownership cannot be established: leave the lock for manual recovery.
    }
  }

  function acquireLock(): { readonly handle: number; readonly ino: number; readonly dev: number } {
    let handle: number;
    try {
      handle = openSync(
        lockPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW,
        0o600,
      );
    } catch (error) {
      if (errorCode(error) === "EEXIST") {
        throw new ExecutorEvidenceStoreError(
          "LOCK_CONTENDED",
          "Evidence store is locked by another transaction.",
        );
      }
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store lock could not be acquired.",
      );
    }
    let verifiedStat: Stats | undefined;
    try {
      const stat = fstatSync(handle);
      verifiedStat = stat;
      if (!stat.isFile()) {
        throw new ExecutorEvidenceStoreError(
          "STORE_INVALID",
          "Evidence store lock is not a regular file.",
        );
      }
      return { handle, ino: stat.ino, dev: stat.dev };
    } catch (error) {
      try {
        closeSync(handle);
      } catch {
        // Best-effort cleanup below still attempts verified unlink.
      }
      // Only unlink when ownership was established via fstat on our handle;
      // otherwise leave the lock file for manual recovery.
      if (verifiedStat !== undefined) {
        unlinkLockIfOwned(verifiedStat.ino, verifiedStat.dev);
      }
      if (error instanceof ExecutorEvidenceStoreError) {
        throw error;
      }
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store lock could not be verified.",
      );
    }
  }

  function releaseLock(lock: { readonly handle: number; readonly ino: number; readonly dev: number }): void {
    try {
      closeSync(lock.handle);
    } catch {
      // Continue to inode-verified unlink below.
    }
    unlinkLockIfOwned(lock.ino, lock.dev);
  }

  function readHistoryUnlocked(): ExecutorAttemptHistory {
    // Reject symlink destinations before opening (lstat never follows).
    // Where the platform supports O_NOFOLLOW the open below additionally
    // refuses to follow a link swapped in after this check, and the opened
    // handle is fstat-verified as a regular file.
    let destStat: Stats;
    try {
      destStat = lstatSync(storePath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return emptyHistory();
      }
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store is unreadable.",
      );
    }
    if (destStat.isSymbolicLink() || !destStat.isFile()) {
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store is not a regular file.",
      );
    }
    let handle: number;
    try {
      handle = openSync(storePath, fsConstants.O_RDONLY | NOFOLLOW);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return emptyHistory();
      }
      throw new ExecutorEvidenceStoreError(
        "STORE_UNREADABLE",
        "Evidence store is unreadable.",
      );
    }
    try {
      const stat = fstatSync(handle);
      if (!stat.isFile()) {
        throw new ExecutorEvidenceStoreError(
          "STORE_UNREADABLE",
          "Evidence store is not a regular file.",
        );
      }
      const chunks: Buffer[] = [];
      const buffer = Buffer.alloc(64 * 1024);
      for (;;) {
        const bytesRead = readSync(handle, buffer, 0, buffer.length, null);
        if (bytesRead === 0) {
          break;
        }
        // Copy every chunk: subarray views would alias the reused buffer and
        // corrupt all but the last chunk of multi-chunk files.
        chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let raw: unknown;
      try {
        raw = JSON.parse(text) as unknown;
      } catch {
        throw corruptError("invalid_format");
      }
      const validated = validateAttemptHistory(raw, network);
      if (!validated.ok) {
        const firstCode = validated.issues[0]?.code;
        const reason: ExecutorEvidenceIntegrityReason =
          firstCode === "NETWORK_MISMATCH" || firstCode === "NETWORK_PASSPHRASE_MISMATCH"
            ? "network_mismatch"
            : firstCode === "FORBIDDEN_EVIDENCE_MATERIAL"
              ? "forbidden_material"
              : firstCode === "INCONSISTENT_IDENTITY_FINGERPRINT" ||
                  firstCode === "DUPLICATE_TX_HASH"
                ? "identity_conflict"
                : "corrupt_history";
        throw corruptError(reason);
      }
      return validated.history;
    } finally {
      closeSync(handle);
    }
  }

  function writeHistoryAtomically(dir: string, history: ExecutorAttemptHistory): void {
    const tmpPath = join(
      dir,
      `.${basename(storePath)}.tmp-${String(process.pid)}-${randomBytes(8).toString("hex")}`,
    );
    let handle: number | undefined;
    try {
      assertEvidenceRecordSafe(history);
      handle = openSync(
        tmpPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW,
        0o600,
      );
      if (!fstatSync(handle).isFile()) {
        throw new ExecutorEvidenceStoreError(
          "STORE_WRITE_FAILED",
          "Evidence store temporary file is not a regular file.",
        );
      }
      writeAllSync(handle, Buffer.from(`${JSON.stringify(history, null, 2)}\n`, "utf8"));
      fsyncSync(handle);
      closeSync(handle);
      handle = undefined;
      renameSync(tmpPath, storePath);
    } catch (error) {
      if (handle !== undefined) {
        try {
          closeSync(handle);
        } catch {
          // Preserve the original failure.
        }
      }
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort tmp cleanup.
      }
      if (error instanceof ExecutorEvidenceStoreError) {
        throw error;
      }
      throw new ExecutorEvidenceStoreError(
        "STORE_WRITE_FAILED",
        "Evidence store could not be written.",
      );
    }
    // Best-effort directory sync (ADR-0007 D6.5 durability limitation).
    try {
      const dirHandle = openSync(dir, fsConstants.O_RDONLY);
      try {
        fsyncSync(dirHandle);
      } finally {
        closeSync(dirHandle);
      }
    } catch {
      // Directory sync is best-effort only.
    }
  }

  function validateReturnedHistory(history: ExecutorAttemptHistory): ExecutorAttemptHistory {
    const validated = validateAttemptHistory(history, network);
    if (!validated.ok) {
      throw new ExecutorEvidenceStoreError(
        "STORE_INVALID",
        "Evidence history returned by the transaction callback is invalid.",
      );
    }
    return validated.history;
  }

  function withHistorySync<T>(
    fn: (history: ExecutorAttemptHistory) =>
      | { readonly result: T }
      | { readonly history: ExecutorAttemptHistory; readonly result: T },
  ): T {
    const dir = verifyParentDir();
    const lock = acquireLock();
    try {
      const current = readHistoryUnlocked();
      const frozenInput = frozenClone(current);
      let outcome:
        | { readonly result: T }
        | { readonly history: ExecutorAttemptHistory; readonly result: T };
      try {
        outcome = fn(frozenInput);
        if (isThenable(outcome)) {
          throw new ExecutorEvidenceStoreError(
            "STORE_INVALID",
            "Evidence history callback must be synchronous.",
          );
        }
      } catch (error) {
        if (error instanceof ExecutorEvidenceStoreError) {
          throw error;
        }
        throw new ExecutorEvidenceStoreError(
          "STORE_INVALID",
          "Evidence history callback failed.",
        );
      }
      if ("history" in outcome && outcome.history !== frozenInput) {
        writeHistoryAtomically(dir, validateReturnedHistory(outcome.history));
      }
      return outcome.result;
    } finally {
      releaseLock(lock);
    }
  }

  function asPromise<T>(run: () => T): Promise<T> {
    try {
      return Promise.resolve(run());
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new ExecutorEvidenceStoreError("STORE_INVALID", "Evidence store operation failed."),
      );
    }
  }

  return {
    load(): Promise<ExecutorAttemptHistory> {
      return asPromise(() => withHistorySync((history) => ({ result: frozenClone(history) })));
    },
    persist(attempt: TransactionAttemptEvidence): Promise<void> {
      return asPromise(() => {
        withHistorySync((history) => {
          assertEvidenceRecordSafe(attempt);
          const attempts = history.attempts.filter(
            (existing) => existing.attemptId !== attempt.attemptId,
          );
          return {
            history: { ...history, attempts: [...attempts, structuredClone(attempt)] },
            result: undefined,
          };
        });
      });
    },
    withHistory<T>(
      fn: (history: ExecutorAttemptHistory) =>
        | { readonly result: T }
        | { readonly history: ExecutorAttemptHistory; readonly result: T },
    ): Promise<T> {
      return asPromise(() => withHistorySync(fn));
    },
  };
}
