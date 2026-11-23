import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Long, type Document } from "mongodb";
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { liveContext, liveUri } from "./helpers/mongodb.js";

const ENTRIES = "claude_session_entries";
const SUMMARIES = "claude_session_summaries";
const COUNTERS = "claude_session_counters";
const DAY = 86_400_000;
// The planner reports the index by key pattern; this is key_position_idx.
const KEY_POSITION =
  "{ project_key: 1, session_id: 1, subpath: 1, position: 1 }";

describe.skipIf(!liveUri)("query plans and round trips", () => {
  const context = liveContext();
  const db = () => context.client.db(context.dbName);
  const user = (n: number): SessionStoreEntry => ({
    type: "user",
    uuid: randomUUID(),
    timestamp: "2026-01-01T00:00:00Z",
    message: { role: "user", content: `Turn ${n}` },
  });
  const turns = (count: number) =>
    Array.from({ length: count }, (_, n) => user(n));
  const newKey = (subpath?: string) => ({
    projectKey: "project",
    sessionId: randomUUID(),
    ...(subpath ? { subpath } : {}),
  });

  /** Database profiler records for operations on one collection, oldest first. */
  async function profiled<T>(run: () => Promise<T>): Promise<{
    result: T;
    on: (collection: string, match?: Document) => Promise<Document[]>;
  }> {
    const previous = await db().command({ profile: -1 });
    await db().command({ profile: 2 });
    let result: T;
    try {
      result = await run();
    } finally {
      await db().command({ profile: previous.was });
    }
    return {
      result,
      on: (collection, match = {}) =>
        db()
          .collection("system.profile")
          .find({ ns: `${context.dbName}.${collection}`, ...match })
          .sort({ ts: 1 })
          .toArray(),
    };
  }

  /**
   * The server commands one store call sends, as "command collection". Each
   * is a network round trip; on a remote cluster each one costs latency.
   */
  async function roundTrips(run: () => Promise<unknown>): Promise<string[]> {
    const sent: string[] = [];
    const record = (event: { commandName: string; command: Document }) => {
      const target = event.command[event.commandName];
      if ([ENTRIES, SUMMARIES, COUNTERS].includes(target)) {
        sent.push(`${event.commandName} ${target}`);
      }
    };
    context.client.on("commandStarted", record);
    try {
      await run();
    } finally {
      context.client.off("commandStarted", record);
    }
    return sent;
  }

  describe("query plans", () => {
    it("loads a transcript through key_position_idx without sorting in memory", async () => {
      const key = newKey();
      await context.store.append(key, turns(300));
      // Neighbours that a scan outside the key would have to examine.
      await context.store.append(newKey(), turns(50));
      await context.store.append({ ...key, subpath: "subagents/a" }, turns(50));

      const { result, on } = await profiled(() => context.store.load(key));
      expect(result).toHaveLength(300);
      const reads = await on(ENTRIES, { op: { $in: ["query", "getmore"] } });
      expect(reads.length).toBeGreaterThan(0);
      for (const read of reads) {
        expect(read.planSummary).toBe(`IXSCAN ${KEY_POSITION}`);
        expect(read.hasSortStage ?? false).toBe(false);
      }
      expect(reads.reduce((sum, r) => sum + r.docsExamined, 0)).toBe(300);
    });

    it("sweeps idle sessions reading one counter per transcript and no entries", async () => {
      const sessions = 5;
      for (let s = 0; s < sessions; s++) {
        const key = newKey();
        await context.store.append(key, turns(200));
        await context.store.append(
          { ...key, subpath: "subagents/a" },
          turns(1),
        );
      }
      await db()
        .collection(COUNTERS)
        .updateMany(
          {},
          { $set: { mtime: Long.fromNumber(Date.now() - 40 * DAY) } },
        );

      const { result, on } = await profiled(() =>
        context.store.deleteInactive(30 * DAY),
      );
      expect(result).toBe(sessions);
      const aggregate = { "command.aggregate": { $exists: true } };
      const [sweep] = await on(COUNTERS, aggregate);
      expect(sweep.docsExamined).toBe(2 * sessions);
      expect(await on(ENTRIES, aggregate)).toEqual([]);
      // Each session's entries are removed through an index, not a scan.
      const removals = await on(ENTRIES, { op: "remove" });
      expect(removals).toHaveLength(sessions);
      for (const removal of removals) {
        expect(removal.planSummary).toBe(`IXSCAN ${KEY_POSITION}`);
        expect(removal.ndeleted).toBe(201);
      }
    });

    it("deletes and lists subagents through indexes", async () => {
      const key = newKey();
      await context.store.append(key, turns(100));
      await context.store.append({ ...key, subpath: "subagents/a" }, turns(20));
      await context.store.append(newKey(), turns(100));

      const { on } = await profiled(async () => {
        expect(await context.store.listSubkeys(key)).toEqual(["subagents/a"]);
        await context.store.delete({ ...key, subpath: "subagents/a" });
        await context.store.delete(key);
      });
      const [distinct] = await on(ENTRIES, { "command.distinct": ENTRIES });
      // One index key per subagent transcript, not one per entry.
      expect(distinct.planSummary).toBe(`DISTINCT_SCAN ${KEY_POSITION}`);
      const removals = await on(ENTRIES, { op: "remove" });
      expect(removals.map((r) => r.ndeleted)).toEqual([20, 100]);
      for (const removal of removals) {
        expect(removal.planSummary).toBe(`IXSCAN ${KEY_POSITION}`);
        // Examines only the deleted documents, nothing from the other session.
        expect(removal.docsExamined).toBe(removal.ndeleted);
      }
    });
  });

  describe("round trips per call", () => {
    it("appends to a new session in four", async () => {
      expect(
        await roundTrips(() => context.store.append(newKey(), turns(1))),
      ).toEqual([
        `findAndModify ${COUNTERS}`,
        `insert ${ENTRIES}`,
        `find ${SUMMARIES}`,
        `insert ${SUMMARIES}`,
      ]);
    });

    it("appends the next turn in four, however many entries the batch holds", async () => {
      const key = newKey();
      await context.store.append(key, turns(1));
      for (const size of [1, 500]) {
        expect(
          await roundTrips(() => context.store.append(key, turns(size))),
        ).toEqual([
          `findAndModify ${COUNTERS}`,
          `insert ${ENTRIES}`,
          `find ${SUMMARIES}`,
          `update ${SUMMARIES}`,
        ]);
      }
    });

    it("appends to a subagent transcript in two, without touching the summary", async () => {
      const key = newKey();
      await context.store.append(key, turns(1));
      expect(
        await roundTrips(() =>
          context.store.append({ ...key, subpath: "subagents/a" }, turns(3)),
        ),
      ).toEqual([`findAndModify ${COUNTERS}`, `insert ${ENTRIES}`]);
    });

    it("rebuilds the summary with one extra read when a replay skips a duplicate", async () => {
      const key = newKey();
      const batch = turns(2);
      await context.store.append(key, batch);
      expect(await roundTrips(() => context.store.append(key, batch))).toEqual([
        `findAndModify ${COUNTERS}`,
        `insert ${ENTRIES}`,
        `find ${SUMMARIES}`,
        `find ${ENTRIES}`,
        `update ${SUMMARIES}`,
      ]);
    });

    it("reads in one each", async () => {
      const key = newKey();
      await context.store.append(key, turns(3));
      await context.store.append({ ...key, subpath: "subagents/a" }, turns(1));
      expect(await roundTrips(() => context.store.load(key))).toEqual([
        `find ${ENTRIES}`,
      ]);
      expect(
        await roundTrips(() => context.store.listSessions(key.projectKey)),
      ).toEqual([`aggregate ${ENTRIES}`]);
      expect(
        await roundTrips(() =>
          context.store.listSessionSummaries(key.projectKey),
        ),
      ).toEqual([`find ${SUMMARIES}`]);
      expect(await roundTrips(() => context.store.listSubkeys(key))).toEqual([
        `distinct ${ENTRIES}`,
      ]);
    });

    it("deletes a session in two and a subagent transcript in one", async () => {
      const key = newKey();
      await context.store.append(key, turns(3));
      await context.store.append({ ...key, subpath: "subagents/a" }, turns(1));
      expect(
        await roundTrips(() =>
          context.store.delete({ ...key, subpath: "subagents/a" }),
        ),
      ).toEqual([`delete ${ENTRIES}`]);
      expect(await roundTrips(() => context.store.delete(key))).toEqual([
        `delete ${ENTRIES}`,
        `delete ${SUMMARIES}`,
      ]);
    });
  });
});
