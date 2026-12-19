# Kite network observations

On 19 December 2026 the CLI read both [official public RPCs](https://docs.gokite.ai/kite-chain/1-getting-started/network-information) for 16:00:00 through 17:00:00 Beijing time, with the end excluded. The UTC window is 08:00:00 to 09:00:00. The span was 40 blocks and the depth was 3. These observations are separate from the synthetic demo.

| Network       | Inclusive first and last heights | Blocks | Ranges | Saved file                                            |
| ------------- | -------------------------------- | -----: | -----: | ----------------------------------------------------- |
| Mainnet, 2366 | 3,684,839 through 3,686,369      |  1,531 |     39 | [mainnet.json](../examples/observations/mainnet.json) |
| Testnet, 2368 | 22,051,487 through 22,051,490    |      4 |      1 | [testnet.json](../examples/observations/testnet.json) |

Each plan passed a fresh check against its default provider. For mainnet, the Tokyo and Virginia endpoints independently returned the same four boundary headers and anchor as the default endpoint. The block time differences between the networks explain why the planner looks up timestamps directly.

## Reproduce

Run `npm ci` and `npm run build` at the project root. The following checks make read-only network requests.

```sh
node dist/cli.js verify examples/observations/mainnet.json
node dist/cli.js verify examples/observations/testnet.json
node dist/cli.js plan --network mainnet --from 2026-12-19T16:00:00+08:00 --until 2026-12-19T17:00:00+08:00 --span 40
```

A new plan uses a more recent anchor, so compare the ranges and edges separately from the anchor. For an independent mainnet check in PowerShell:

```powershell
$env:KITE_RPC_URL = 'https://rpc-tokyo.gokite.ai/'
node dist/cli.js verify examples/observations/mainnet.json
Remove-Item Env:KITE_RPC_URL
```

A separate RPC client sent the first and last mainnet ranges with the USDC.e address and the sole testnet range with the pieUSD address to `eth_getLogs`. All three responses were successful and empty. This checks filter compatibility only. No full-hour token activity or payment settlement is inferred. Token addresses came from the [Kite service templates](https://github.com/gokite-ai/kite-x402-services/tree/893a27509648b660bbba626b0da59619a94f04ab).

Historical availability changes as providers prune old data. Failure to retrieve a stored header later requires checking the provider or an archive node.
