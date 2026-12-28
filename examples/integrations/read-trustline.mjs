// @ts-check
import { StellarRpcClient, isSupportedNetworkName } from "@reseed-labs/stellar";

const [network, holder, code, issuer, rpcUrl] = process.argv.slice(2);
if (!isSupportedNetworkName(network) || !holder || !code || !issuer || process.argv.length > 7) {
  console.error("Usage: node examples/integrations/read-trustline.mjs <quickstart|testnet|futurenet> <holder> <asset-code> <issuer> [rpc-url]");
  process.exitCode = 2;
} else {
  try {
    const asset = /** @type {const} */ ({ type: "issued", code, issuer });
    const rpc = new StellarRpcClient(network, { ...(rpcUrl ? { rpcUrl } : {}), timeoutMs: 10_000 });
    const { latestLedger, account, trustlines } = await rpc.inspectAccount(holder, [asset]);
    const trustline = trustlines[0]?.entry ?? null;
    console.log(JSON.stringify({
      network, latestLedger, holder, requestedAsset: asset,
      account: account ? { balanceStroops: account.balanceStroops } : null,
      trustline: trustline ? { balanceStroops: trustline.balanceStroops, limitStroops: trustline.limitStroops } : null,
    }, null, 2));
  } catch {
    console.error("Unable to inspect the ledger. Check the public addresses, asset code and RPC network.");
    process.exitCode = 1;
  }
}
