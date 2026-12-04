import { Long } from "mongodb";

export type Integer = number | Long | bigint;

export function safeInteger(value: Integer): number {
  const exact = Long.isLong(value)
    ? value.toBigInt()
    : typeof value === "bigint"
      ? value
      : BigInt(Number.isSafeInteger(value) ? value : invalidInteger());
  if (
    exact > BigInt(Number.MAX_SAFE_INTEGER) ||
    exact < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    return invalidInteger();
  }
  return Number(exact);
}

function invalidInteger(): never {
  throw new RangeError(
    "Stored integer exceeds the supported safe integer range",
  );
}
