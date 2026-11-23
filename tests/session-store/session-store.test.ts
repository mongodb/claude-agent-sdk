import { afterEach, describe, expect, it, vi } from "vitest";
import { MongoClient } from "mongodb";
import { readFileSync } from "node:fs";
import { MongoDBSessionStore } from "../../src/session-store/index.js";
import { VERSION } from "../../src/session-store/version.js";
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

describe("store boundary validation", () => {
  it("attributes one caller-owned client once and never connects it", () => {
    const c = client();
    const connect = vi.spyOn(c, "connect");
    const close = vi.spyOn(c, "close");
    new MongoDBSessionStore({ client: c, dbName: "claude" });
    new MongoDBSessionStore({ client: c, dbName: "other" });
    expect(connect).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(c.options.appName).toBe("caller-application");
    expect(c.options.additionalDriverInfo).toEqual([
      { name: "claude-sdk-sessionstore", version: VERSION },
    ]);
  });

  it.each(["", "a..b", "system.sessions", "bad$name", "bad\0name", ".bad"])(
    "rejects collection %j before changing client metadata",
    (name) => {
      const c = client();
      expect(
        () => new MongoDBSessionStore({ client: c, entriesCollection: name }),
      ).toThrow();
      expect(c.options.additionalDriverInfo).toEqual([]);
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
