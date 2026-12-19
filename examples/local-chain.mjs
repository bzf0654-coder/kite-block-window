import { createServer } from "node:http";
import { once } from "node:events";

// Synthetic chain with a repeated second and a quiet interval.
// It implements exactly the two read methods used by kite-window.
export async function localChain(transform = (replies) => replies) {
  const times = [0, 1, 1, 4, 6, 9, 15, 15, 21, 28, 34, 37];
  const origin = Date.parse("2026-12-01T00:00:00Z") / 1000;
  const hex = (n) => "0x" + n.toString(16);
  function reply({ id, method, params }) {
    const base = { jsonrpc: "2.0", id };
    if (method === "eth_chainId") return { ...base, result: "0x940" };
    if (method !== "eth_getBlockByNumber" || params[1] !== false)
      return { ...base, error: { code: -32601, message: "Unavailable" } };
    const n = params[0] === "latest" ? times.length - 1 : Number(params[0]);
    if (times[n] === undefined) return { ...base, result: null };
    return {
      ...base,
      result: {
        number: hex(n),
        timestamp: hex(origin + times[n]),
        hash: "0x" + (n + 1).toString(16).padStart(64, "0"),
      },
    };
  }
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const replies = JSON.parse(body).map(reply).reverse();
      const output = await transform(replies, res);
      if (!res.writableEnded) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(output));
      }
    } catch {
      res.writeHead(400);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: async () => {
      const done = once(server, "close");
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}
