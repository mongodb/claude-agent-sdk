// Typechecked by tests/package.test.ts against the built package, the way an
// application imports it. Excluded from the repository typecheck, which runs
// before the build.
import type { SessionStore } from "@anthropic-ai/claude-agent-sdk";
import {
  MongoDBSessionStore,
  type MongoDBSessionStoreOptions,
} from "@mongodb/claude-agent-sdk/session-store";
import { MongoClient } from "mongodb";

const options: MongoDBSessionStoreOptions = {
  client: new MongoClient("mongodb://127.0.0.1:27017"),
  dbName: "app",
};
export const store: SessionStore = new MongoDBSessionStore(options);
