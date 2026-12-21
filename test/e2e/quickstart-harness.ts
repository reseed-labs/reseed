import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { deriveAccountPublicKey, FriendbotClient, StellarRpcClient, type RpcHealth, type RpcLatestLedger } from "@reseed-labs/stellar";

const execFileAsync = promisify(execFile);

/**
 * Pinned Stellar Quickstart image digest (no unpinned `:latest` tag).
 */
export const PINNED_QUICKSTART_IMAGE =
  "docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b";

export const DEFAULT_READINESS_TIMEOUT_MS = 120_000;
const READINESS_POLL_INTERVAL_MS = 1_000;

export interface DisposableQuickstartInstance {
  readonly containerName: string;
  readonly port: number;
  readonly rpcUrl: string;
  readonly friendbotUrl: string;
  stop(): Promise<void>;
  waitForReady(options?: {
    readonly minLedgerSequence?: number;
    readonly timeoutMs?: number;
  }): Promise<{ readonly health: RpcHealth; readonly latestLedger: RpcLatestLedger }>;
  waitForNextLedgers(minSequence: number, timeoutMs?: number): Promise<RpcLatestLedger>;
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => {
          reject(new Error("Failed to allocate an ephemeral loopback port."));
        });
        return;
      }
      const port = address.port;
      server.close((closeErr) => {
        if (closeErr !== undefined) {
          reject(closeErr);
          return;
        }
        resolve(port);
      });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function removeDockerContainerQuietly(containerName: string): Promise<void> {
  try {
    await execFileAsync("docker", ["rm", "-f", containerName], { timeout: 30_000 });
  } catch {
    // Ignore already-removed containers during cleanup.
  }
}

const PINNED_SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/i;
const DOCKER_TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/**
 * Validates that a Quickstart container image reference is explicitly pinned
 * via a non-`latest` version tag or immutable `@sha256:<64-hex>` digest.
 * Rejects empty references, `:latest` tags, and untagged references (which
 * implicitly resolve to `:latest`, e.g. `docker.io/stellar/quickstart`).
 */
export function validatePinnedQuickstartImage(rawImage: string): string {
  const trimmed = rawImage.trim();
  if (trimmed.length === 0 || trimmed !== rawImage || /\s/.test(trimmed)) {
    throw new Error("Quickstart container image reference must be a non-empty string without whitespace.");
  }

  const atIndex = trimmed.indexOf("@");
  if (atIndex !== -1) {
    const namePart = trimmed.slice(0, atIndex);
    const digestPart = trimmed.slice(atIndex + 1);
    if (namePart.length === 0 || !PINNED_SHA256_DIGEST_PATTERN.test(digestPart)) {
      throw new Error(
        `Refusing malformed Quickstart digest reference "${trimmed}". Expected <image>@sha256:<64-hex>.`,
      );
    }
    const lastSlashInName = namePart.lastIndexOf("/");
    const tailInName = lastSlashInName >= 0 ? namePart.slice(lastSlashInName + 1) : namePart;
    const colonInTail = tailInName.indexOf(":");
    if (colonInTail !== -1) {
      const tagBeforeDigest = tailInName.slice(colonInTail + 1);
      if (tagBeforeDigest.toLowerCase() === "latest" || tagBeforeDigest.length === 0) {
        throw new Error(
          `Refusing Quickstart image reference "${trimmed}" using ambiguous ":latest" or empty tag.`,
        );
      }
    }
    return trimmed;
  }

  const lastSlash = trimmed.lastIndexOf("/");
  const tail = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  const colonIndex = tail.indexOf(":");
  if (colonIndex === -1) {
    throw new Error(
      `Refusing untagged Quickstart image reference "${trimmed}" (implicitly resolves to ":latest"). Pin an explicit version tag or @sha256 digest.`,
    );
  }

  const repositoryName = tail.slice(0, colonIndex);
  const tag = tail.slice(colonIndex + 1);
  if (
    repositoryName.length === 0 ||
    tag.length === 0 ||
    tag.toLowerCase() === "latest" ||
    !DOCKER_TAG_PATTERN.test(tag)
  ) {
    throw new Error(
      `Refusing unpinned Quickstart image reference "${trimmed}". Specify an explicit non-latest version tag or @sha256 digest.`,
    );
  }

  return trimmed;
}

/**
 * Starts an isolated, disposable Stellar Quickstart container with `--local --enable rpc`
 * on a dynamically allocated `127.0.0.1` port. Callers must stop it via `stop()` in `finally`/`afterAll`.
 */
export async function startDisposableQuickstart(
  label = "e2e",
): Promise<DisposableQuickstartInstance> {
  const image = validatePinnedQuickstartImage(
    process.env["RESEED_E2E_QUICKSTART_IMAGE"] ?? PINNED_QUICKSTART_IMAGE,
  );

  const port = await allocateFreeLoopbackPort();
  const suffix = randomBytes(4).toString("hex");
  const containerName = `reseed-qs-${label}-${suffix}`;

  try {
    await execFileAsync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "-p",
        `127.0.0.1:${String(port)}:8000`,
        "--name",
        containerName,
        image,
        "--local",
        "--enable",
        "rpc",
      ],
      { timeout: 60_000 },
    );
  } catch (err) {
    await removeDockerContainerQuietly(containerName);
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to start Quickstart container "${containerName}": ${detail}`, {
      cause: err,
    });
  }

  const rpcUrl = `http://127.0.0.1:${String(port)}/rpc`;
  const friendbotUrl = `http://127.0.0.1:${String(port)}/friendbot`;
  const rpcClient = new StellarRpcClient("quickstart", { rpcUrl, timeoutMs: 5_000 });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    await removeDockerContainerQuietly(containerName);
  };

  let faucetReady = false;
  // Disposable test-only accounts probe faucet readiness without replaying an uncertain request.
  const probeSeed = randomBytes(32).toString("hex");
  let probeNumber = 0;
  const waitForReady = async (
    options: { readonly minLedgerSequence?: number; readonly timeoutMs?: number } = {},
  ): Promise<{ readonly health: RpcHealth; readonly latestLedger: RpcLatestLedger }> => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
    const minLedgerSequence = options.minLedgerSequence ?? 1;
    const deadline = Date.now() + timeoutMs;
    let lastError = "Timed out before Quickstart RPC responded.";

    while (Date.now() < deadline) {
      try {
        const [{ health }, latestLedger] = await Promise.all([
          rpcClient.verifyReady(),
          rpcClient.getLatestLedger(),
        ]);
        if (latestLedger.sequence >= minLedgerSequence) {
          if (!faucetReady) {
            const publicKey = deriveAccountPublicKey({
              rootSeed: probeSeed, network: "quickstart", alias: `probe-${String(++probeNumber)}`,
            }).publicKey;
            await new FriendbotClient("quickstart", { friendbotUrl, maxRetries: 0 }).fundAccount(publicKey);
            faucetReady = true;
          }
          return { health, latestLedger };
        }
        lastError = `RPC status=${health.status}, sequence=${String(latestLedger.sequence)}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      await sleep(READINESS_POLL_INTERVAL_MS);
    }

    throw new Error(
      `Quickstart "${containerName}" did not become ready within ${String(timeoutMs)}ms (${lastError}).`,
    );
  };

  const waitForNextLedgers = async (
    minSequence: number,
    timeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
  ): Promise<RpcLatestLedger> => {
    const deadline = Date.now() + timeoutMs;
    let lastError = "Ledger sequence did not reach target.";

    while (Date.now() < deadline) {
      try {
        const latest = await rpcClient.getLatestLedger();
        if (latest.sequence >= minSequence) {
          return latest;
        }
        lastError = `Current ledger sequence ${String(latest.sequence)} < target ${String(minSequence)}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      await sleep(READINESS_POLL_INTERVAL_MS);
    }

    throw new Error(
      `Quickstart "${containerName}" did not reach ledger ${String(minSequence)} within ${String(timeoutMs)}ms (${lastError}).`,
    );
  };

  return {
    containerName,
    port,
    rpcUrl,
    friendbotUrl,
    stop,
    waitForReady,
    waitForNextLedgers,
  };
}
