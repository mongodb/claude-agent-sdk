import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { runTurn } from "./conversation.js";
import { createDevelopmentMongoClient } from "./mongodb-client.js";
import { MongoDBSessionStore } from "../../src/session-store/index.js";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      resume: { type: "string" },
      prompt: { type: "string" },
      storage: { type: "string", default: "local" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: npm run chat -- [--storage local|mongodb] [--resume SESSION_ID] [--prompt TEXT]\n" +
        "Without --prompt, enter messages interactively. Use /exit to quit.\n" +
        "Local storage is the default. MongoDB uses MONGODB_URI and MONGODB_DB_NAME.\n" +
        "Resume by ID from the same project directory and storage mode.",
    );
    return;
  }

  if (values.storage !== "local" && values.storage !== "mongodb") {
    throw new Error("--storage must be local or mongodb");
  }
  const mongo =
    values.storage === "mongodb" ? createDevelopmentMongoClient() : undefined;
  try {
    const store = mongo
      ? new MongoDBSessionStore({ client: mongo.client, dbName: mongo.dbName })
      : undefined;
    if (mongo && store) {
      await mongo.client.connect();
      await store.ensureSchema();
    }
    let sessionId = values.resume;
    const send = async (prompt: string): Promise<void> => {
      const turn = await runTurn(prompt, sessionId, store);
      sessionId = turn.sessionId;
      console.log(`Claude: ${turn.text}\nSession ID: ${sessionId}`);
    };

    if (values.prompt !== undefined) {
      await send(values.prompt);
      return;
    }

    console.log(
      `${values.storage} SDK conversation. Enter a message, or /exit to quit.`,
    );
    if (sessionId) {
      console.log(`Resuming session: ${sessionId}`);
    }
    const input = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY,
      prompt: "You> ",
    });
    try {
      if (process.stdin.isTTY) input.prompt();
      for await (const line of input) {
        const prompt = line.trim();
        if (prompt === "/exit") break;
        if (prompt) await send(prompt);
        if (process.stdin.isTTY) input.prompt();
      }
    } finally {
      input.close();
    }
  } finally {
    await mongo?.client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
