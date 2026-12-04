import { createInterface } from "node:readline";
import { MongoClient } from "mongodb";
import {
  query,
  type SDKResultMessage,
  type SessionKey,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk";
import { MongoDBSessionStore } from "../../src/index.js";

type Request = {
  dbName: string;
  cwd: string;
  prompt: string;
  sessionId?: string;
  missing?: boolean;
};

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  let input = "";
  for await (const line of lines) input += line;
  const request = JSON.parse(input) as Request;
  const client = new MongoClient(process.env.SESSION_STORE_MONGODB_URL!, {
    readPreference: "primary",
    writeConcern: { w: "majority" },
    serverSelectionTimeoutMS: 5_000,
    socketTimeoutMS: 15_000,
  });
  const store = new MongoDBSessionStore({ client, dbName: request.dbName });
  const loads: SessionKey[] = [];
  const appends: SessionKey[] = [];
  let result: SDKResultMessage | undefined;
  let assistantUuid: string | undefined;
  const failures: string[] = [];
  const wrapper: SessionStore = {
    append: async (key, entries) => {
      appends.push(key);
      await store.append(key, entries);
    },
    load: async (key) => {
      loads.push(key);
      return request.missing ? null : store.load(key);
    },
    listSessions: (key) => store.listSessions(key),
    listSubkeys: (key) => store.listSubkeys(key),
    listSessionSummaries: (key) => store.listSessionSummaries(key),
  };
  try {
    await client.connect();
    await store.ensureSchema();
    const stream = query({
      prompt: request.prompt,
      options: {
        cwd: request.cwd,
        sessionStore: wrapper,
        ...(request.sessionId ? { resume: request.sessionId } : {}),
        env: {
          ...process.env,
          CLAUDE_CODE_PROJECT_DIR_NAME: undefined,
        },
        tools: [],
        settingSources: [],
        persistSession: true,
        maxTurns: 1,
        maxBudgetUsd: 0.5,
      },
    });
    try {
      for await (const message of stream) {
        if (message.type === "assistant") assistantUuid = message.uuid;
        if (message.type === "result") result = message;
        if (message.type === "system" && message.subtype === "mirror_error") {
          failures.push(message.error);
        }
        if (
          message.type === "system" &&
          message.subtype === "session_writes_lost"
        ) {
          if (message.lost.includes("transcript")) {
            failures.push(
              `session_writes_lost (${message.error_code}): Local transcript writes were lost for sessions ${JSON.stringify(message.transcript_session_ids)}. ` +
                "The local disk is full or its quota is exhausted; MongoDB may also have an incomplete transcript because mirroring follows successful local writes.",
            );
          } else {
            console.warn(
              `session_writes_lost (${message.error_code}): Local configuration changes were not saved (${message.lost.join(", ")}). ` +
                "The local disk is full or its quota is exhausted; no transcript loss was reported.",
            );
          }
        }
      }
    } finally {
      stream.close();
    }
    if (failures.length) throw new Error(failures.join("\n"));
    if (!result || result.subtype !== "success" || result.is_error) {
      throw new Error("SDK did not produce a successful result");
    }
    const sessionId = result.session_id;
    const persistedKey = appends.find(
      (key) => key.sessionId === sessionId && key.subpath === undefined,
    );
    if (!persistedKey || !assistantUuid) {
      throw new Error(
        "No main transcript or final assistant UUID was observed",
      );
    }
    const entries = await store.load(persistedKey);
    if (!entries?.some((entry) => entry.uuid === assistantUuid)) {
      throw new Error("Final assistant entry is missing from MongoDB");
    }
    console.log(
      JSON.stringify({
        ok: true,
        text: result.result,
        sessionId: result.session_id,
        loads,
        appends,
        finalAssistantPersisted: true,
      }),
    );
  } catch (error) {
    console.log(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        text: result?.subtype === "success" ? result.result : undefined,
        loads,
        appends,
      }),
    );
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch(() => {
  console.error("Smoke worker failed before completing its request");
  process.exitCode = 1;
});
