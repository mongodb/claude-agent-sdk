// Runs Anthropic's SessionStore conformance suite, fetched by conformance.sh,
// against MongoDBSessionStore; each test gets a fresh database.
import { randomUUID } from "node:crypto";
import { afterAll, describe } from "vitest";
import { MongoClient } from "mongodb";
import { MongoDBSessionStore } from "../src/index.js";
import { runSessionStoreConformance } from "./.local/upstream/conformance.js";

const uri = process.env.SESSION_STORE_MONGODB_URL;
if (!uri) throw new Error("Set SESSION_STORE_MONGODB_URL");
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
const databases: string[] = [];

describe("MongoDBSessionStore: Anthropic SessionStore conformance", () => {
  afterAll(async () => {
    for (const name of databases) await client.db(name).dropDatabase();
    await client.close();
  });
  runSessionStoreConformance(async () => {
    const dbName = `session_store_conformance_${randomUUID().replaceAll("-", "")}`;
    databases.push(dbName);
    const store = new MongoDBSessionStore({ client, dbName });
    await client.connect();
    await store.ensureSchema();
    return store;
  });
});
