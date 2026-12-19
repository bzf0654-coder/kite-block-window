export const chains = {
  mainnet: { id: 2366, rpc: "https://rpc.gokite.ai/" },
  testnet: { id: 2368, rpc: "https://rpc-testnet.gokite.ai/" },
} as const;
export type Network = keyof typeof chains;
export type Block = { height: number; time: number; hash: string };
export type Height = number | "latest";

export function network(value: unknown): Network {
  if (value !== "mainnet" && value !== "testnet")
    throw new Error("Select mainnet or testnet.");
  return value;
}

export function integer(
  value: unknown,
  name: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new Error(`Invalid ${name} (integer ${min}..${max} required).`);
  return value;
}

export function parseTime(value: unknown): number {
  const pattern =
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
  if (typeof value === "string" && pattern.test(value)) {
    const day = value.slice(0, 10);
    const midnight = Date.parse(day + "T00:00:00Z");
    const unix = Date.parse(value) / 1000;
    // Date.parse normalizes February 30 instead of returning NaN.
    if (
      Number.isFinite(midnight) &&
      new Date(midnight).toISOString().startsWith(day + "T") &&
      Number.isSafeInteger(unix) &&
      unix >= 0 &&
      unix <= 253402300799
    )
      return unix;
  }
  throw new Error(
    "Use a real ISO date and whole seconds with Z or an offset, e.g. 2026-12-01T08:00:00+08:00.",
  );
}

export function iso(seconds: number) {
  return new Date(integer(seconds, "time", 0, 253402300799) * 1000)
    .toISOString()
    .replace(".000Z", "Z");
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hex(n: number) {
  return "0x" + integer(n, "height").toString(16);
}
export function block(value: unknown): Block {
  if (
    !object(value) ||
    typeof value.hash !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(value.hash)
  )
    throw new Error("Invalid block hash.");
  return {
    height: integer(value.height, "block height"),
    time: integer(value.time, "block timestamp", 0, 253402300799),
    hash: value.hash.toLowerCase(),
  };
}
