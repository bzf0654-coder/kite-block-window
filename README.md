# Kite Block Window

[中文说明](README.zh-CN.md) · [CLI reference](docs/CLI.md) · [Recorded mainnet and testnet run](docs/OBSERVATIONS.md)

Turn an incident or reporting window on **Kite Chain** into consecutive block ranges for `eth_getLogs`. Save the headers around both time boundaries and recheck them against a second RPC before replaying an indexer job.

For example, a developer investigating events between 16:00 and 17:00 Beijing time needs the first block at or after 16:00 and the last block strictly before 17:00. On 19 December 2026 that hour contained **1,531 mainnet blocks and 4 testnet blocks** in the recorded observations. A fixed seconds-per-block estimate would miss that difference.

## Try it offline

Use Node.js 22 or newer and npm. The build uses TypeScript. The compiled program uses only Node built-ins.

```sh
git clone https://github.com/bzf0654-coder/kite-block-window.git
cd kite-block-window
npm ci
npm run demo
```

The demo starts a synthetic HTTP provider on loopback. It produces three filters covering blocks 1–2, 3–4 and 5. Two blocks share the start second. Two more share the end second and both stay outside the result.

## Plan a live query

```sh
npm run build
node dist/cli.js plan --network mainnet --last 3600 --span 200 --out hour.plan.json
node dist/cli.js verify hour.plan.json --network mainnet
```

For a mainnet job, `verify FILE --network mainnet` rejects a testnet plan before contacting the RPC. Omit `--network` to use the network in the file. Both forms check the chain ID returned by the node.

If your provider accepts at most three requests per batch, add `--batch-size 3` to `plan` and `verify`. Each batch checks the chain ID and reads up to two blocks. Smaller batches require more round trips. [RPC batch limits](docs/CLI.md#rpc-batch-size).

`--last 3600` covers the hour ending at the timestamp of a block three heights behind the latest block, by default. This may differ from wall-clock time. Pick an absolute window when calendar boundaries matter.

For a scheduled job that needs recent data, add `--max-lag 120` to the `--last` command. If the cutoff is more than two minutes behind your computer's clock, the command exits with code 1 and creates no plan. [How the cutoff is checked](docs/CLI.md#limiting-cutoff-lag).

```sh
node dist/cli.js plan --network mainnet --from 2026-12-19T16:00:00+08:00 --until 2026-12-19T17:00:00+08:00 --span 40
```

Without `--out`, stdout contains a JSON plan. Each element of `ranges` has inclusive block numbers encoded as JSON-RPC quantities. For example, these are the first two filters of the recorded mainnet plan.

```json
[
  { "fromBlock": "0x3839e7", "toBlock": "0x383a0e" },
  { "fromBlock": "0x383a0f", "toBlock": "0x383a36" }
]
```

Add your contract address and event topics to each filter in your own log client. [See the integration example](docs/CLI.md#using-a-filter). The CLI itself reads only chain identity and block headers. It never takes a wallet key, signs a message or broadcasts a transaction.

## Resize an existing query offline

If a provider caps the number of blocks per request, change the filter size without looking up the time window again. This example turns the recorded 1,531 mainnet blocks into eight ranges of up to 200 blocks each.

```sh
node dist/cli.js rechunk examples/observations/mainnet.json --span 200 --out resized.plan.json
```

The original file, anchor and boundary headers stay unchanged. Run `node dist/cli.js verify resized.plan.json` separately to recheck the headers online. [CLI details](docs/CLI.md#rechunk).

## Resume a log scan offline

Save the last block your log client fully processed. To resume after the first mainnet filter shown above, run the following.

```sh
node dist/cli.js ranges examples/observations/mainnet.json --after-block 0x383a0e
```

This prints the 38 remaining filters as a JSON array starting at `0x383a0f`. A checkpoint inside a filter trims only its processed prefix. Omit `--after-block` for the full list. The command checks the saved plan offline and leaves it unchanged. Use `verify` separately to recheck the chain. [Checkpoint rules](docs/CLI.md#ranges).

## Kite integration

| Network      | Chain ID | Default JSON-RPC endpoint      |
| ------------ | -------: | ------------------------------ |
| Kite mainnet |     2366 | https://rpc.gokite.ai/         |
| Kite testnet |     2368 | https://rpc-testnet.gokite.ai/ |

The [official network settings](https://docs.gokite.ai/kite-chain/1-getting-started/network-information) are mapped in [src/kite.ts](src/kite.ts). Every batch checks `eth_chainId` and reads blocks with `eth_getBlockByNumber` in [src/rpc.ts](src/rpc.ts). The planner refuses a wrong chain, missing boundary headers or a cutoff newer than the selected anchor. [src/window.ts](src/window.ts) implements time lookup, partitioning and revalidation.

Set `KITE_RPC_URL` in your shell to use a trusted alternate provider. The CLI does not load `.env` automatically. See [.env.example](.env.example).

## Limits

- Time is measured in whole seconds with an explicit UTC offset. Adjacent windows use `[from, until)`, so they share no blocks.
- The search assumes nondecreasing block timestamps. Verification rechecks up to five distinct block headers. It relies on your provider and does not establish chain finality, log availability or successful settlement.
- A provider must support JSON-RPC batches and retain the requested boundary headers. Adjust `--span` for the log client's provider limits. An interval with no blocks has zero filters.
- This independent community tool targets Kite Chain only. There is no hosted service or background scheduler.

## Development

```sh
npm run check
```

[Architecture](docs/ARCHITECTURE.md) · [Tests, deployment and troubleshooting](docs/OPERATIONS.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
