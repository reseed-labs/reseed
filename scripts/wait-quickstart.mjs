import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { deriveAccountPublicKey, FriendbotClient, StellarRpcClient } from "@reseed-labs/stellar";

// Local disposable Quickstart only. Never take a network or remote URL as input.
const port = Number(process.argv[2] ?? "8000");
if (!Number.isInteger(port) || port < 1 || port > 65535 || process.argv.length > 3) {
  throw new Error("Expected a single loopback port.");
}
const origin = `http://127.0.0.1:${String(port)}`;
const rpc = new StellarRpcClient("quickstart", { rpcUrl: `${origin}/rpc` });
const faucet = new FriendbotClient("quickstart", { friendbotUrl: `${origin}/friendbot`, maxRetries: 0 });
const deadline = Date.now() + 120_000;

async function waitForQuickstart() {
  while (Date.now() < deadline) {
    try {
      await rpc.verifyReady();
      // Fresh test-only entropy per probe. Never replay an uncertain request
      // or use a fixture identity for the readiness check.
      const { publicKey } = deriveAccountPublicKey({
        network: "quickstart", rootSeed: randomBytes(32).toString("hex"), alias: "probe",
      });
      const result = await faucet.fundAccount(publicKey);
      if (result.accountId === publicKey) {
        while (Date.now() < deadline) {
          if ((await rpc.getAccountEntry(publicKey))?.accountId === publicKey) return true;
          await wait(1000);
        }
      }
    } catch {
      // RPC can be healthy before the local faucet accepts requests.
    }
    await wait(1000);
  }
  return false;
}

if (await waitForQuickstart()) {
  console.log("Quickstart RPC and Friendbot are ready.");
} else {
  console.error("Quickstart RPC or Friendbot did not become ready. Check the disposable container logs.");
  process.exitCode = 1;
}
