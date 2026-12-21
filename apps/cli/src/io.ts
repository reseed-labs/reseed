import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { LedgerCheckpoint } from "@reseed-labs/core";
import {
  MainnetRefusedError,
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  sanitizeErrorMessage,
} from "@reseed-labs/stellar";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.js";

/**
 * Typed CLI boundary error carrying a documented exit code and sanitized message.
 */
export class CliOperationError extends Error {
  readonly exitCode: CliExitCode;
  readonly errorCode: string;

  constructor(exitCode: CliExitCode, errorCode: string, message: string) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.exitCode = exitCode;
    this.errorCode = errorCode;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Redacts sensitive seed strings from text using `@reseed-labs/stellar` sanitizer plus
 * explicit replacement for any in-memory root seed supplied during the current run.
 */
export function sanitizeCliText(text: string, rootSeed?: string): string {
  let cleaned = sanitizeErrorMessage(text);
  if (rootSeed !== undefined && rootSeed.length > 0) {
    cleaned = cleaned.split(rootSeed).join("[REDACTED_SEED]");
  }
  return cleaned;
}

/**
 * Recursively sanitizes all strings inside JSON-serializable CLI output DTOs
 * so raw seeds, `S...` keys, Bearer tokens, or URL credentials can never leak.
 */
export function sanitizeCliOutput(value: unknown, rootSeed?: string): unknown {
  if (typeof value === "string") {
    return sanitizeCliText(value, rootSeed);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeCliOutput(item, rootSeed));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[key] = sanitizeCliOutput(v, rootSeed);
      }
    }
    return out;
  }
  return value;
}

export async function readManifestJsonFile(filePath: string): Promise<unknown> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unable to read manifest file.";
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "MANIFEST_READ_FAILED",
      `Failed to read manifest file "${filePath}": ${detail}`,
    );
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new CliOperationError(
      CLI_EXIT_CODES.VALIDATION_ERROR,
      "MANIFEST_INVALID_JSON",
      `Failed to parse manifest JSON in "${filePath}".`,
    );
  }
}

export async function readCheckpointJsonFile(filePath: string): Promise<LedgerCheckpoint> {
  let rawText: string;
  try {
    const stat = await lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Checkpoint must be a regular file.");
    const handle = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Checkpoint must be a regular file.");
      rawText = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unable to read checkpoint file.";
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_READ_FAILED",
      `Failed to read checkpoint file "${filePath}": ${detail}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid JSON syntax.";
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_JSON",
      `Failed to parse checkpoint JSON in "${filePath}": ${detail}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" must contain a JSON object.`,
    );
  }

  const network = parsed["network"];
  const passphrase = parsed["networkPassphrase"];
  const ledgerSequence = parsed["ledgerSequence"];
  const ledgerId = parsed["ledgerId"];
  const closeTime = parsed["closeTime"];
  const oldestLedger = parsed["oldestLedger"];
  const protocolVersion = parsed["protocolVersion"];

  if (typeof network !== "string" || typeof passphrase !== "string") {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" must declare string network and networkPassphrase.`,
    );
  }

  try {
    assertSupportedNetworkName(network);
    assertNotMainnetPassphrase(passphrase);
    assertNetworkPassphraseMatches(network, passphrase);
  } catch (err) {
    if (err instanceof MainnetRefusedError) {
      throw new CliOperationError(
        CLI_EXIT_CODES.VALIDATION_ERROR,
        "MAINNET_REFUSED",
        err.message,
      );
    }
    const detail = err instanceof Error ? err.message : "Unsupported network in checkpoint.";
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_NETWORK",
      detail,
    );
  }

  if (
    typeof ledgerSequence !== "number" ||
    !Number.isInteger(ledgerSequence) ||
    ledgerSequence < 0
  ) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" must contain a non-negative integer ledgerSequence.`,
    );
  }

  if (typeof ledgerId !== "string" || ledgerId.length === 0) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" must contain a non-empty string ledgerId.`,
    );
  }

  if (
    closeTime !== undefined &&
    typeof closeTime !== "string" &&
    typeof closeTime !== "number"
  ) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" field closeTime must be a string or number when present.`,
    );
  }

  if (
    oldestLedger !== undefined &&
    (typeof oldestLedger !== "number" || !Number.isInteger(oldestLedger) || oldestLedger < 0)
  ) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" field oldestLedger must be a non-negative integer.`,
    );
  }

  if (
    protocolVersion !== undefined &&
    typeof protocolVersion !== "string" &&
    typeof protocolVersion !== "number"
  ) {
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_INVALID_SCHEMA",
      `Checkpoint file "${filePath}" field protocolVersion must be a string or number.`,
    );
  }

  return {
    network,
    networkPassphrase: passphrase,
    ledgerSequence,
    ledgerId,
    ...(closeTime !== undefined ? { closeTime: String(closeTime) } : {}),
    ...(oldestLedger !== undefined ? { oldestLedger } : {}),
    ...(protocolVersion !== undefined ? { protocolVersion: String(protocolVersion) } : {}),
  };
}

export async function writeCheckpointJsonFile(
  filePath: string,
  checkpoint: LedgerCheckpoint,
): Promise<void> {
  assertSupportedNetworkName(checkpoint.network);
  assertNotMainnetPassphrase(checkpoint.networkPassphrase);
  assertNetworkPassphraseMatches(checkpoint.network, checkpoint.networkPassphrase);
  const safePayload: LedgerCheckpoint = {
    network: checkpoint.network,
    networkPassphrase: checkpoint.networkPassphrase,
    ledgerSequence: checkpoint.ledgerSequence,
    ledgerId: checkpoint.ledgerId,
    ...(checkpoint.closeTime !== undefined ? { closeTime: checkpoint.closeTime } : {}),
    ...(checkpoint.oldestLedger !== undefined ? { oldestLedger: checkpoint.oldestLedger } : {}),
    ...(checkpoint.protocolVersion !== undefined
      ? { protocolVersion: checkpoint.protocolVersion }
      : {}),
  };

  const destDir = dirname(filePath);
  const tmpPath = join(
    destDir,
    `.${basename(filePath)}.tmp-${String(process.pid)}-${randomBytes(8).toString("hex")}`,
  );
  const serialized = `${JSON.stringify(safePayload, null, 2)}\n`;

  try {
    try {
      const existingStat = await lstat(filePath);
      if (existingStat.isDirectory() || existingStat.isSymbolicLink()) {
        throw new CliOperationError(
          CLI_EXIT_CODES.RPC_OR_IO_ERROR,
          "CHECKPOINT_WRITE_FAILED",
          `Checkpoint destination "${filePath}" must be a regular file, not a directory or symlink.`,
        );
      }
    } catch (statErr) {
      if (
        !(
          statErr instanceof Error &&
          "code" in statErr &&
          (statErr as { code?: unknown }).code === "ENOENT"
        )
      ) {
        throw statErr;
      }
    }

    const handle = await open(tmpPath, "wx", 0o600);
    try {
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmpPath, filePath);
    // Directory fsync is unavailable on some platforms. The file itself has
    // already been synced and atomically renamed.
    try {
      const directory = await open(destDir, fsConstants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    } catch {
      // Best-effort directory durability.
    }
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    if (err instanceof CliOperationError) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : "Unable to write checkpoint file.";
    throw new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "CHECKPOINT_WRITE_FAILED",
      `Failed to write checkpoint file "${filePath}": ${detail}`,
    );
  }
}
