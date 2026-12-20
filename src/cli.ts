#!/usr/bin/env node
import { open, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { network, parseTime } from "./kite.js";
import { rpc } from "./rpc.js";
import { parsePlan, plan, verify } from "./window.js";

const help = `Kite Block Window
  kite-window plan --network mainnet|testnet --from ISO --until ISO [options]
  kite-window plan --network mainnet|testnet --last SECONDS [options]
  kite-window verify FILE

Use whole seconds, e.g. 2026-12-01T10:00:00+08:00. Start included, end excluded.
  --depth BLOCKS   Anchor this many blocks behind the tip (default 3)
  --max-lag SEC    With --last, reject a cutoff older than SEC (default off)
  --span BLOCKS    Maximum blocks per log filter (default 1000)
  --out FILE       Save a new plan file instead of printing the full JSON
KITE_RPC_URL overrides the selected network's RPC. No signing or transactions.`;

function flags(args: string[]) {
  const allowed = new Set([
    "--network",
    "--from",
    "--until",
    "--last",
    "--max-lag",
    "--span",
    "--depth",
    "--out",
  ]);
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

async function readPlan(path: string) {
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
  return parsePlan(data);
}

async function run([command, ...args]: string[]) {
  if (command === "--help" && !args.length) return console.log(help);
  if (command === "verify" && args.length === 1) {
    const saved = await readPlan(args[0]!);
    const result = await verify(
      rpc(saved.network, process.env.KITE_RPC_URL),
      saved,
    );
    return console.log(JSON.stringify(result, null, 2));
  }
  if (command !== "plan")
    throw new Error("Expected plan or verify. See --help.");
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
  const result = await plan(rpc(net, process.env.KITE_RPC_URL), {
    interval,
    span,
    depth,
  });
  const output = opts.get("--out");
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
      network: net,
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
