# @reseed-labs/cli

Reseed provides CLI-first Stellar fixture planning and execution for Quickstart, Testnet and Futurenet.

For prepublication review, [install the three matching archives together](https://github.com/reseed-labs/reseed/blob/main/docs/package-distribution.md#migration). Use the registry command below only after publication.

```bash
npm install -g @reseed-labs/cli
reseed --help
reseed init my-project --network quickstart
reseed validate my-project/reseed.json --profile default
```

Live execution requires an evidence store. See the Reseed repository for setup, seed handling and recovery instructions.
