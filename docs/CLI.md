# CLI reference

Run `node dist/cli.js --help` after building. Exit code 0 means success. On failure the process writes a diagnostic to stderr and exits 1. Redirect only stdout into data files.

## Plan

```sh
node dist/cli.js plan --network testnet --last 7200 --depth 1 --span 100 --out sample.plan.json
node dist/cli.js plan --network mainnet --from 2026-12-19T08:00:00Z --until 2026-12-19T09:00:00Z
```

| Option                 | Meaning                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--network`            | Required. Use `mainnet` or `testnet`.                                                                                     |
| `--from` and `--until` | ISO timestamps in the range 1970 to 9999 UTC. Both are required together. Use seconds and `Z` or `±HH:MM` up to 14 hours. |
| `--last`               | Positive integer seconds ending at the anchor. Mutually exclusive with absolute times.                                    |
| `--max-lag`            | Optional maximum age of the cutoff in whole seconds, including zero. Requires `--last`. Off by default.                   |
| `--depth`              | Number of newer heights to leave above the anchor, from 0 to 1,000,000. Default 3.                                        |
| `--span`               | Blocks per filter, from 1 to 1,000,000. Default 1,000. A plan supports up to 10,000 filters.                              |
| `--batch-size`         | Optional cap on requests in each RPC batch, including the chain ID. Minimum 2. Also accepted by `verify`.                 |
| `--out`                | Create a new file, printing a compact summary. Without it stdout contains the full plan.                                  |

`schema` identifies the file format. `network` and `chainId` identify the selected Kite chain. `from` and `until` are normalized UTC times. Each of `start` and `end` contains `at`, the first block at or after the cutoff, and `previous`, its immediate predecessor or null at genesis. Each block records decimal height, Unix time in seconds and block hash. The `anchor` limits the observed history. `blockCount` counts covered heights, while `ranges` contains inclusive filter pairs. A quiet interval can yield identical start and end edges.

### Limiting cutoff lag

```sh
node dist/cli.js plan --network mainnet --last 3600 --max-lag 120 --depth 3
```

This asks for an hour ending at the block three heights below the tip. Even when the tip is recent, that block may be older than your job allows. The planner checks the cutoff before searching for boundaries and again after rereading the headers. It subtracts the cutoff timestamp from the local Unix time rounded down to whole seconds. A lag of 120 seconds passes this example. At 121 seconds the command exits 1 with the cutoff and lag on stderr, empty stdout and no new `--out` file.

Sync the machine clock first. The limit only checks for old cutoffs, so timestamps ahead of the clock pass even with `--max-lag 0`. The limit is not saved in the plan. Later `verify` runs can still check historical plans.

## Rechunk

```sh
node dist/cli.js rechunk examples/observations/mainnet.json --span 200 --out resized.plan.json
```

Use this offline command to split or merge the filters in a saved plan. It validates the complete original file, including all existing ranges, before rebuilding them. It only changes `span` and `ranges`. A relative window keeps its original cutoff even if the chain has advanced.

Supply a span from 1 to 1,000,000 blocks. The result must fit in 10,000 filters. An empty window keeps zero filters. Only `--span` and the optional `--out` are accepted. Without `--out`, stdout contains the full plan. With it, the CLI creates a new file and prints the same summary as `plan`. Choose a different filename to keep the input intact.

This checks the saved data for internal consistency without contacting an RPC. Run `verify` before using the ranges if you need to check the current chain. If you have already processed part of a plan, track completed block heights because filter positions can change.

## Ranges

```sh
node dist/cli.js ranges examples/observations/testnet.json
node dist/cli.js ranges examples/observations/testnet.json --after-block 0x1507aa0
```

Use `ranges FILE` to print just the inclusive log filters as a JSON array. The second command assumes you have processed through height `0x1507aa0` (22051488) and prints the remainder of the four-block testnet example.

```json
[{ "fromBlock": "0x1507aa1", "toBlock": "0x1507aa2" }]
```

Pass the last fully processed block as an unsigned decimal integer or a `0x` quantity without leading zeros. The height must be in the plan or exactly one below its starting height. Other heights fail with exit code 1 and empty stdout. Omit the option if nothing has been processed. Empty windows and fully processed plans yield `[]`.

The command checks the entire plan, including completed filters, before skipping any blocks. It trims the first pending filter if necessary and leaves later filters intact. The output contains no boundary evidence. Keep the original plan for `verify` and store the checkpoint with its network and time window. After `rechunk`, the same checkpoint still identifies the next block. This command runs offline and cannot detect chain reorganizations.

## Verify

```sh
node dist/cli.js verify examples/observations/mainnet.json
node dist/cli.js verify examples/observations/mainnet.json --network mainnet
```

By default, `verify` uses the network in the file. To require a particular network, pass `--network mainnet` or `--network testnet` after the file path. A mismatch exits with code 1 and empty stdout before any RPC request. The option never changes the plan or overrides the chain ID check on the RPC response.

The input must be a UTF-8 JSON file no larger than 2 MiB. Verification reconstructs the expected plan and rejects extra fields or mismatched filters before making any request. It then checks the network and rereads each distinct boundary and anchor by height. A successful result includes `verified`, `network`, `checkedHeights`, `blockCount` and `rangeCount`.

A valid file may still describe a different interval than the one you intended. Check the network, times and span before using it. This format does not authenticate the creator of the file.

## RPC batch size

```sh
node dist/cli.js plan --network mainnet --last 3600 --batch-size 3 --out hour.plan.json
node dist/cli.js verify hour.plan.json --batch-size 3
```

Use `--batch-size N` if your provider limits the number of requests per JSON-RPC batch. Each batch includes one `eth_chainId` request and up to `N - 1` block reads. For example, verifying five distinct heights with a limit of three takes three HTTP requests. The provider must support at least two requests per batch.

The CLI sends the batches in order and stops on the first failed batch. Each has its own timeout and chain ID check. The default keeps the original grouping. This setting applies only to the current command and leaves the saved file format and `--span` unchanged.

## Using a filter

After verifying a plan, combine each range with the address and topics of interest. A JSON-RPC request for the first recorded mainnet chunk and the [Kite USDC.e contract](https://docs.gokite.ai/kite-chain/3-developing/smart-contracts-list) looks like this.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "eth_getLogs",
  "params": [
    {
      "address": "0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e",
      "fromBlock": "0x3839e7",
      "toBlock": "0x383a0e"
    }
  ]
}
```

Send queries using your existing RPC client. Preserve the inclusive upper bound, check each response for errors, and mark a range complete only after storing its result. A successful response may contain zero events. The planner does not download logs.
