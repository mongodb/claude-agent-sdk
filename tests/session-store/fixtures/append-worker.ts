/**
 * One independent writer process for the concurrency suite. Reads
 * {dbName, key, writer, count, startAt} on stdin, waits until startAt so all
 * writers begin together, appends `count` single-entry batches in order, and
 * prints {"ok":true}. Uses its own MongoClient, like a separate app instance.
 */
import { randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";
import { MongoClient } from "mongodb";
import { MongoDBSessionStore } from "../../../src/session-store/index.js";

const request = JSON.parse(await text(process.stdin)) as {
  dbName: string;
  key: { projectKey: string; sessionId: string; subpath?: string };
  writer: string;
  count: number;
  startAt: number;
};
const client = new MongoClient(process.env.SESSION_STORE_MONGODB_URL!, {
  serverSelectionTimeoutMS: 5_000,
});
try {
  await client.connect();
  const store = new MongoDBSessionStore({ client, dbName: request.dbName });
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, request.startAt - Date.now())),
  );
  for (let n = 0; n < request.count; n++) {
    await store.append(request.key, [
      {
        type: "user",
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
        writer: request.writer,
        n,
        message: { role: "user", content: `${request.writer} ${n}` },
      },
    ]);
  }
  console.log(JSON.stringify({ ok: true }));
} finally {
  await client.close();
}
