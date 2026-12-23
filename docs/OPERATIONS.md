# Testing and deployment

## Local checks

Use Node.js 22 or later. From the repository root, run the following.

```sh
npm ci
npm run check
npm run demo
```

`check` runs Prettier, strict TypeScript checks, compilation and Node's test runner. All tests use local data or a loopback server. They never require an account or public provider.

- `test/window.test.mjs` compares 300 deterministic irregular histories with linear scans. It covers equal timestamps, genesis, pruned history, future windows, changing headers and malformed ranges. A virtual chain with 50 million as its latest height checks the number of reads.
- `test/cli.test.mjs` runs the compiled program in subprocesses, including Unicode filenames, refusal to overwrite files, response ID checks, delayed bodies, redirects and incorrect networks.
- `examples/demo.mjs` starts a simulated testnet server locally. [Live observations](OBSERVATIONS.md) use separate files and require internet access to verify again.

## Deployment

Build once with `npm ci` followed by `npm run build`. Copy `dist/` and `package.json` together to a machine with Node.js 22+. Run `node dist/cli.js --help` there. No installed dependencies are needed at runtime. The npm package is marked private to prevent accidental registry publication. Source code is MIT licensed.

Use a fresh output filename for each job. Retain both the plan and stderr if verification fails. The service URL is selected from the compiled Kite settings unless the process environment supplies `KITE_RPC_URL`. Use a trusted HTTPS endpoint supporting JSON-RPC batches. HTTP is limited to loopback development. The CLI has no wallet configuration and does not persist the URL in a plan. Do not put credentials in source control.

## Failure handling

On HTTP 429 or 503, a numeric `Retry-After` header adds a wait time to stderr, for example `RPC HTTP 429. Retry after 30s.` The command exits with code 1 after the failed request. It does not sleep or retry. Wait for the indicated interval before running the command again.

The CLI accepts nonnegative whole seconds that fit in a JavaScript safe integer. Missing, repeated, malformed and HTTP-date values leave the original status-only error in place. In those cases, use your provider's backoff guidance.

| Symptom                               | Action                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Wrong chain                           | Check `--network` and remove any stale endpoint override.                                                            |
| Cutoff exceeds `--max-lag`            | Check the local clock, provider sync and block spacing at your chosen depth. Retry after new blocks arrive.          |
| Cutoff newer than the anchor          | Wait until blocks cover the requested end time, or choose an earlier end. A quiet testnet may lag behind your clock. |
| History missing                       | Retry on a provider retaining the adjacent block headers, or shorten the historical lookback.                        |
| Changed header                        | Stop consuming the old plan. Check another provider, then generate a fresh plan and review affected ranges.          |
| HTTP 429, timeout or incomplete batch | Back off before trying again. The RPC deadline is 12 seconds per batch and the decoded body limit is 8 MiB.          |
| Output refused                        | Pick a new path in an existing writable directory.                                                                   |
| Too many ranges                       | Increase `--span` within provider limits or split the time window into adjacent shorter periods.                     |
