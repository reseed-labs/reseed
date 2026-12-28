// @ts-check
import { createFilesystemExecutorEvidenceStore } from "@reseed-labs/cli";
import { buildEvidenceRecoveryReport } from "@reseed-labs/core";
import { isSupportedNetworkName } from "@reseed-labs/stellar";

const [network, path] = process.argv.slice(2);
if (!isSupportedNetworkName(network) || !path || process.argv.length !== 4) {
  console.error("Usage: node examples/integrations/inspect-recovery.mjs <quickstart|testnet|futurenet> <evidence.json>");
  process.exitCode = 2;
} else {
  try {
    const { format, history } = await createFilesystemExecutorEvidenceStore({ network, path }).snapshot();
    if (!format.exists) {
      console.error("Evidence file is missing. Locate the original journal before resuming.");
      process.exitCode = 4;
    } else {
      console.log(JSON.stringify(buildEvidenceRecoveryReport(history), null, 2));
    }
  } catch {
    console.error("Evidence inspection failed. Check that the selected network and journal are correct.");
    process.exitCode = 4;
  }
}
