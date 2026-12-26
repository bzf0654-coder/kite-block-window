import test from "node:test";
import assert from "node:assert/strict";
import { parseTime } from "../dist/kite.js";
import {
  plan,
  verify,
  parsePlan,
  rechunk,
  remainingRanges,
} from "../dist/window.js";

function chain(times, pruned = 0) {
  const blocks = times.map((time, height) => ({
    height,
    time,
    hash: "0x" + (height + 11).toString(16).padStart(64, "0"),
  }));
  const batches = [];
  return {
    network: "testnet",
    batches,
    blocks,
    async read(heights) {
      batches.push(heights);
      return heights.map((h) =>
        h === "latest"
          ? blocks.at(-1)
          : h < pruned
            ? null
            : (blocks[h] ?? null),
      );
    },
  };
}
function interval(from, until, span = 2) {
  return { interval: { from, until }, span, depth: 0 };
}

test("ISO timestamps accept explicit east and west offsets", () => {
  const utc = parseTime("2024-02-29T15:30:00Z");
  assert.equal(utc, parseTime("2024-02-29T23:30:00+08:00"));
  assert.equal(utc, parseTime("2024-02-29T10:00:00-05:30"));
});
test("rejects impossible dates, implicit timezone, fractional seconds and offset overflow", () => {
  for (const input of [
    "2023-02-29T00:00:00Z",
    "2026-12-01T00:00:00",
    "2026-12-01T00:00:00.050Z",
    "2026-12-01T00:00:00+15:00",
    "2026-11-31T23:59:59+08:00",
    "2026-01-01T24:00:00Z",
  ])
    assert.throws(() => parseTime(input));
});
test("lower bounds include all equal starts and exclude all equal ends", async () => {
  const r = chain([1, 3, 3, 4, 6, 6, 9]);
  const p = await plan(r, interval(3, 6));
  assert.deepEqual(p.ranges, [
    { fromBlock: "0x1", toBlock: "0x2" },
    { fromBlock: "0x3", toBlock: "0x3" },
  ]);
  assert.equal(p.start.previous.height, 0);
  assert.equal(p.end.at.height, 4);
  assert.equal(p.blockCount, 3);
  assert.ok((await verify(r, JSON.parse(JSON.stringify(p)))).verified);
});
test("gaps, pre-genesis windows and a genesis-only chain yield no invented blocks", async () => {
  for (const [times, a, b] of [
    [[10, 30], 11, 29],
    [[10], 1, 10],
    [[10, 11, 13], 1, 8],
  ]) {
    const p = await plan(chain(times), interval(a, b));
    assert.deepEqual(p.ranges, []);
    assert.equal(p.start.at.height, p.end.at.height);
  }
});
test("inclusive genesis and adjacent windows form a disjoint partition", async () => {
  const reader = chain([2, 2, 3, 5, 5, 8, 11]);
  const a = await plan(reader, interval(1, 5, 10)),
    b = await plan(reader, interval(5, 11, 10));
  assert.equal(a.start.previous, null);
  assert.deepEqual(a.ranges, [{ fromBlock: "0x0", toBlock: "0x2" }]);
  assert.deepEqual(b.ranges, [{ fromBlock: "0x3", toBlock: "0x5" }]);
});
test("relative duration ends at the anchored timestamp even when the tip is newer", async () => {
  const r = chain([1, 2, 3, 8, 9, 10]);
  const p = await plan(r, { depth: 2, span: 10, interval: { last: 6 } });
  assert.equal(p.anchor.height, 3);
  assert.equal(p.blockCount, 2);
  await assert.rejects(
    plan(r, { ...interval(2, 9), depth: 2 }),
    /not yet covered/,
  );
});
test("a depth anchor later than the tip stops both window modes before search", async () => {
  for (const interval of [{ from: 2, until: 7 }, { last: 6 }]) {
    const r = chain([1, 2, 4, 8, 7]);
    await assert.rejects(
      plan(r, { interval, depth: 1, span: 10 }),
      /Conflicting block history/,
    );
    assert.deepEqual(r.batches, [["latest"], [3]]);
  }
});
test("a depth anchor in the same second as the tip is valid", async () => {
  const r = chain([1, 2, 4, 8, 8, 8]);
  const p = await plan(r, { interval: { last: 6 }, depth: 2, span: 10 });
  assert.equal(p.anchor.height, 3);
  assert.deepEqual(p.ranges, [{ fromBlock: "0x1", toBlock: "0x2" }]);
  assert.equal((await verify(r, p)).verified, true);
});
test("max lag checks the selected cutoff before looking up history", async (t) => {
  t.mock.method(Date, "now", () => 100000);
  const r = chain([1, 20, 39, 90, 100]);
  await assert.rejects(
    plan(r, { depth: 2, span: 10, interval: { last: 20, maxLag: 60 } }),
    /1970-01-01T00:00:39Z.*61s.*60s/,
  );
  assert.deepEqual(r.batches, [["latest"], [2]]);
});
test("lag equality is allowed and the limit does not expire saved plans", async (t) => {
  let now = 100999;
  t.mock.method(Date, "now", () => now);
  const r = chain([1, 20, 40, 100, 101]);
  const settings = { depth: 2, span: 10, interval: { last: 20 } };
  const original = await plan(r, settings);
  const limited = await plan(r, {
    ...settings,
    interval: { last: 20, maxLag: 60 },
  });
  assert.deepEqual(limited, original);
  for (const depth of [0, 1]) {
    await plan(r, { depth, span: 10, interval: { last: 20, maxLag: 0 } });
  }
  now += 60000;
  assert.ok((await verify(r, limited)).verified);
  assert.deepEqual(await plan(r, settings), original);
});
test("a slow lookup can exceed the lag limit before returning a plan", async (t) => {
  const r = chain([1, 20, 40, 100]);
  t.mock.method(Date, "now", () => (r.batches.length > 1 ? 101000 : 100000));
  await assert.rejects(
    plan(r, { depth: 0, span: 10, interval: { last: 20, maxLag: 0 } }),
    /1s.*0s/,
  );
  assert.ok(r.batches.length > 1);
});
test("invalid lag limits fail without a read", async () => {
  const r = chain([10, 20]);
  for (const maxLag of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, null]) {
    await assert.rejects(
      plan(r, { depth: 0, span: 10, interval: { last: 5, maxLag } }),
      /Invalid max lag/,
    );
  }
  assert.deepEqual(r.batches, []);
});
test("only a fully witnessed suffix is usable with a pruned provider", async () => {
  const r = chain([1, 3, 4, 6, 7, 8, 9, 10], 3);
  assert.equal((await plan(r, interval(7, 10))).blockCount, 3);
  await assert.rejects(plan(r, interval(6, 9)), /Missing boundary/);
  await assert.rejects(plan(r, interval(1, 8)), /Missing boundary/);
});
test("bad settings and too many chunks fail explicitly", async () => {
  const r = chain([1, 2, 3]);
  for (const settings of [
    interval(2, 2),
    interval(3, 2),
    interval(1, 2, 0),
    interval(1, 2, 1.1),
    { ...interval(1, 2), depth: 10 },
  ])
    await assert.rejects(plan(r, settings));
  await assert.rejects(
    plan(
      chain(Array.from({ length: 10002 }, (_, i) => i)),
      interval(0, 10001, 1),
    ),
    /Too many/,
  );
});
test("saved plans cannot skip ranges, inject an endpoint or move a boundary", async () => {
  const r = chain([0, 3, 4, 5, 6, 7, 9]);
  const p = await plan(r, interval(3, 7));
  const count = r.batches.length;
  for (const change of [
    (q) => q.ranges.pop(),
    (q) => (q.ranges[0].fromBlock = "0x2"),
    (q) => (q.network = "mainnet"),
    (q) => (q.rpc = "http://example.invalid"),
    (q) => (q.start.previous = null),
    (q) => (q.end.at.time = 6),
    (q) => q.blockCount++,
    (q) => q.start.at.height++,
  ]) {
    const q = structuredClone(p);
    change(q);
    await assert.rejects(verify(r, q));
  }
  assert.equal(r.batches.length, count);
  assert.deepEqual(parsePlan(p), p);
});
test("rechunk can split and merge without moving repeated boundary seconds", async () => {
  const r = chain([1, 3, 3, 4, 6, 6, 9]);
  const original = await plan(r, interval(3, 6));
  const before = structuredClone(original);
  const split = rechunk(original, 1);
  assert.deepEqual(split.ranges, [
    { fromBlock: "0x1", toBlock: "0x1" },
    { fromBlock: "0x2", toBlock: "0x2" },
    { fromBlock: "0x3", toBlock: "0x3" },
  ]);
  const merged = rechunk(split, 1000000);
  assert.deepEqual(merged.ranges, [{ fromBlock: "0x1", toBlock: "0x3" }]);
  assert.deepEqual(rechunk(merged, original.span), before);
  split.anchor.time++;
  assert.deepEqual(original, before);
});
test("rechunk preserves an empty interval and enforces the range limit", async () => {
  const empty = await plan(chain([1, 9]), interval(3, 6));
  assert.deepEqual(rechunk(empty, 1), { ...empty, span: 1 });
  const large = await plan(
    chain(Array.from({ length: 10002 }, (_, i) => i)),
    interval(0, 10001, 1000),
  );
  assert.throws(() => rechunk(large, 1), /Too many ranges/);
  for (const span of [0, 1.5, 1000001, "3"]) {
    assert.throws(() => rechunk(large, span), /Invalid span/);
  }
});
test("ranges covers exactly the unprocessed heights after rechunking", async () => {
  const reader = chain([0, 1, 3, 3, 4, 5, 6, 8, 8, 9]);
  const original = await plan(reader, interval(3, 9));
  const calls = reader.batches.length;
  for (const span of [1, 2, 3, 10]) {
    const saved = rechunk(original, span);
    const before = structuredClone(saved);
    for (let after = 1; after <= 8; after++) {
      const pending = remainingRanges(saved, after);
      const heights = pending.flatMap(({ fromBlock, toBlock }) =>
        Array.from(
          { length: Number(toBlock) - Number(fromBlock) + 1 },
          (_, i) => Number(fromBlock) + i,
        ),
      );
      assert.deepEqual(
        heights,
        [2, 3, 4, 5, 6, 7, 8].filter((h) => h > after),
      );
    }
    assert.deepEqual(saved, before);
  }
  for (const after of [0, 9, 1.5, -1, Number.NaN])
    assert.throws(() => remainingRanges(original, after), /checkpoint/i);
  assert.equal(reader.batches.length, calls);
});
test("ranges handles genesis and empty windows without inventing a height", async () => {
  const reader = chain([1, 3, 8]);
  const first = await plan(reader, interval(0, 3));
  assert.deepEqual(remainingRanges(first), [
    { fromBlock: "0x0", toBlock: "0x0" },
  ]);
  assert.deepEqual(remainingRanges(first, 0), []);
  const empty = await plan(reader, interval(4, 6));
  assert.deepEqual(remainingRanges(empty), []);
  assert.deepEqual(remainingRanges(empty, 1), []);
  assert.throws(() => remainingRanges(empty, 2), /checkpoint/i);
});
test("verify still detects a changed header after offline rechunking", async () => {
  const r = chain([1, 3, 4, 6]);
  const saved = await plan(r, interval(1, 6));
  r.blocks[0].hash = "0x" + "f".repeat(64);
  await assert.rejects(verify(r, rechunk(saved, 1)), /Block 0 changed/);
});
test("verify detects changed hashes even when heights and times agree", async () => {
  const r = chain([1, 2, 3, 4, 5, 6, 7, 8]);
  const p = await plan(r, interval(2, 5));
  for (const i of [0, 1, 3, 4, 7]) {
    const fork = chain([1, 2, 3, 4, 5, 6, 7, 8]);
    fork.blocks[i].hash = "0x" + "f".repeat(64);
    await assert.rejects(verify(fork, p), /changed/);
  }
  await assert.rejects(verify({ ...r, network: "mainnet" }, p), /network/);
});
test("a moving anchor fails the final re-read before publishing", async () => {
  const r = chain([1, 2, 3, 4, 5, 6, 7, 8]);
  const read = r.read;
  r.read = async (heights) => {
    const replies = await read(heights);
    return replies.map((b, i) =>
      heights[i] === 7 ? { ...b, hash: "0x" + "f".repeat(64) } : b,
    );
  };
  await assert.rejects(plan(r, interval(3, 6)), /changed/);
});
test("observed decreasing timestamps are rejected", async () => {
  await assert.rejects(
    plan(chain([0, 1, 8, 3, 4]), interval(1, 4)),
    /Conflicting/,
  );
});
test("seeded irregular histories agree with a linear scan", async () => {
  let seed = 17;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 300; i++) {
    let t = 10;
    const times = Array.from(
      { length: 2 + (next() % 215) },
      () => (t += next() % 6),
    );
    const from = next() % t,
      until = from + 1 + (next() % (t - from));
    const span = 1 + (next() % 19);
    const p = await plan(chain(times), interval(from, until, span));
    const got = [];
    for (const { fromBlock, toBlock } of p.ranges) {
      assert.ok(Number(toBlock) - Number(fromBlock) < span);
      for (let h = Number(fromBlock); h <= Number(toBlock); h++) got.push(h);
    }
    const want = times.flatMap((time, h) =>
      time >= from && time < until ? [h] : [],
    );
    assert.deepEqual(got, want);
    assert.equal(p.blockCount, want.length);
  }
});
test("a large virtual chain needs only a bounded number of batched reads", async () => {
  let batches = 0,
    reads = 0;
  const r = {
    network: "mainnet",
    async read(heights) {
      batches++;
      reads += heights.length;
      return heights.map((h) => {
        const height = h === "latest" ? 50000000 : h;
        return {
          height,
          time: height * 2,
          hash: "0x" + height.toString(16).padStart(64, "0"),
        };
      });
    },
  };
  const p = await plan(r, interval(1000001, 3000001, 1000));
  assert.equal(p.blockCount, 1000000);
  assert.ok(batches < 20 && reads < 110);
});
