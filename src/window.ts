import { isDeepStrictEqual } from "node:util";
import {
  block,
  chains,
  hex,
  integer,
  iso,
  network,
  object,
  parseTime,
  type Block,
  type Network,
} from "./kite.js";
import type { Reader } from "./rpc.js";

type Interval =
  | { from: number; until: number }
  | { last: number; maxLag?: number };
type Edge = { previous: Block | null; at: Block };
export type Options = { span: number; depth: number; interval: Interval };
const maxParts = 10000;
const unavailable =
  "Missing boundary history. Try a newer interval or an archival Kite RPC.";

function edge(raw: unknown, target: number): Edge {
  if (!object(raw)) throw new Error("Missing boundary.");
  const at = block(raw.at);
  const previous = raw.previous === null ? null : block(raw.previous);
  if (
    at.time < target ||
    (previous === null
      ? at.height !== 0
      : previous.height !== at.height - 1 || previous.time >= target)
  ) {
    throw new Error("Boundary does not enclose the requested time.");
  }
  return { previous, at };
}

function ordered(values: Block[]) {
  const sorted = values.slice().sort((a, b) => a.height - b.height);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!,
      b = sorted[i]!;
    if (a.time > b.time || (a.height === b.height && !isDeepStrictEqual(a, b)))
      throw new Error(
        "Conflicting block history. Retry with a stable provider.",
      );
  }
}

function evidence(anchor: Block, start: Edge, end: Edge) {
  return [start.previous, start.at, end.previous, end.at, anchor].filter(
    (x): x is Block => x !== null,
  );
}

function validTime(from: number, until: number, anchor: Block) {
  if (from < 0 || until <= from)
    throw new Error("Use an increasing time interval after the Unix epoch.");
  if (until > anchor.time)
    throw new Error(
      `Interval not yet covered. Latest usable cutoff: ${iso(anchor.time)}.`,
    );
}

function assemble(
  net: Network,
  from: number,
  until: number,
  anchor: Block,
  span: number,
  start: Edge,
  end: Edge,
) {
  validTime(from, until, anchor);
  integer(span, "span", 1, 1000000);
  ordered(evidence(anchor, start, end));
  if (start.at.height > end.at.height || end.at.height > anchor.height)
    throw new Error("Boundary height is outside the anchored interval.");
  const blockCount = end.at.height - start.at.height;
  if (Math.ceil(blockCount / span) > maxParts)
    throw new Error(
      "Too many ranges. Increase --span or shorten the time interval.",
    );
  const ranges: { fromBlock: string; toBlock: string }[] = [];
  for (let lo = start.at.height; lo < end.at.height; ) {
    const width = Math.min(span, end.at.height - lo);
    ranges.push({ fromBlock: hex(lo), toBlock: hex(lo + width - 1) });
    lo += width;
  }
  return {
    schema: "kite-window/v1",
    network: net,
    chainId: chains[net].id,
    from: iso(from),
    until: iso(until),
    span,
    anchor,
    start,
    end,
    blockCount,
    ranges,
  };
}
export type Plan = ReturnType<typeof assemble>;

// Locate two lower bounds together. A missing historical prefix is never
// sufficient evidence: both adjacent headers must exist at the final edge.
async function locate(reader: Reader, anchor: Block, times: number[]) {
  const seen = new Map<number, Block | null>([[anchor.height, anchor]]);
  const slots = times.map((target) => ({ target, lo: -1, hi: anchor.height }));
  async function load(numbers: number[]) {
    const pending = [...new Set(numbers)].filter((n) => n >= 0 && !seen.has(n));
    if (!pending.length) return;
    const data = await reader.read(pending);
    pending.forEach((n, i) => seen.set(n, data[i] ?? null));
  }
  // Probe recent history first. Never ask for every block in a window.
  await load(
    [1, 8, 64, 512, 4096, 32768, 262144, 2097152].map((d) => anchor.height - d),
  );
  for (;;) {
    const probe: number[] = [];
    for (const slot of slots) {
      for (const [height, b] of seen) {
        if (height <= slot.lo || height >= slot.hi) continue;
        if (b === null || b.time < slot.target) slot.lo = height;
        else slot.hi = height;
      }
      const gap = slot.hi - slot.lo;
      if (gap <= 1) continue;
      for (let k = 1; k <= 3; k++) {
        const point = slot.lo + Math.floor((gap * k) / 4);
        if (point > slot.lo && point < slot.hi) probe.push(point);
      }
    }
    if (probe.length === 0) break;
    await load(probe);
  }
  ordered([...seen.values()].filter((b): b is Block => b !== null));
  return slots.map(({ lo, hi, target }) => {
    const previous = lo < 0 ? null : seen.get(lo);
    if (lo >= 0 && !previous) throw new Error(unavailable);
    return edge({ previous, at: seen.get(hi) }, target);
  });
}

function checkLag(anchor: Block, maxLag: number | undefined) {
  if (maxLag === undefined) return;
  const lag = Math.floor(Date.now() / 1000) - anchor.time;
  if (lag > maxLag)
    throw new Error(
      `Cutoff ${iso(anchor.time)} is ${lag}s behind the local clock (limit --max-lag ${maxLag}s). Check the clock or retry after new blocks arrive.`,
    );
}

export async function plan(
  reader: Reader,
  { span, depth, interval }: Options,
): Promise<Plan> {
  integer(depth, "depth", 0, 1000000);
  integer(span, "span", 1, 1000000);
  const maxLag = "last" in interval ? interval.maxLag : undefined;
  if (maxLag !== undefined) integer(maxLag, "max lag");
  const [tip] = await reader.read(["latest"]);
  if (!tip || tip.height < depth)
    throw new Error("No tip available at this depth.");
  const anchor =
    depth === 0 ? tip : (await reader.read([tip.height - depth]))[0];
  if (!anchor) throw new Error(unavailable);
  // The boundary search only sees blocks at or below the anchor.
  if (depth > 0) ordered([anchor, tip]);
  const from =
    "last" in interval
      ? anchor.time - integer(interval.last, "duration", 1)
      : integer(interval.from, "from");
  const until =
    "last" in interval ? anchor.time : integer(interval.until, "until");
  validTime(from, until, anchor);
  checkLag(anchor, maxLag);
  const [start, end] = await locate(reader, anchor, [from, until]);
  const result = assemble(
    reader.network,
    from,
    until,
    anchor,
    span,
    start!,
    end!,
  );
  await verify(reader, result);
  checkLag(anchor, maxLag);
  return result;
}

// Derive the complete file again, including all chunks, before any RPC calls.
export function parsePlan(raw: unknown): Plan {
  if (!object(raw)) throw new Error("Expected a Kite plan object.");
  const from = parseTime(raw.from),
    until = parseTime(raw.until);
  const expected = assemble(
    network(raw.network),
    from,
    until,
    block(raw.anchor),
    integer(raw.span, "span", 1, 1000000),
    edge(raw.start, from),
    edge(raw.end, until),
  );
  if (!isDeepStrictEqual(expected, raw))
    throw new Error("Plan contents do not match the boundary evidence.");
  return expected;
}

// Validate the original ranges before replacing them. No RPC or clock is needed.
export function rechunk(raw: unknown, span: number): Plan {
  const saved = parsePlan(raw);
  return assemble(
    saved.network,
    parseTime(saved.from),
    parseTime(saved.until),
    saved.anchor,
    span,
    saved.start,
    saved.end,
  );
}

// A checkpoint is the last fully processed height, independent of chunk size.
export function remainingRanges(
  raw: unknown,
  afterBlock?: number,
): Plan["ranges"] {
  const saved = parsePlan(raw);
  if (afterBlock === undefined) return saved.ranges;
  integer(afterBlock, "checkpoint height");
  if (
    afterBlock < saved.start.at.height - 1 ||
    afterBlock >= saved.end.at.height
  )
    throw new Error(
      "Checkpoint must be in the plan or immediately before its first block.",
    );

  const pending = saved.ranges.filter(
    (range) => Number(range.toBlock) > afterBlock,
  );
  // parsePlan rebuilt these ranges, so trimming cannot change the input file.
  if (pending[0]) pending[0].fromBlock = hex(afterBlock + 1);
  return pending;
}

export async function verify(reader: Reader, raw: unknown) {
  const value = parsePlan(raw);
  if (value.network !== reader.network)
    throw new Error("Plan and RPC network differ.");
  const headers = [
    ...new Map(
      evidence(value.anchor, value.start, value.end).map((b) => [b.height, b]),
    ).values(),
  ];
  const current = await reader.read(headers.map((b) => b.height));
  headers.forEach((b, i) => {
    if (!isDeepStrictEqual(current[i], b))
      throw new Error(
        `Block ${b.height} changed or is unavailable. Recreate the plan.`,
      );
  });
  return {
    verified: true,
    network: value.network,
    checkedHeights: headers.map((b) => b.height),
    blockCount: value.blockCount,
    rangeCount: value.ranges.length,
  };
}
