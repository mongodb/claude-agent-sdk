import { createDevelopmentMongoClient } from "./mongodb-client.js";

const { client, dbName } = createDevelopmentMongoClient();
try {
  await client.connect();
  await client.db(dbName).command({ ping: 1 });
  console.log(`MongoDB connection OK. Selected database: ${dbName}`);
  console.log("No collections or session data were created.");
} catch {
  console.error(
    "MongoDB connection failed. Check MONGODB_URI, credentials, TLS, network access, and whether the server is running.",
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
