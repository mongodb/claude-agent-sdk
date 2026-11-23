import { describe, expect, it } from "vitest";
import { createDevelopmentMongoClient } from "../../examples/session-store/mongodb-client.js";

describe("application-owned MongoDB client", () => {
  it("defaults to local development with the reference client settings", async () => {
    const { client, dbName } = createDevelopmentMongoClient({});
    try {
      expect(dbName).toBe("claude");
      expect(client.options.hosts[0].toString()).toBe("127.0.0.1:27017");
      expect(client.options.readPreference.mode).toBe("primary");
      expect(client.options.writeConcern?.w).toBe("majority");
      expect(client.options.serverSelectionTimeoutMS).toBe(10_000);
      expect(client.options.timeoutMS).toBe(20_000);
    } finally {
      await client.close();
    }
  });

  it("accepts a different deployment and database without changing code", async () => {
    const { client, dbName } = createDevelopmentMongoClient({
      MONGODB_URI: "mongodb://example.invalid:27018/?tls=true",
      MONGODB_DB_NAME: "sessions_dev",
    });
    try {
      expect(dbName).toBe("sessions_dev");
      expect(client.options.hosts[0].toString()).toBe("example.invalid:27018");
      expect(client.options.tls).toBe(true);
    } finally {
      await client.close();
    }
  });
});
