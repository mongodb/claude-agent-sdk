import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { MongoDBSessionStore } from "../../src/session-store/index.js";
import { foldSummary } from "../../src/session-store/summary.js";
import { liveContext, liveUri } from "./helpers/mongodb.js";

type Key = { projectKey: string; sessionId: string; subpath?: string };

/** Appends `count` entries from a separate Node process with its own client. */
function appendFromProcess(request: {
  dbName: string;
  key: Key;
  writer: string;
  count: number;
  startAt: number;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./fixtures/append-worker.ts", import.meta.url)),
      ],
      { env: process.env, timeout: 60_000 },
      (error, stdout, stderr) => {
        if (error)
          reject(new Error(`Append worker failed: ${stderr || error}`));
        else if (!stdout.includes('"ok":true'))
          reject(new Error(`Append worker returned ${stdout}`));
        else resolve();
      },
    );
    child.stdin!.end(JSON.stringify(request));
  });
}

describe.skipIf(!liveUri)("parallel TypeScript sessions", () => {
  const context = liveContext();
  const db = () => context.client.db(context.dbName);
  const user = (text: string): SessionStoreEntry => ({
    type: "user",
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    message: { role: "user", content: text },
  });

  it("keeps one ordered transcript when separate processes append to one session at once", async () => {
    const key = { projectKey: "project", sessionId: randomUUID() };
    const writers = ["a", "b", "c"];
    const count = 50;
    // Every process waits for the same start time so their appends overlap.
    const startAt = Date.now() + 4_000;
    await Promise.all(
      writers.map((writer) =>
        appendFromProcess({
          dbName: context.dbName,
          key,
          writer,
          count,
          startAt,
        }),
      ),
    );

    const raw = await db()
      .collection("claude_session_entries")
      .find({ session_id: key.sessionId })
      .sort({ position: 1 })
      .toArray();
    const total = writers.length * count;
    // Positions are unique and contiguous: no lost or doubled reservations.
    expect(raw.map((d) => Number(d.position))).toEqual(
      Array.from({ length: total }, (_, i) => i + 1),
    );
    // Each writer's entries keep the order that writer appended them in.
    for (const writer of writers) {
      const order = raw
        .filter((d) => d.entry.writer === writer)
        .map((d) => d.entry.n);
      expect(order).toEqual(Array.from({ length: count }, (_, n) => n));
    }
    // The writers really ran at the same time, not one after another.
    const switches = raw.filter(
      (d, i) => i > 0 && d.entry.writer !== raw[i - 1].entry.writer,
    ).length;
    expect(switches).toBeGreaterThan(writers.length);

    const loaded = (await context.store.load(key))!;
    expect(loaded).toEqual(raw.map((d) => d.entry));
    const summary = await db()
      .collection("claude_session_summaries")
      .findOne({ "_id.session_id": key.sessionId });
    expect(summary!.data).toEqual(foldSummary(undefined, loaded));
    expect(Number(summary!.last_position)).toBe(total);
    const counter = await db()
      .collection("claude_session_counters")
      .findOne({ "_id.session_id": key.sessionId });
    expect(Number(counter!.last_position)).toBe(total);
  }, 90_000);

  it("keeps many parallel sessions and their subagents isolated across clients", async () => {
    const client = new MongoClient(liveUri!);
    const other = new MongoDBSessionStore({ client, dbName: context.dbName });
    const stores = [context.store, other];
    const sessions = Array.from({ length: 20 }, () => randomUUID());
    const sub = "subagents/agent-1";
    const written = new Map<string, SessionStoreEntry[]>();
    const subWritten = new Map<string, SessionStoreEntry[]>();
    try {
      await client.connect();
      // Sessions run in parallel; within a session, turns are sequential and
      // alternate between the two clients, as with a load-balanced app.
      await Promise.all(
        sessions.map(async (sessionId, s) => {
          const key = { projectKey: "project", sessionId };
          const main: SessionStoreEntry[] = [];
          const subagent: SessionStoreEntry[] = [];
          for (let turn = 0; turn < 5; turn++) {
            const store = stores[(s + turn) % 2];
            const entry = user(`Session ${s} turn ${turn}`);
            main.push(entry);
            const subEntry = user(`Subagent ${s} turn ${turn}`);
            subagent.push(subEntry);
            await Promise.all([
              store.append(key, [entry]),
              stores[(s + turn + 1) % 2].append({ ...key, subpath: sub }, [
                subEntry,
              ]),
            ]);
          }
          written.set(sessionId, main);
          subWritten.set(sessionId, subagent);
        }),
      );

      const listed = await other.listSessions("project");
      expect(listed.map((s) => s.sessionId).sort()).toEqual(
        [...sessions].sort(),
      );
      const summaries = await context.store.listSessionSummaries("project");
      expect(summaries).toHaveLength(sessions.length);
      for (const sessionId of sessions) {
        const key = { projectKey: "project", sessionId };
        expect(await context.store.load(key)).toEqual(written.get(sessionId));
        expect(await other.load({ ...key, subpath: sub })).toEqual(
          subWritten.get(sessionId),
        );
        expect(await context.store.listSubkeys(key)).toEqual([sub]);
        // The summary folds only this session's main transcript.
        const summary = await db()
          .collection("claude_session_summaries")
          .findOne({ "_id.session_id": sessionId });
        expect(summary!.data).toEqual(
          foldSummary(undefined, written.get(sessionId)!),
        );
      }
    } finally {
      await client.close();
    }
  }, 60_000);
});
