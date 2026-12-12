import { posix } from "node:path";
import { CLI_EXIT_CODES } from "./exit-codes.js";
import { CliOperationError } from "./io.js";

/**
 * Pure, platform-independent CLI file-path helpers (issue #26).
 *
 * Input is converted to forward-slash form and normalized with `node:path`
 * POSIX rules, so simulated Windows drive/UNC paths behave identically on
 * POSIX and Windows hosts. This module is intentionally not wired into
 * `io.ts`/`cli.ts`/`parser.ts` yet; a follow-up can adopt it there.
 */
export const INVALID_FILE_PATH_ERROR_CODE = "INVALID_FILE_PATH" as const;
export const CHECKPOINT_TARGET_INVALID_ERROR_CODE = "CHECKPOINT_TARGET_INVALID" as const;

function invalidFilePath(message: string): CliOperationError {
  return new CliOperationError(
    CLI_EXIT_CODES.USAGE_ERROR,
    INVALID_FILE_PATH_ERROR_CODE,
    message,
  );
}

/**
 * Returns true for Windows drive paths (`C:\…`, `C:/…`, drive-relative
 * `C:…`) and UNC paths (`\\server\share\…`, `//server/share/…`, including
 * mixed-separator forms). A leading `//` is treated as UNC rather than a
 * POSIX double-slash path.
 */
export function isWindowsDriveOrUncPath(value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return true;
  }
  const first = trimmed[0];
  const second = trimmed[1];
  return (
    (first === "\\" || first === "/") && (second === "\\" || second === "/")
  );
}

function stripSurroundingQuotes(trimmed: string): string {
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/**
 * Normalizes a user-supplied CLI file path to forward-slash form: trims
 * surrounding whitespace and one pair of matching surrounding quotes,
 * converts `\` separators to `/`, and lexically resolves `.`/`..`/duplicate
 * separators via `node:path` POSIX rules.
 *
 * Rejects (exit `2`, code `INVALID_FILE_PATH`): non-strings, NUL bytes,
 * empty paths, and paths ending with a directory separator (`foo/`,
 * `C:\dir\`, roots such as `/` or `C:\`).
 */
export function normalizeCliFilePath(rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw invalidFilePath("File path must be a string.");
  }
  if (rawPath.includes("\0")) {
    throw invalidFilePath("File path must not contain NUL bytes.");
  }
  const unquoted = stripSurroundingQuotes(rawPath.trim());
  if (unquoted.length === 0) {
    throw invalidFilePath("File path must not be empty.");
  }
  if (unquoted.endsWith("/") || unquoted.endsWith("\\")) {
    throw invalidFilePath(
      "File path must name a file and must not end with a directory separator.",
    );
  }

  const slashed = unquoted.replace(/\\/g, "/");
  // `posix.normalize` collapses a leading `//`, so preserve a UNC-style
  // double-separator prefix explicitly around normalization.
  const isUncLike = slashed.startsWith("//");
  const inner = posix.normalize(
    isUncLike ? slashed.replace(/^\/+/, "") : slashed,
  );
  if (inner.length === 0 || inner === ".") {
    throw invalidFilePath("File path must name a file.");
  }
  const normalized = isUncLike ? `//${inner}` : inner;
  if (normalized.length === 0 || normalized === "." || normalized === "/") {
    throw invalidFilePath("File path must name a file.");
  }
  if (normalized.endsWith("/")) {
    throw invalidFilePath(
      "File path must name a file and must not end with a directory separator.",
    );
  }
  return normalized;
}

function isRootOrSharePath(normalized: string): boolean {
  if (/^[A-Za-z]:$/.test(normalized) || /^[A-Za-z]:\/$/.test(normalized)) {
    return true;
  }
  // UNC server/share root (e.g. `//server/share`) names a share, not a file.
  return /^\/\/[^/]+\/[^/]+$/.test(normalized);
}

/**
 * Validates a checkpoint file target and returns its normalized form.
 * Shape failures from {@link normalizeCliFilePath} are reported as exit `4`
 * with code `CHECKPOINT_TARGET_INVALID`, as are directory roots and UNC
 * share roots (`C:`, `//server/share`).
 */
export function validateCheckpointFileTarget(rawPath: string): string {
  let normalized: string;
  try {
    normalized = normalizeCliFilePath(rawPath);
  } catch (error) {
    if (error instanceof CliOperationError) {
      throw new CliOperationError(
        CLI_EXIT_CODES.RPC_OR_IO_ERROR,
        CHECKPOINT_TARGET_INVALID_ERROR_CODE,
        `Invalid checkpoint file target: ${error.message}`,
      );
    }
    throw error;
  }
  if (isRootOrSharePath(normalized)) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      CHECKPOINT_TARGET_INVALID_ERROR_CODE,
      "Checkpoint file target must name a file, not a directory root or UNC share.",
    );
  }
  return normalized;
}
