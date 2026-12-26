# Changelog

## Unreleased

- Add offline `ranges FILE [--after-block HEIGHT]` to list the filters left after a log client saves its progress.
- Add `--batch-size` to `plan` and `verify` for providers with small JSON-RPC batch limits. Every batch checks the chain ID.
- Allow `verify FILE --network mainnet|testnet` to reject a plan for the wrong network before contacting the RPC.
- Add offline `rechunk FILE --span BLOCKS` to resize log filters in a validated saved plan while keeping the original time window and headers.
- Add an optional `--max-lag` limit to `plan --last` so jobs can reject stale cutoffs. Existing commands and saved plans need no changes.

## 0.1.0 — 2026-12-19

- Locate half-open time intervals on Kite mainnet and testnet using explicit timestamps or a trailing duration.
- Emit non-overlapping inclusive log ranges and verify boundary headers with a second RPC.
- Include an offline demo, deterministic tests and recorded observations for both Kite networks.
