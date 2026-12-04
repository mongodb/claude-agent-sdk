import { MongoClient } from "mongodb";

export function createDevelopmentMongoClient(
  env: NodeJS.ProcessEnv = process.env,
): { client: MongoClient; dbName: string } {
  return {
    client: new MongoClient(env.MONGODB_URI ?? "mongodb://127.0.0.1:27017", {
      readPreference: "primary",
      writeConcern: { w: "majority" },
      serverSelectionTimeoutMS: 10_000,
      socketTimeoutMS: 20_000,
    }),
    dbName: env.MONGODB_DB_NAME ?? "claude",
  };
}
