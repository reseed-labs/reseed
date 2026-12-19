# Security Policy

Reseed is a developer tool awaiting its first stable release for Stellar `quickstart`, `testnet`, and
`futurenet`. It is designed for **test-only keys** and refuses mainnet.

## Supported versions

| Version | Supported |
| --- | --- |
| `main` | Yes |
| Pre-1.0 tags and branches | No |

Security fixes are applied to `main` only. Older tags and long-lived branches
are not supported. At stable launch, support will cover the latest minor release of each explicitly
supported major version. The launch announcement will name those major versions.
Changes to the support window require an owner decision and public notice.
The [maintainer guide](docs/maintainer-guide.md) explains the transition and deprecation policy.

## Reporting a vulnerability

Please use GitHub private vulnerability reporting:

https://github.com/reseed-labs/reseed/security/advisories/new

Do not open a public issue for a suspected vulnerability. Include, where
possible:

- the affected command, package, or file;
- reproduction steps and the observed impact;
- the Reseed commit or version;
- whether the issue requires a live RPC endpoint, Quickstart, or a specific
  manifest;
- a suggested fix, if you have one.

Use **test-only** keys and values in reports. Do not include real funded keys,
production credentials, or third-party secrets.

## Response expectations

- We aim to acknowledge reports within **7 calendar days**.
- We aim to complete an initial assessment within **14 calendar days**.
- Fixes are best effort before the first stable release. We do not guarantee a fix
  timeline or a particular release date.
- We may ask for a minimal reproduction or additional test-only evidence.

## Scope and threat model

- **Test keys only:** Reseed derives and signs with test-only keys for
  `quickstart`, `testnet`, and `futurenet`. Never use real, funded, or
  production keys with Reseed.
- **Mainnet is refused:** Mainnet network names, passphrases, network IDs, and
  mainnet-like RPC URLs are rejected. A report that demonstrates a mainnet
  bypass is in scope.
- **Supported networks only:** `quickstart`, `testnet`, and `futurenet`.
- **RPC only:** Reseed uses Stellar RPC and the network Friendbot. It does not
  support Horizon.
- **Secret handling:** Diagnostics, logs, JSON output, and checkpoints are
  intended to exclude secret seeds, `S...` keys, Bearer tokens, URL userinfo,
  and URL query/fragment credentials. RPC URL query credentials are allowed
  for compatibility but are redacted from output.
- **Known limits:** See [docs/security-model.md](docs/security-model.md),
  [ADR-0006](docs/adr/0006-deterministic-identity.md), and
  [ADR-0007](docs/adr/0007-ledger-as-source-of-truth.md).

## Out of scope

- Requests to add mainnet support.
- Custom `.wasm` smart-contract deployment or invocation.
- Vulnerabilities in third-party RPC providers, Friendbot services, Docker, or
  the Stellar SDK itself. Please report those to the relevant upstream project.
- Issues that require real funded keys or production credentials to reproduce.

## Recognition

We are happy to credit reporters in a fix or advisory when they request it and
when disclosure is appropriate. We do not guarantee a reward or bounty.
