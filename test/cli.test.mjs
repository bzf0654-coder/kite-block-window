import test from "node:test";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localChain } from "../examples/local-chain.mjs";
import { rpc } from "../dist/rpc.js";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
async function run(url, ...args) {
  const opts = {
    env: { ...process.env, KITE_RPC_URL: url },
    timeout: 15000,
    windowsHide: true,
  };
  try {
    return {
      code: 0,
      ...(await exec(process.execPath, [entry, ...args], opts)),
    };
  } catch (err) {
    if (typeof err.code !== "number") throw err;
    return err;
  }
}
async function withChain(t, handler) {
  const server = await localChain(handler);
  t.after(() => server.close());
  return server.url;
}
async function dir(t) {
  const path = await mkdtemp(join(tmpdir(), "kite window "));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
const request = [
  "plan",
  "--network",
  "testnet",
  "--from",
  "2026-12-01T08:00:01+08:00",
  "--until",
  "2026-12-01T08:00:15+08:00",
  "--span",
  "2",
];
test("CLI creates a new plan, preserves an existing file and rechecks it", async (t) => {
  const url = await withChain(t),
    file = join(await dir(t), "区块 plan.json");
  const result = await run(url, ...request, "--out", file);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).rangeCount, 3);
  const saved = await readFile(file, "utf8");
  assert.equal(saved.includes(url), false);
  assert.deepEqual(JSON.parse(saved).ranges, [
    { fromBlock: "0x1", toBlock: "0x2" },
    { fromBlock: "0x3", toBlock: "0x4" },
    { fromBlock: "0x5", toBlock: "0x5" },
  ]);
  const repeated = await run(url, ...request, "--out", file);
  assert.equal(repeated.code, 1);
  assert.equal(await readFile(file, "utf8"), saved);
  const checked = await run(url, "verify", file);
  assert.equal(checked.code, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).verified, true);
});
test("verify rejects a plan for another network without contacting the RPC", async (t) => {
  let batches = 0;
  const url = await withChain(t, (rows) => {
    batches++;
    return rows;
  });
  const file = fileURLToPath(
    new URL("../examples/observations/mainnet.json", import.meta.url),
  );
  const result = await run(url, "verify", file, "--network", "testnet");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /expected testnet.*mainnet/i);
  assert.equal(batches, 0);
});
test("verify with the expected network still checks the RPC chain ID", async (t) => {
  const file = join(await dir(t), "plan.json");
  const url = await withChain(t);
  const created = await run(url, ...request, "--out", file);
  assert.equal(created.code, 0, created.stderr);
  const args = ["verify", file, "--network", "testnet"];
  const checked = await run(url, ...args);
  assert.equal(checked.code, 0, checked.stderr);
  assert.deepEqual(
    JSON.parse(checked.stdout),
    JSON.parse((await run(url, "verify", file)).stdout),
  );
  const other = await withChain(t, (rows) => {
    rows.at(-1).result = "0x93e";
    return rows;
  });
  const wrong = await run(other, ...args);
  assert.equal(wrong.code, 1);
  assert.equal(wrong.stdout, "");
  assert.match(wrong.stderr, /RPC chain mismatch/);
});
test("verify rejects missing, invalid, repeated and unrelated options", async () => {
  for (const [args, error] of [
    [["--network", "mainnet"], /plan file/],
    [["file", "--network"], /incomplete/],
    [["file", "--network", "other"], /mainnet or testnet/],
    [["file", "--network", "mainnet", "--network", "testnet"], /repeated/],
    [["file", "--span", "1"], /Unknown/],
  ]) {
    const result = await run("bad-URL", "verify", ...args);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
  }
});
test("ranges resumes offline from a decimal or hexadecimal block without editing the file", async (t) => {
  const file = join(await dir(t), "进度.json");
  const created = await run(await withChain(t), ...request, "--out", file);
  assert.equal(created.code, 0, created.stderr);
  const before = await readFile(file, "utf8");
  const all = JSON.parse(before).ranges;
  for (const [options, expected] of [
    [[], all],
    [["--after-block", "0x0"], all],
    [
      ["--after-block", "1"],
      [{ fromBlock: "0x2", toBlock: "0x2" }, ...all.slice(1)],
    ],
    [["--after-block", "0x2"], all.slice(1)],
    [["--after-block", "5"], []],
  ]) {
    const result = await run("bad-URL", "ranges", file, ...options);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  }
  assert.equal(await readFile(file, "utf8"), before);
});
test("ranges rejects invalid checkpoints and validates even completed filters", async (t) => {
  const file = join(await dir(t), "saved.json");
  const created = await run(await withChain(t), ...request, "--out", file);
  assert.equal(created.code, 0, created.stderr);
  for (const options of [
    ["--after-block", "6"],
    ["--after-block", "0x01"],
    ["--after-block", "0x20000000000000"],
    ["--after-block", "-1"],
    ["--after-block", "1.5"],
    ["--after-block", "1", "--after-block", "2"],
    ["--span", "4"],
  ]) {
    const result = await run("bad-URL", "ranges", file, ...options);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
  }
  const saved = JSON.parse(await readFile(file, "utf8"));
  saved.ranges.shift();
  await writeFile(file, JSON.stringify(saved));
  const result = await run("bad-URL", "ranges", file, "--after-block", "2");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /boundary evidence/);
});
test("rechunk works offline and produces a plan that verify can recheck", async (t) => {
  const url = await withChain(t);
  const path = await dir(t);
  const input = join(path, "original.json"),
    output = join(path, "重分片.json");
  const source = await run(url, ...request, "--out", input);
  assert.equal(source.code, 0, source.stderr);
  const before = await readFile(input, "utf8");
  const args = ["rechunk", input, "--span", "3"];
  const result = await run("bad-URL", ...args);
  assert.equal(result.code, 0, result.stderr);
  const expected = {
    ...JSON.parse(before),
    span: 3,
    ranges: [
      { fromBlock: "0x1", toBlock: "0x3" },
      { fromBlock: "0x4", toBlock: "0x5" },
    ],
  };
  assert.deepEqual(JSON.parse(result.stdout), expected);
  const saved = await run("bad-URL", ...args, "--out", output);
  assert.equal(saved.code, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).rangeCount, 2);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), expected);
  const check = await run(url, "verify", output);
  assert.equal(check.code, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).verified, true);
  const overwrite = await run("bad-URL", ...args, "--out", input);
  assert.equal(overwrite.code, 1);
  assert.equal(await readFile(input, "utf8"), before);
});
test("rechunk validates the original ranges before replacing them", async (t) => {
  const path = await dir(t);
  const input = join(path, "edited.json"),
    output = join(path, "output.json");
  const raw = await run(await withChain(t), ...request);
  const edited = JSON.parse(raw.stdout);
  edited.ranges.pop();
  await writeFile(input, JSON.stringify(edited));
  const result = await run(
    "bad-URL",
    "rechunk",
    input,
    "--span",
    "5",
    "--out",
    output,
  );
  assert.equal(result.code, 1);
  assert.match(result.stderr, /boundary evidence/);
  assert.equal(result.stdout, "");
  await assert.rejects(readFile(output), { code: "ENOENT" });
});
test("rechunk requires an explicit span and rejects planning options", async () => {
  const fixture = fileURLToPath(
    new URL("../examples/observations/mainnet.json", import.meta.url),
  );
  for (const flags of [
    [],
    ["--span", "0"],
    ["--span", "2.5"],
    ["--span", "2", "--span", "1"],
    ["--span", "2", "--depth", "1"],
    ["--span", "2", "--network", "testnet"],
  ]) {
    const result = await run("bad-URL", "rechunk", fixture, ...flags);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /span|unsigned integer|option/i);
  }
});
test("relative CLI outputs machine-readable JSON only", async (t) => {
  const url = await withChain(t);
  const result = await run(url, "plan", "--network", "testnet", "--last", "6");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).ranges, [
    { fromBlock: "0x6", toBlock: "0x7" },
  ]);
});
test("CLI refuses a stale cutoff without writing a plan", async (t) => {
  const file = join(await dir(t), "stale.json");
  const url = await withChain(t, (rows) => {
    // Replay the fixture at the Unix epoch, independently of the test date.
    for (const { result } of rows) {
      if (result?.timestamp) {
        const seconds =
          Number(result.timestamp) - Date.parse("2026-12-01T00:00:00Z") / 1000;
        result.timestamp = "0x" + seconds.toString(16);
      }
    }
    return rows;
  });
  const args = ["plan", "--network", "testnet", "--last", "6", "--max-lag"];
  const stale = await run(url, ...args, "0", "--out", file);
  assert.equal(stale.code, 1);
  assert.equal(stale.stdout, "");
  assert.match(stale.stderr, /1970-01-01T00:00:21Z.*--max-lag/);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  const allowed = await run(url, ...args, String(Number.MAX_SAFE_INTEGER));
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.equal(JSON.parse(allowed.stdout).until, "1970-01-01T00:00:21Z");
});
test("CLI rejects misplaced, invalid and repeated lag limits before connecting", async () => {
  const args = ["plan", "--network", "testnet", "--last", "6", "--max-lag"];
  for (const [flags, error] of [
    [[...request, "--max-lag", "2"], /--max-lag requires --last/],
    [[...args, "-1"], /unsigned integer/],
    [[...args, "0.5"], /unsigned integer/],
    [[...args, "2", "--max-lag", "3"], /repeated/],
  ]) {
    const result = await run("bad-URL", ...flags);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
  }
});
test("empty and malformed plan files fail before connecting", async (t) => {
  const path = join(await dir(t), "invalid.json");
  for (const data of ["", "{}", Buffer.from([0xff]), Buffer.alloc(2097153)]) {
    await writeFile(path, data);
    const result = await run("bad-URL", "verify", path);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /trusted HTTPS/);
  }
});
test("help, conflicting options, invalid span and a mismatched network", async (t) => {
  const url = await withChain(t);
  assert.match((await run(url, "--help")).stdout, /Kite Block Window/);
  for (const args of [
    [...request, "--last", "10"],
    [...request, "--network", "testnet"],
    [...request, "--wrong", "1"],
    ["plan", "--network", "mainnet", "--last", "20", "--span", "1e2"],
    ["plan", "--network", "mainnet", "--last", "1"],
  ]) {
    const res = await run(url, ...args);
    assert.equal(res.code, 1);
    assert.equal(res.stdout, "");
  }
});
test("CLI writes no plan when the depth anchor is newer than the tip", async (t) => {
  const output = join(await dir(t), "inconsistent.json");
  let batches = 0;
  const url = await withChain(t, (rows) => {
    batches++;
    // Move the fixture tip from second 37 to 20. Its depth-3 anchor is at 21.
    for (const { result } of rows) {
      if (result?.number === "0xb")
        result.timestamp = "0x" + (Number(result.timestamp) - 17).toString(16);
    }
    return rows;
  });
  const result = await run(url, ...request, "--out", output);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Conflicting block history/);
  assert.equal(result.stdout, "");
  assert.equal(batches, 2);
  await assert.rejects(readFile(output), { code: "ENOENT" });
});
test("batch size caps plan and verify requests without changing the result", async (t) => {
  const file = join(await dir(t), "limited.json");
  const normal = await withChain(t);
  const expected = await run(normal, ...request);
  assert.equal(expected.code, 0, expected.stderr);
  const batches = [];
  const limited = await withChain(t, (rows, res) => {
    batches.push(rows);
    if (rows.length > 3) {
      res.writeHead(413);
      res.end();
    }
    return rows;
  });
  const rejected = await run(limited, ...request);
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /HTTP 413/);
  batches.length = 0;
  const created = await run(
    limited,
    ...request,
    "--batch-size",
    "3",
    "--out",
    file,
  );
  assert.equal(created.code, 0, created.stderr);
  assert.equal(await readFile(file, "utf8"), expected.stdout);
  assert.ok(batches.some((batch) => batch.length === 3));
  for (const batch of batches) {
    assert.ok(batch.length <= 3);
    assert.equal(batch.at(-1).result, "0x940");
  }
  batches.length = 0;
  const checked = await run(
    limited,
    "verify",
    file,
    "--network",
    "testnet",
    "--batch-size",
    "2",
  );
  assert.equal(checked.code, 0, checked.stderr);
  const original = await run(normal, "verify", file);
  assert.equal(original.code, 0, original.stderr);
  assert.equal(checked.stdout, original.stdout);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [2, 2, 2, 2, 2],
  );
});
test("batch size checks the chain in every part and stops at the first mismatch", async (t) => {
  const file = join(await dir(t), "saved.json");
  const created = await run(await withChain(t), ...request, "--out", file);
  assert.equal(created.code, 0, created.stderr);
  let calls = 0;
  const url = await withChain(t, (rows) => {
    if (++calls === 2) rows.at(-1).result = "0x93e";
    return rows;
  });
  const result = await run(url, "verify", file, "--batch-size", "2");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /RPC chain mismatch/);
  assert.equal(calls, 2);
});
test("batch size requires room for the chain ID and a block", async () => {
  for (const [args, error] of [
    [[...request, "--batch-size", "1"], /batch size/i],
    [[...request, "--batch-size", "0"], /batch size/i],
    [[...request, "--batch-size", "2.5"], /integer/],
    [[...request, "--batch-size", "2", "--batch-size", "3"], /repeated/],
    [["rechunk", "file", "--span", "2", "--batch-size", "3"], /Unknown/],
  ]) {
    const result = await run("bad-URL", ...args);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
  }
});
test("wrong RPC network is rejected even on a later batch", async (t) => {
  let n = 0;
  const url = await withChain(t, (rows) => {
    if (++n > 1) rows.at(-1).result = "0x93e";
    return rows;
  });
  const r = rpc("testnet", url);
  await r.read([1]);
  await assert.rejects(r.read([1]), /chain mismatch/);
});
for (const [name, change] of [
  ["duplicate id", (a) => (a[0].id = a[1].id)],
  ["missing reply", (a) => a.pop()],
  ["unknown id", (a) => (a[0].id = 888)],
  ["wrong height", (a) => (a[0].result.number = "0x2")],
  ["invalid block hash", (a) => (a[0].result.hash = "bad")],
  ["noncanonical time", (a) => (a[0].result.timestamp = "0x01")],
  ["RPC error", (a) => (a[0].error = { message: "sensitive" })],
  ["wrong version", (a) => (a[0].jsonrpc = "1.0")],
]) {
  test("RPC rejects " + name, async (t) => {
    const url = await withChain(t, (rows) => {
      change(rows);
      return rows;
    });
    await assert.rejects(
      rpc("testnet", url).read([1]),
      (e) => !String(e).includes("sensitive"),
    );
  });
}
test("errors do not echo endpoint or response content", async (t) => {
  assert.throws(
    () => rpc("mainnet", "http://example.org/private-secret"),
    /trusted HTTPS/,
  );
  const url = await withChain(t, (_, res) => {
    res.writeHead(429);
    res.end("provider-private");
  });
  await assert.rejects(rpc("testnet", url + "my-secret").read(["latest"]), {
    message: "RPC HTTP 429.",
  });
});
test("CLI reports a numeric Retry-After without retrying or writing a plan", async (t) => {
  let requests = 0;
  const output = join(await dir(t), "limited.json");
  const url = await withChain(t, (_, res) => {
    requests++;
    res.writeHead(429, { "Retry-After": "0030" });
    res.end("private response");
  });
  const result = await run(
    url + "private-endpoint",
    ...request,
    "--out",
    output,
  );
  assert.equal(requests, 1);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "RPC HTTP 429. Retry after 30s.");
  await assert.rejects(readFile(output), { code: "ENOENT" });
});
test("Retry-After accepts zero and applies to temporarily unavailable RPCs", async (t) => {
  const url = await withChain(t, (_, res) => {
    res.writeHead(503, { "Retry-After": "0" });
    res.end();
  });
  await assert.rejects(rpc("testnet", url).read(["latest"]), {
    message: "RPC HTTP 503. Retry after 0s.",
  });
});
test("Retry-After never echoes malformed headers or hints on other statuses", async (t) => {
  for (const [status, value] of [
    [429, "1.5"],
    [429, "-2"],
    [429, "1e3"],
    [429, "9007199254740993"],
    [429, "60 private-token"],
    [503, "Wed, 21 Oct 2015 07:28:00 GMT"],
    [503, ["10", "20"]],
    [500, "30"],
  ]) {
    const url = await withChain(t, (_, res) => {
      res.writeHead(status, { "Retry-After": value });
      res.end("private response");
    });
    await assert.rejects(rpc("testnet", url).read(["latest"]), {
      message: `RPC HTTP ${status}.`,
    });
  }
});
test("concurrent reads cannot accept an id from the other batch", async (t) => {
  const url = await withChain(t, (rows) => {
    if (rows[0].id === 2) rows[0].id = 4;
    return rows;
  });
  const reader = rpc("testnet", url);
  const [first, second] = await Promise.allSettled([
    reader.read([1]),
    reader.read([2]),
  ]);
  assert.equal(first.status, "rejected");
  assert.match(first.reason.message, /response id/);
  assert.equal(second.status, "fulfilled");
});

test("redirects are never followed", async (t) => {
  let requests = 0;
  const url = await withChain(t, (_, res) => {
    requests++;
    res.writeHead(302, { location: "/redirect" });
    res.end();
  });
  await assert.rejects(rpc("testnet", url).read(["latest"]), /connection/);
  assert.equal(requests, 1);
});
test("deadline also covers a delayed body", async (t) => {
  const url = await withChain(t, async (rows, res) => {
    res.writeHead(200);
    res.flushHeaders();
    await new Promise((resolve) => setTimeout(resolve, 150));
    res.end(JSON.stringify(rows));
  });
  await assert.rejects(rpc("testnet", url, 45).read(["latest"]), /timeout/);
});
