# Live network verification · 19 December 2026 UTC

## Local Quickstart

The pinned container digest was `sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b`. RPC and Friendbot used loopback only. The harness removes its own containers. The [reset suite](../../../../test/e2e/quickstart-reset-recovery.e2e.ts) exercises initial provisioning, repeat, replacement with a fresh chain, checkpoint preservation, explicit acceptance, final verification, prior payment discharge across reset and an unresolved negative control. The [command ledger](07-testing-verification.md) records full runs.

### First-run reproduction

1. On `818ad7c`, RPC already reported healthy but funding failed. A second apply could not reuse the recorded funding intents. The tutorial harness had been doing a separate readiness check.
2. With the local faucet probe, funding succeeded. On the next attempt the data entry was pending at the first observation. Resolution confirmed it, then the trustline hit the same issue. Neither transaction was blindly retried.
3. On `7f8bd2794075426989f2272b0ea4d04f6cd56bd8`, a clean installation and build, a disposable network on port 8000 and both fixes produced a successful walkthrough. The readiness check took 16.67 seconds. Validate and both plans exited 0 with identical plan bytes. Initial verify returned the expected 5. Dry run returned 0. First apply took 6.03 seconds and reported five present, zero missing, drifted or unknown. Verify returned 0. Repeat took 0.23 seconds, reported no signature or submission and preserved the evidence file byte-for-byte. Status, inspection, public export and resolution returned 0.
4. Repeated on `ee403f3` with the other fixes. First apply took 6.69 seconds. Two additional completed, isolated `manageData` intents changed the holder's `fixture` value to `after` then removed it with null. Both submitted once, verified with exit 0 and repeated with no submission. Each deliberate payload had its own retained evidence file. No ambiguous history was discarded.

### Public Testnet

The local smoke test ran against [Stellar Testnet RPC](https://soroban-testnet.stellar.org) and [Friendbot](https://friendbot.stellar.org/) at `0477399c13834a95eeced28108f882cc9ab6ff76`. This was a local disposable development test. No GitHub environment, shared seed or production credentials were used. The workflow's stricter Testnet restrictions remain intact.

Reproduce with fresh test-only environment entropy, a version 1 manifest and two derived aliases. Fund `issuer` via Friendbot. Create `holder` from it with 10 XLM. Declare asset alias `audit`, code RST, and a holder trustline limited to 10. Validate, plan, dry-run, apply the setup and verify. Add payment alias `transfer` for 1 RST to the holder. Use the same evidence store and explicit payment authorization. Reapply that identical manifest and inspect. Do not reuse the addresses below for a future run.

* Issuer [GD34JXDS4JDGQYREI5LFWNV3ILQSXS7TITBFPRP37UJEOZWL6YJPJYPZ](https://stellar.expert/explorer/testnet/account/GD34JXDS4JDGQYREI5LFWNV3ILQSXS7TITBFPRP37UJEOZWL6YJPJYPZ)
* Holder [GDUR4DD2FVEKPTMPTJ73KFZG3LSFEZJKFKKHGBWMAV6327YN77EJNBX2](https://stellar.expert/explorer/testnet/account/GDUR4DD2FVEKPTMPTJ73KFZG3LSFEZJKFKKHGBWMAV6327YN77EJNBX2)

| Operation | Ledger | Transaction hash and explorer | RPC status |
|---|---|---|---|
| Fund issuer | 6331744 | [`a0abf6b0e8ea15a4a3bcb911fe7b91c5b67c2c18cf252d22e850d867dac95b6f`](https://stellar.expert/explorer/testnet/tx/a0abf6b0e8ea15a4a3bcb911fe7b91c5b67c2c18cf252d22e850d867dac95b6f) | SUCCESS / txSuccess |
| Create holder | 6331745 | [`a5f4ad7262dcdce5989313281b9b638f72ba008e0c22b2da97b02fe9a81d180b`](https://stellar.expert/explorer/testnet/tx/a5f4ad7262dcdce5989313281b9b638f72ba008e0c22b2da97b02fe9a81d180b) | SUCCESS / txSuccess |
| Trust RST | 6331746 | [`e562f4a4b82223290e6cf248d7d6ebecebfb34e362a951f9d5919c4b3bdae305`](https://stellar.expert/explorer/testnet/tx/e562f4a4b82223290e6cf248d7d6ebecebfb34e362a951f9d5919c4b3bdae305) | SUCCESS / txSuccess |
| Pay 1 RST | 6331748 | [`ee724a0d6725bb49b25bb3265fc95ccfe1151ad9b04f879f98854baff82b214d`](https://stellar.expert/explorer/testnet/tx/ee724a0d6725bb49b25bb3265fc95ccfe1151ad9b04f879f98854baff82b214d) | SUCCESS / txSuccess |

RPC confirmed all four hashes. The account sequences remained 27194633406644226 and 27194637701611521 after repeat, and the holder had 10,000,000 stroops of RST. Repeat apply reported signed false and submitted false. The transaction-specific result discharged the payment for execution. Ordinary verify returned 5 with `PAYMENT_UNVERIFIABLE`, as required. Explorer links are conveniences. Independent verification used RPC, and resets or history expiry may remove public evidence.

## Network and SAC inspection

Both public doctor checks passed. The separate read-only probe derived each native asset ID, fetched its contract instance over RPC and checked both the decoded address and executable. The ledger column records the nearby latest-ledger observation, not an exact inclusion ledger.

| Network | Protocol | Latest ledger | Native SAC | Result |
|---|---|---|---|
| testnet | 30 | 6331770 | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | Existing stellarAsset instance |
| futurenet | 30 | 411210 | `CB64D3G7SM2RTH6JSGG34DDTFTQ5CFDKVDZJZSODMCX4NJ2HV2KN7OHT` | Existing stellarAsset instance |

Futurenet [RPC](https://rpc-futurenet.stellar.org) was verified read-only. No Futurenet write path was exercised. The identifiers belong to pre-existing network assets. Derivation alone proves no deployment. Reseed can inspect stored contract data and prepare unsigned SAC operations. Live deployment, arbitrary contract execution and upgrade history are outside the supported execution path.

The refusal suites checked prohibited network names and passphrase boundaries without contacting that network. No mainnet or custom contract operation was submitted.
