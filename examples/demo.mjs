import { localChain } from "./local-chain.mjs";
import { plan, verify } from "../dist/window.js";
import { parseTime } from "../dist/kite.js";
import { rpc } from "../dist/rpc.js";
import assert from "node:assert/strict";

const server = await localChain();
try {
  const source = rpc("testnet", server.url);
  const result = await plan(source, {
    interval: {
      from: parseTime("2026-12-01T08:00:01+08:00"),
      until: parseTime("2026-12-01T08:00:15+08:00"),
    },
    depth: 2,
    span: 2,
  });
  assert.equal(result.blockCount, 5);
  assert.equal(result.ranges.length, 3);
  const check = await verify(source, result);
  console.log("Synthetic Kite testnet • local HTTP only");
  console.log(`[${result.from}, ${result.until})`);
  console.log(
    `${result.blockCount} blocks / ${result.ranges.length} log queries`,
  );
  console.table(result.ranges);
  console.log("Rechecked heights:", check.checkedHeights.join(", "));
} finally {
  await server.close();
}
