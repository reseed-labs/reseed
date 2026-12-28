// @ts-check
import {
  StellarRpcClient,
  buildAccountLedgerKeyBase64,
  buildTrustlineLedgerKeyBase64,
  decodeAccountEntryBase64,
  decodeTrustlineEntryBase64,
  isSupportedNetworkName,
} from "@reseed-labs/stellar";

const [network, holder, code, issuer, rpcUrl] = process.argv.slice(2);
if (!isSupportedNetworkName(network) || !holder || !code || !issuer || process.argv.length > 7) {
  console.error("Usage: node examples/integrations/read-trustline.mjs <quickstart|testnet|futurenet> <holder> <asset-code> <issuer> [rpc-url]");
  process.exitCode = 2;
} else {
  try {
    const asset = /** @type {const} */ ({ type: "issued", code, issuer });
    const accountKey = buildAccountLedgerKeyBase64(holder);
    const trustlineKey = buildTrustlineLedgerKeyBase64(holder, asset);
    const rpc = new StellarRpcClient(network, { ...(rpcUrl ? { rpcUrl } : {}), timeoutMs: 10_000 });
    await rpc.getNetwork();

    // One RPC response supplies the ledger context for both exact keys.
    // https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
    const { latestLedger, entries } = await rpc.getLedgerEntriesBase64([accountKey, trustlineKey]);
    const accountEntry = entries.find((entry) => entry.keyXdr === accountKey);
    const trustlineEntry = entries.find((entry) => entry.keyXdr === trustlineKey);
    const account = accountEntry ? decodeAccountEntryBase64(accountEntry.valXdr) : null;
    const trustline = trustlineEntry ? decodeTrustlineEntryBase64(trustlineEntry.valXdr) : null;
    if ((account && account.accountId !== holder) ||
        (trustline && (!account || trustline.accountId !== holder ||
          trustline.asset.type !== "issued" || trustline.asset.code !== code || trustline.asset.issuer !== issuer))) {
      throw new Error("RPC ledger entries did not match the requested public identities.");
    }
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
