# Architecture

The program has no persistent service or database. An operator supplies a time window. The planner returns JSON suitable for a downstream log job.

| Module                                         | Responsibility                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| [kite.ts](../src/kite.ts)                      | Kite network settings, exact whole-second parsing, block and quantity constraints |
| [rpc.ts](../src/rpc.ts)                        | HTTPS or loopback HTTP transport, response correlation, chain and block checks    |
| [window.ts](../src/window.ts)                  | Bounded search, range generation, saved-plan reconstruction and rechecks          |
| [cli.ts](../src/cli.ts)                        | Arguments, local files, JSON output and exit status                               |
| [local-chain.mjs](../examples/local-chain.mjs) | Synthetic provider shared by the demo and HTTP tests                              |

## Finding both boundaries

Consider headers ordered by height with nondecreasing timestamps. Define L(t) as the smallest height whose timestamp is at least t. All blocks in a time interval [a, b) have heights from L(a) through L(b) − 1. This rule includes every block at a repeated start second and excludes every block at a repeated end second. If L(a) = L(b), the interval contains no blocks.

1. Read the latest height once. Step back by the selected depth and pin that block. Compare the two observed timestamps before searching. The anchor may share the tip's timestamp but cannot be later. Reject an end time later than the anchor.
2. Probe the preceding heights at geometric distances to narrow recent searches. Share a height cache between both boundaries.
3. For each unresolved boundary, batch the interior quartile points of the remaining height interval. Shrink each bracket until it contains two adjacent heights. Duplicate probes share the same response. The number of RPC rounds grows logarithmically with height.
4. Require an adjacent predecessor before the requested second and a successor at or after it. At genesis only the successor exists. Null historical results may narrow the search past a pruned prefix but cannot serve as a witness. The planner also rejects observed decreases in time.
5. Starting at L(a), emit at most `span` heights and advance to the first unassigned height. Stop at L(b). This yields nonoverlapping inclusive intervals and never emits an empty filter.
6. Rebuild the boundaries and ranges from the file structure and reread the unique witness blocks before returning the plan. The same check is available later with `verify`.

## What verification covers

An RPC batch always requests `eth_chainId`. Reply IDs must be unique, in the matching batch and complete. Block replies must contain the requested height, a valid timestamp and a 32-byte hash. Batch ordering can differ from request ordering.

A node that changes during the job can return inconsistent headers. A final read by height detects a changed anchor or boundary. Verification does not read every interior header, prove a provider's honesty or guarantee future canonicality. Use a second trusted provider when coverage matters. The CLI accepts no provider URL from a saved file.
