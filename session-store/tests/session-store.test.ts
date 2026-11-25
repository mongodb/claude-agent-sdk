import { afterEach, describe, expect, it, vi } from "vitest";
import { MongoClient, type Collection } from "mongodb";
import { readFileSync } from "node:fs";
import { MongoDBSessionStore } from "../src/index.js";
import { VERSION } from "../src/version.js";
import type { SessionKey } from "@anthropic-ai/claude-agent-sdk";

const clients: MongoClient[] = [];
function client(): MongoClient {
  const result = new MongoClient("mongodb://127.0.0.1:27017", {
    appName: "caller-application",
  });
  clients.push(result);
  return result;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

/** The driver names a client's handshake sends, on driver 6 or 7. */
async function handshakeNames(c: MongoClient): Promise<string[]> {
  const metadata = await (c.options as { metadata?: unknown }).metadata;
  return (metadata as { driver: { name: string } }).driver.name.split("|");
}

describe("store read settings", () => {
  it.each([
    { readPreference: "secondaryPreferred" as const },
    { promoteValues: false },
    { promoteLongs: false },
    { useBigInt64: true },
    { bsonRegExp: true },
    { raw: true },
  ])(
    "reads from the primary as plain values whatever the client sets: %j",
    (options) => {
      const configured = new MongoClient("mongodb://127.0.0.1:27017", options);
      clients.push(configured);
      const store = new MongoDBSessionStore({
        client: configured,
        dbName: "d",
      });
      const collections = store as unknown as Record<
        "entries" | "summaries" | "counters",
        Collection
      >;
      for (const name of ["entries", "summaries", "counters"] as const) {
        const collection = collections[name];
        expect(collection.readPreference?.mode, name).toBe("primary");
        expect(collection.bsonOptions, name).toMatchObject({
          promoteValues: true,
          promoteLongs: true,
          useBigInt64: false,
          bsonRegExp: false,
          raw: false,
        });
      }
    },
  );
});

describe("store boundary validation", () => {
  it("attributes one caller-owned client once and never connects it", async () => {
    const c = client();
    const connect = vi.spyOn(c, "connect");
    const close = vi.spyOn(c, "close");
    new MongoDBSessionStore({ client: c, dbName: "claude" });
    new MongoDBSessionStore({ client: c, dbName: "other" });
    expect(connect).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(c.options.appName).toBe("caller-application");
    expect(await handshakeNames(c)).toEqual([
      "nodejs",
      "claude-sdk-sessionstore",
    ]);
  });

  it("does not attribute again when the client already names the store", async () => {
    const c = new MongoClient("mongodb://127.0.0.1:27017", {
      driverInfo: { name: "claude-sdk-sessionstore", version: VERSION },
    });
    clients.push(c);
    new MongoDBSessionStore({ client: c, dbName: "claude" });
    expect(await handshakeNames(c)).toEqual([
      "nodejs",
      "claude-sdk-sessionstore",
    ]);
  });

  it.each(["", "a..b", "system.sessions", "bad$name", "bad\0name", ".bad"])(
    "rejects collection %j before changing client metadata",
    async (name) => {
      const c = client();
      expect(
        () => new MongoDBSessionStore({ client: c, entriesCollection: name }),
      ).toThrow();
      expect(await handshakeNames(c)).toEqual(["nodejs"]);
    },
  );

  it("reports the package version in the handshake", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });

  it.each([
    null,
    {},
    { projectKey: { $ne: "" }, sessionId: "s" },
    { projectKey: "p", sessionId: "" },
    { projectKey: "p", sessionId: "s", subpath: "" },
    { projectKey: "p", sessionId: "s", subpath: null },
  ])("rejects invalid keys before database access: %j", async (key) => {
    const c = client();
    const store = new MongoDBSessionStore({ client: c });
    const connect = vi.spyOn(c, "connect");
    await expect(store.append(key as SessionKey, [])).rejects.toThrow();
    await expect(store.load(key as SessionKey)).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
});
