import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { MongoClient } from "mongodb";
import { MongoDBSessionStore } from "../../../src/session-store/index.js";

export const liveUri = process.env.SESSION_STORE_MONGODB_URL;

export function liveContext() {
  const context = {
    client: undefined as unknown as MongoClient,
    store: undefined as unknown as MongoDBSessionStore,
    dbName: "",
  };
  beforeAll(async () => {
    context.client = new MongoClient(liveUri!, {
      readPreference: "primary",
      writeConcern: { w: "majority" },
      serverSelectionTimeoutMS: 5_000,
      timeoutMS: 10_000,
      monitorCommands: true,
    });
    await context.client.connect();
  }, 15_000);
  beforeEach(async () => {
    context.dbName = `session_store_ts_${randomUUID().replaceAll("-", "")}`;
    context.store = new MongoDBSessionStore({
      client: context.client,
      dbName: context.dbName,
    });
    await context.store.ensureSchema();
  });
  afterEach(async () => {
    if (context.dbName) await context.client.db(context.dbName).dropDatabase();
  });
  afterAll(async () => {
    await context.client?.close();
  });
  return context;
}
