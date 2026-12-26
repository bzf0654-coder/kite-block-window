import {
  block,
  chains,
  hex,
  integer,
  object,
  type Block,
  type Height,
  type Network,
} from "./kite.js";

export interface Reader {
  network: Network;
  read(heights: Height[]): Promise<(Block | null)[]>;
}

export function quantity(input: unknown): number {
  if (
    typeof input !== "string" ||
    !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,13})$/.test(input)
  )
    throw new Error("Malformed JSON-RPC quantity.");
  return integer(Number(input), "RPC quantity");
}

function endpoint(raw: string) {
  try {
    const u = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    if (
      !u.username &&
      !u.password &&
      !u.hash &&
      (u.protocol === "https:" || (loopback && u.protocol === "http:"))
    )
      return u;
  } catch {
    /* The URL may contain a provider token. */
  }
  throw new Error(
    "Use a trusted HTTPS RPC, or HTTP on loopback, without userinfo or fragments.",
  );
}

async function post(url: URL, body: string, timeout: number): Promise<unknown> {
  const signal = AbortSignal.timeout(timeout);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: { "content-type": "application/json" },
      body,
      signal,
    });
  } catch {
    throw new Error(
      signal.aborted
        ? "RPC timeout."
        : "RPC connection failed. Check your provider.",
    );
  }
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429 || response.status === 503) {
      // Only report a normalized delay, never arbitrary provider text.
      const delay = response.headers.get("retry-after");
      if (delay && /^\d+$/.test(delay) && Number.isSafeInteger(Number(delay)))
        throw new Error(
          `RPC HTTP ${response.status}. Retry after ${Number(delay)}s.`,
        );
    }
    throw new Error(`RPC HTTP ${response.status}.`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new Error("response too large");
      chunks.push(chunk);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new Error(
      signal.aborted ? "RPC timeout." : "Invalid or oversized RPC response.",
    );
  }
}

// Every batch checks its own network. Providers can return the replies in any order.
export function rpc(
  network: Network,
  override?: string,
  timeout = 12000,
  batchSize?: number,
): Reader {
  // Reserve one request per batch for eth_chainId.
  const width =
    batchSize === undefined
      ? undefined
      : integer(batchSize, "batch size", 2) - 1;
  const chain = chains[network];
  const url = endpoint(override || chain.rpc);
  integer(timeout, "timeout", 1, 60000);
  let next = 1;
  const reader: Reader = {
    network,
    async read(heights) {
      const first = next;
      next += heights.length + 1;
      const requests = [
        { jsonrpc: "2.0", id: first, method: "eth_chainId", params: [] },
        ...heights.map((h, i) => ({
          jsonrpc: "2.0",
          id: first + i + 1,
          method: "eth_getBlockByNumber",
          params: [h === "latest" ? h : hex(h), false],
        })),
      ];
      const raw = await post(url, JSON.stringify(requests), timeout);
      if (!Array.isArray(raw) || raw.length !== requests.length)
        throw new Error("RPC must return one reply per batch request.");
      const results = new Map<number, unknown>();
      for (const item of raw) {
        if (!object(item) || item.jsonrpc !== "2.0")
          throw new Error("Invalid JSON-RPC envelope.");
        const id = integer(
          item.id,
          "RPC response id",
          first,
          first + heights.length,
        );
        if (results.has(id)) throw new Error("Repeated RPC response id.");
        if ("error" in item || !("result" in item))
          throw new Error(
            "RPC rejected a read. Check provider history and batch support.",
          );
        results.set(id, item.result);
      }
      if (quantity(results.get(first)) !== chain.id)
        throw new Error(
          `RPC chain mismatch. Expected Kite ${network} (${chain.id}).`,
        );
      return heights.map((h, i) => {
        const value = results.get(first + i + 1);
        if (value === null) return null;
        if (!object(value)) throw new Error("Expected a block object.");
        const b = block({
          height: quantity(value.number),
          time: quantity(value.timestamp),
          hash: value.hash,
        });
        if (h !== "latest" && h !== b.height)
          throw new Error("RPC returned the wrong block height.");
        return b;
      });
    },
  };
  if (width === undefined) return reader;
  return {
    network,
    async read(heights) {
      if (heights.length <= width) return reader.read(heights);
      const blocks: (Block | null)[] = [];
      for (let i = 0; i < heights.length; i += width) {
        // Keep the original height order and stop on the first failed batch.
        const part = await reader.read(heights.slice(i, i + width));
        blocks.push(...part);
      }
      return blocks;
    },
  };
}
