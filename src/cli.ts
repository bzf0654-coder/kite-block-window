#!/usr/bin/env node
import { open, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { network, parseTime, type Network } from "./kite.js";
import { quantity, rpc } from "./rpc.js";
import {
  parsePlan,
  plan,
  rechunk,
  remainingRanges,
  verify,
  type Plan,
} from "./window.js";

const help = `Kite Block Window
  kite-window plan --network mainnet|testnet --from ISO --until ISO [options]
  kite-window plan --network mainnet|testnet --last SECONDS [options]
  kite-window rechunk FILE --span BLOCKS [--out FILE]
  kite-window ranges FILE [--after-block HEIGHT]
  kite-window verify FILE [--network mainnet|testnet] [--batch-size N]

Use whole seconds, e.g. 2026-12-01T10:00:00+08:00. Start included, end excluded.
  --depth BLOCKS   Anchor this many blocks behind the tip (default 3)
  --max-lag SEC    With --last, reject a cutoff older than SEC (default off)
  --span BLOCKS    Maximum blocks per log filter (plan default 1000)
  --batch-size N   Limit RPC requests per batch, including chain ID (plan/verify, min 2)
  --out FILE       Save a new plan file instead of printing the full JSON
  --after-block N  Last completed height in decimal or 0x hex (ranges only)
Use ranges to list the remaining filters offline.
Rechunk changes ranges offline. Use verify to recheck saved headers on chain.
With verify, --network rejects a plan for a different network before any RPC.
KITE_RPC_URL overrides the selected network's RPC. No signing or transactions.`;

const planFlags = new Set([
  "--network",
  "--from",
  "--until",
  "--last",
  "--max-lag",
  "--span",
  "--batch-size",
  "--depth",
  "--out",
]);

function flags(args: string[], allowed = planFlags) {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!,
      value = args[i + 1];
    if (
      !allowed.has(key) ||
      values.has(key) ||
      !value ||
      value.startsWith("--")
    )
      throw new Error("Unknown, repeated or incomplete option. See --help.");
    values.set(key, value);
  }
  return values;
}

function decimal(value: string) {
  if (
    !/^(0|[1-9]\d{0,15})$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw new Error("Use a plain unsigned integer.");
  return Number(value);
}

function connect(net: Network, opts: Map<string, string>) {
  const size = opts.get("--batch-size");
  return rpc(
    net,
    process.env.KITE_RPC_URL,
    undefined,
    size === undefined ? undefined : decimal(size),
  );
}

async function readPlanFile(path: string): Promise<unknown> {
  let data: unknown;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error();
      const bytes = Buffer.alloc(stat.size + 1);
      let used = 0;
      while (used < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          used,
          bytes.length - used,
          null,
        );
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== stat.size) throw new Error();
      data = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, used),
        ),
      );
    } finally {
      await file.close();
    }
  } catch {
    throw new Error("Expected a readable UTF-8 JSON plan file up to 2 MiB.");
  }
  return data;
}

async function run([command, ...args]: string[]) {
  if (command === "--help" && !args.length) return console.log(help);
  if (command === "ranges") {
    const [file, ...options] = args;
    if (!file || file.startsWith("--"))
      throw new Error("Supply a plan file before any ranges options.");
    const after = flags(options, new Set(["--after-block"])).get(
      "--after-block",
    );
    const height =
      after === undefined
        ? undefined
        : after.startsWith("0x")
          ? quantity(after)
          : decimal(after);
    const ranges = remainingRanges(await readPlanFile(file), height);
    return console.log(JSON.stringify(ranges, null, 2));
  }
  if (command === "verify") {
    const [file, ...options] = args;
    if (!file || file.startsWith("--"))
      throw new Error("Supply a plan file before any verify options.");
    const opts = flags(options, new Set(["--network", "--batch-size"]));
    const expected = opts.has("--network")
      ? network(opts.get("--network"))
      : undefined;
    const saved = parsePlan(await readPlanFile(file));
    if (expected !== undefined && saved.network !== expected)
      throw new Error(
        `Expected ${expected}, but the plan is for ${saved.network}.`,
      );
    const result = await verify(connect(saved.network, opts), saved);
    return console.log(JSON.stringify(result, null, 2));
  }
  if (command === "rechunk") {
    const [file, ...options] = args;
    if (!file || file.startsWith("--"))
      throw new Error("Supply a plan file and --span BLOCKS.");
    const opts = flags(options, new Set(["--span", "--out"]));
    const span = opts.get("--span");
    if (span === undefined) throw new Error("Rechunk requires --span BLOCKS.");
    const width = decimal(span);
    const result = rechunk(await readPlanFile(file), width);
    return writePlan(result, opts.get("--out"));
  }
  if (command !== "plan")
    throw new Error("Expected plan, rechunk, ranges or verify. See --help.");
  const opts = flags(args);
  const net = network(opts.get("--network"));
  if (opts.has("--last") && (opts.has("--from") || opts.has("--until")))
    throw new Error("Use --last or an absolute interval.");
  const maxLag = opts.get("--max-lag");
  if (maxLag !== undefined && !opts.has("--last"))
    throw new Error("--max-lag requires --last.");
  const interval = opts.has("--last")
    ? {
        last: decimal(opts.get("--last")!),
        ...(maxLag === undefined ? {} : { maxLag: decimal(maxLag) }),
      }
    : {
        from: parseTime(opts.get("--from")),
        until: parseTime(opts.get("--until")),
      };
  const depth = decimal(opts.get("--depth") ?? "3"),
    span = decimal(opts.get("--span") ?? "1000");
  const result = await plan(connect(net, opts), {
    interval,
    span,
    depth,
  });
  return writePlan(result, opts.get("--out"));
}

async function writePlan(result: Plan, output: string | undefined) {
  const text = JSON.stringify(result, null, 2) + "\n";
  if (!output) return process.stdout.write(text);
  try {
    await writeFile(output, text, { flag: "wx" });
  } catch {
    throw new Error(
      "Cannot create output. Choose a new path in a writable directory.",
    );
  }
  console.log(
    JSON.stringify({
      network: result.network,
      from: result.from,
      until: result.until,
      blockCount: result.blockCount,
      rangeCount: result.ranges.length,
    }),
  );
}

run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Command failed.");
  process.exitCode = 1;
});
