import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  Long,
  MongoBulkWriteError,
  MongoClient,
  type Collection,
} from "mongodb";
import {
  getSessionMessages,
  listSessions,
  query,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { EntryTooLargeError, MongoDBSessionStore } from "../src/index.js";
import { foldSummary } from "../src/summary.js";
import { liveContext, liveUri } from "./helpers/mongodb.js";

describe.skipIf(!liveUri)("live MongoDB adapter", () => {
  const context = liveContext();
  const key = { projectKey: "project", sessionId: "session" };
  const user = (text: string): SessionStoreEntry => ({
    type: "user",
    uuid: randomUUID(),
    timestamp: "2026-01-01T00:00:00Z",
    message: { role: "user", content: text },
  });

  it.each(["local", "mongodb"])(
    "starts and closes the %s CLI without making a model request",
    async (storage) => {
      const output = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          process.execPath,
          [
            "--import",
            "tsx",
            fileURLToPath(new URL("../examples/chat.ts", import.meta.url)),
            "--storage",
            storage,
          ],
          {
            env: {
              ...process.env,
              MONGODB_URI:
                storage === "mongodb" ? liveUri : "mongodb://127.0.0.1:1",
              MONGODB_DB_NAME: context.dbName,
            },
            timeout: 10_000,
          },
          (error, stdout) => {
            if (error) reject(error);
            else resolve(stdout);
          },
        );
        child.stdin!.end("/exit\n");
      });
      expect(output).toContain(`${storage} SDK conversation`);
      expect(
        await context.client
          .db(context.dbName)
          .collection("claude_session_entries")
          .countDocuments(),
      ).toBe(0);
    },
  );

  it("deduplicates UUIDs, retains metadata, and loads opaque entries in order", async () => {
    const first = user("First");
    const metadata = { type: "tag", tag: "work" };
    const nested = { ...user("Next"), future: { snake_key: [null, 1, true] } };
    expect(await context.store.load(key)).toBeNull();
    await context.store.append(key, [first, metadata]);
    await context.store.append(key, [first, metadata, nested]);
    expect(await context.store.load(key)).toEqual([
      first,
      metadata,
      metadata,
      nested,
    ]);
    const raw = await context.client
      .db(context.dbName)
      .collection("claude_session_entries")
      .findOne({}, { promoteLongs: false });
    expect(Long.isLong(raw!.mtime)).toBe(true);
    expect(Long.isLong(raw!.position)).toBe(true);
    expect(raw).not.toHaveProperty("projectKey");
    const summary = await context.client
      .db(context.dbName)
      .collection("claude_session_summaries")
      .findOne({});
    expect(summary!.data).toMatchObject({
      first_prompt: "First",
      first_prompt_locked: true,
    });
    expect(summary!.data).not.toHaveProperty("firstPrompt");
  });

  it("isolates projects/subpaths, cascades main deletion and retains counters", async () => {
    await context.store.ensureSchema();
    await context.store.append(key, [user("Main")]);
    const subkey = { ...key, subpath: "subagents/workflows/run/agent-a" };
    await context.store.append(subkey, [user("Subagent")]);
    await context.store.append({ ...key, projectKey: "other" }, [
      user("Other"),
    ]);
    expect(await context.store.listSubkeys(key)).toEqual([subkey.subpath]);
    expect(await context.store.listSessions("project")).toEqual([
      expect.objectContaining({ sessionId: key.sessionId }),
    ]);
    await context.store.delete(subkey);
    expect(await context.store.load(key)).not.toBeNull();
    expect(await context.store.load(subkey)).toBeNull();
    await context.store.append(subkey, [user("Again")]);
    await context.store.delete(key);
    expect(await context.store.load(key)).toBeNull();
    expect(await context.store.listSubkeys(key)).toEqual([]);
    expect(await context.store.listSessionSummaries("project")).toEqual([]);
    expect(
      await context.store.load({ ...key, projectKey: "other" }),
    ).not.toBeNull();
    expect(
      await context.client
        .db(context.dbName)
        .collection("claude_session_counters")
        .countDocuments({ "_id.project_key": "project" }),
    ).toBe(2);
  });

  it("preserves ordering and summaries across independent concurrent clients", async () => {
    const client = new MongoClient(liveUri!);
    const other = new MongoDBSessionStore({ client, dbName: context.dbName });
    try {
      await client.connect();
      await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          (index % 2 ? other : context.store).append(key, [
            user(`Turn ${index}`),
          ]),
        ),
      );
      const entries = (await other.load(key))!;
      expect(entries).toHaveLength(10);
      expect(new Set(entries.map((e) => e.uuid)).size).toBe(10);
      const raw = await context.client
        .db(context.dbName)
        .collection("claude_session_summaries")
        .findOne({});
      expect(raw!.data).toEqual(foldSummary(undefined, entries));
      expect(await context.store.load(key)).toEqual(entries);
    } finally {
      await client.close();
    }
  });

  it.each([{ promoteLongs: false }, { useBigInt64: true }])(
    "normalizes driver integer representations: %j",
    async (options) => {
      const client = new MongoClient(liveUri!, options);
      try {
        const store = new MongoDBSessionStore({
          client,
          dbName: context.dbName,
        });
        await client.connect();
        await store.append(key, [user("Numeric fixture")]);
        await store.append(key, [user("Next")]);
        expect(await store.load(key)).toHaveLength(2);
        expect(await store.listSessions(key.projectKey)).toEqual([
          { sessionId: key.sessionId, mtime: expect.any(Number) },
        ]);
        expect(await store.listSessionSummaries(key.projectKey)).toMatchObject([
          { data: { createdAt: Date.parse("2026-01-01T00:00:00Z") } },
        ]);
      } finally {
        await client.close();
      }
    },
  );

  it.each([
    { promoteValues: false },
    { promoteLongs: false },
    { useBigInt64: true },
    { bsonRegExp: true },
    { raw: true },
  ])(
    "returns entries and summaries as plain values to the SDK: %j",
    async (options) => {
      const first = { ...user("First"), n: 1, ratio: 1.5 };
      await context.store.append(key, [first]);
      // Python writes integers above 2^31 as int64 (BSON Long).
      await context.client
        .db(context.dbName)
        .collection("claude_session_entries")
        .updateOne({ uuid: first.uuid }, [
          { $set: { "entry.big": { $toLong: 2 ** 40 } } },
        ]);
      const expected = [{ ...first, big: 2 ** 40 }];
      const client = new MongoClient(liveUri!, options);
      try {
        const store = new MongoDBSessionStore({
          client,
          dbName: context.dbName,
        });
        await client.connect();
        const loaded = await store.load(key);
        expect(loaded).toStrictEqual(expected);
        expect(JSON.parse(JSON.stringify(loaded))).toStrictEqual(expected);
        // A resent entry forces the summary rebuild, which reads the entries.
        await store.append(key, [first, user("Next")]);
        const [summary] = await store.listSessionSummaries(key.projectKey);
        expect(summary.data).toMatchObject({
          createdAt: Date.parse("2026-01-01T00:00:00Z"),
          firstPrompt: "First",
        });
        expect(typeof summary.mtime).toBe("number");
        expect(() => JSON.stringify(summary)).not.toThrow();
      } finally {
        await client.close();
      }
    },
  );

  it("rejects unsafe counter values rather than rounding positions", async () => {
    await context.client
      .db(context.dbName)
      .collection("claude_session_counters")
      .insertOne({
        _id: {
          project_key: key.projectKey,
          session_id: key.sessionId,
          subpath: "",
        } as never,
        last_position: Long.fromString("9007199254740991"),
        mtime: Long.ZERO,
      });
    await expect(context.store.append(key, [user("Overflow")])).rejects.toThrow(
      "safe integer range",
    );
    expect(await context.store.load(key)).toBeNull();
  });

  it("propagates position-index collisions instead of swallowing every duplicate", async () => {
    const first = user("First");
    await context.store.append(key, [first]);
    await context.client
      .db(context.dbName)
      .collection("claude_session_counters")
      .updateOne({}, { $set: { last_position: Long.ZERO } });
    await expect(
      context.store.append(key, [user("Collision")]),
    ).rejects.toThrow("key_position_idx");
    expect(await context.store.load(key)).toEqual([first]);
  });

  it.each([17, 50])(
    "raises EntryTooLargeError naming the entry for a %i MiB entry",
    async (mib) => {
      const big = { ...user("x".repeat(mib * 1024 * 1024)), uuid: "big-entry" };
      const error = await context.store
        .append(key, [user("small"), big])
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EntryTooLargeError);
      expect((error as Error).message).toContain('uuid="big-entry"');
      expect((error as Error).message).toContain('session_id "session"');
      expect((error as Error).cause).toBeDefined();
      const small = user("still works");
      await context.store.append(key, [small]);
      expect(await context.store.load(key)).toEqual([small]);
    },
  );

  // The driver exposes no keyPattern on bulk write errors, so the store
  // recognises uuid duplicates by the index name in the server's message.
  it("gets the uuid index name in the server's duplicate-key message", async () => {
    const entry = user("Once");
    await context.store.append(key, [entry]);
    const collection = context.client
      .db(context.dbName)
      .collection("claude_session_entries");
    const failure = await collection
      .insertMany(
        [
          {
            project_key: key.projectKey,
            session_id: key.sessionId,
            subpath: "",
            position: Long.fromNumber(99),
            mtime: Long.fromNumber(0),
            uuid: entry.uuid,
            entry,
          },
        ],
        { ordered: false },
      )
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MongoBulkWriteError);
    const [writeError] = [(failure as MongoBulkWriteError).writeErrors].flat();
    expect(writeError.code).toBe(11000);
    expect(writeError.errmsg).toMatch(/\bindex: key_uuid_idx dup key:/);
  });

  it("stores the rest of a batch around a duplicate UUID and rebuilds the summary", async () => {
    const first = user("First");
    await context.store.append(key, [first, user("Second")]);
    const later = [
      user("Third"),
      first,
      { type: "tag", tag: "kept" },
      { ...user("Fourth"), customTitle: "Latest" },
    ];
    await context.store.append(key, later);
    const loaded = (await context.store.load(key))!;
    expect(loaded.map((e) => e.uuid ?? e.tag)).toEqual([
      first.uuid,
      loaded[1].uuid,
      later[0].uuid,
      "kept",
      later[3].uuid,
    ]);
    const raw = await context.client
      .db(context.dbName)
      .collection("claude_session_summaries")
      .findOne({});
    expect(raw!.data).toEqual(foldSummary(undefined, loaded));
    expect(raw!.data).toMatchObject({ custom_title: "Latest", tag: "kept" });
  });

  it("stores an entry once when two clients append the same UUID at the same time", async () => {
    const client = new MongoClient(liveUri!);
    const other = new MongoDBSessionStore({ client, dbName: context.dbName });
    try {
      await client.connect();
      const shared = user("Shared");
      await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          (index % 2 ? other : context.store).append(key, [shared]),
        ),
      );
      expect(await context.store.load(key)).toEqual([shared]);
    } finally {
      await client.close();
    }
  });

  it.each(["empty write errors", "write concern error", "network failure"])(
    "does not suppress %s",
    async (kind) => {
      const collection = (context.store as unknown as { entries: Collection })
        .entries;
      const failure =
        kind === "network failure"
          ? new Error("network failure")
          : Object.assign(
              Object.create(
                MongoBulkWriteError.prototype,
              ) as MongoBulkWriteError,
              {
                writeErrors: [],
                result: {
                  getWriteConcernError: () =>
                    kind === "write concern error"
                      ? new Error("concern")
                      : undefined,
                },
              },
            );
      const insert = vi
        .spyOn(collection, "insertMany")
        .mockRejectedValueOnce(failure);
      await expect(context.store.append(key, [user("Failed")])).rejects.toBe(
        failure,
      );
      insert.mockRestore();
    },
  );

  it("fails explicitly when summary contention exhausts its bounded retries", async () => {
    await context.store.append(key, [user("First")]);
    const collection = (context.store as unknown as { summaries: Collection })
      .summaries;
    const replace = vi.spyOn(collection, "replaceOne").mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 0,
      upsertedId: null,
    });
    try {
      await expect(
        context.store.append(key, [user("Still stored")]),
      ).rejects.toThrow(
        'Summary for project_key "project", session_id "session" kept changing; ' +
          "compare-and-swap exhausted 16 attempts",
      );
      expect(replace).toHaveBeenCalledTimes(16);
      expect(await context.store.load(key)).toHaveLength(2);
    } finally {
      replace.mockRestore();
    }
  });

  it("hides an orphan summary from SDK listings after a nontransactional delete race", async () => {
    const directory = await realpath(process.cwd());
    const sdkKey = {
      projectKey: directory.replace(/[^a-zA-Z0-9]/g, "-"),
      sessionId: randomUUID(),
    };
    const summaries = (context.store as unknown as { summaries: Collection })
      .summaries;
    const insert = summaries.insertOne.bind(summaries);
    let release!: () => void;
    let reached!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inserting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const spy = vi
      .spyOn(summaries, "insertOne")
      .mockImplementationOnce(async (doc, options) => {
        reached();
        await barrier;
        return insert(doc, options);
      });
    const append = context.store.append(sdkKey, [user("Racing append")]);
    try {
      await inserting;
      await context.store.delete(sdkKey);
    } finally {
      release();
    }
    await append;
    spy.mockRestore();
    expect(await context.store.load(sdkKey)).toBeNull();
    expect(
      await context.store.listSessionSummaries(sdkKey.projectKey),
    ).toHaveLength(1);
    expect(
      await listSessions({ dir: directory, sessionStore: context.store }),
    ).toEqual([]);
  });

  it("uses indexes and does not reread entries on a contiguous summary append", async () => {
    const commands: string[] = [];
    const record = (event: { command: { find?: string } }) => {
      if (event.command.find) commands.push(event.command.find);
    };
    context.client.on("commandStarted", record);
    try {
      await context.store.append(key, [user("First")]);
      await context.store.append(key, [user("Next")]);
    } finally {
      context.client.off("commandStarted", record);
    }
    expect(commands).toContain("claude_session_summaries");
    expect(commands).not.toContain("claude_session_entries");
    const indexes = await context.client
      .db(context.dbName)
      .collection("claude_session_entries")
      .indexes();
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining([
        "key_position_idx",
        "key_uuid_idx",
        "sessions_idx",
      ]),
    );
  });

  it("verifies covered listings and stable summary indexes using MongoDB profiling", async () => {
    const db = context.client.db(context.dbName);
    await context.store.append(key, [user("First")]);
    await context.store.append({ ...key, projectKey: "unrelated" }, [
      user("Other"),
    ]);
    const previous = await db.command({ profile: -1 });
    try {
      await db.command({ profile: 2 });
      await context.store.append(key, [
        { type: "custom-title", customTitle: "New title" },
      ]);
      await context.store.listSessions(key.projectKey);
      await context.store.listSessionSummaries(key.projectKey);
      const profiles = await db.collection("system.profile").find({}).toArray();
      const listing = profiles.find(
        (p) => p.command?.aggregate === "claude_session_entries",
      );
      expect(listing).toMatchObject({ docsExamined: 0 });
      expect(listing!.planSummary).toContain("DISTINCT_SCAN");
      const read = profiles.find(
        (p) =>
          p.command?.find === "claude_session_summaries" &&
          p.command.filter?.["_id.project_key"],
      );
      expect(read).toMatchObject({ docsExamined: 1, nreturned: 1 });
      const rewrite = profiles.find(
        (p) =>
          p.op === "update" &&
          p.ns === `${context.dbName}.claude_session_summaries`,
      );
      expect(rewrite).toMatchObject({ keysInserted: 0, keysDeleted: 0 });
    } finally {
      await db.command({ profile: previous.was });
    }
  });

  it("supports SDK history reads and falls back when a summary is missing or stale", async () => {
    const directory = await realpath(process.cwd());
    const sdkKey = {
      projectKey: directory.replace(/[^a-zA-Z0-9]/g, "-"),
      sessionId: randomUUID(),
    };
    const entry: SessionStoreEntry = {
      ...user("History"),
      sessionId: sdkKey.sessionId,
      parentUuid: null,
    };
    await context.store.append(sdkKey, [entry]);
    expect(
      await getSessionMessages(sdkKey.sessionId, {
        dir: directory,
        sessionStore: context.store,
      }),
    ).toMatchObject([{ uuid: entry.uuid, message: entry.message }]);
    const list = () =>
      listSessions({ dir: directory, sessionStore: context.store });
    expect(await list()).toMatchObject([{ firstPrompt: "History" }]);
    const summaries = context.client
      .db(context.dbName)
      .collection("claude_session_summaries");
    await summaries.updateOne({}, { $set: { mtime: Long.ZERO } });
    expect(await list()).toMatchObject([{ firstPrompt: "History" }]);
    await summaries.deleteMany({});
    expect(await list()).toMatchObject([{ firstPrompt: "History" }]);
  });

  it("materializes MongoDB main/subagent records through real SDK resume without spawning a model", async () => {
    const root = await mkdtemp(join(tmpdir(), "session-store-sdk-"));
    let materialized: string | undefined;
    try {
      const directory = await realpath(root);
      const sdkKey = {
        projectKey: directory.replace(/[^a-zA-Z0-9]/g, "-"),
        sessionId: randomUUID(),
      };
      const main = {
        ...user("Stored only in MongoDB"),
        sessionId: sdkKey.sessionId,
      };
      const sub = user("Subagent");
      await context.store.append(sdkKey, [main]);
      await context.store.append(
        { ...sdkKey, subpath: "subagents/agent-example" },
        [
          sub,
          {
            type: "agent_metadata",
            toolUseId: "tool-1",
            parentAgentId: "parent",
          },
        ],
      );
      const load = vi.spyOn(context.store, "load");
      const stream = query({
        prompt: "No model will be started",
        options: {
          cwd: directory,
          resume: sdkKey.sessionId,
          sessionStore: context.store,
          settingSources: [],
          env: { CLAUDE_CONFIG_DIR: join(root, "empty-config") },
          spawnClaudeCodeProcess: ({ env }) => {
            materialized = env.CLAUDE_CONFIG_DIR!;
            const project = join(materialized, "projects", sdkKey.projectKey);
            expect(
              JSON.parse(
                readFileSync(
                  join(project, `${sdkKey.sessionId}.jsonl`),
                  "utf8",
                ),
              ),
            ).toEqual(main);
            const subpath = join(project, sdkKey.sessionId, "subagents");
            expect(
              JSON.parse(
                readFileSync(join(subpath, "agent-example.jsonl"), "utf8"),
              ),
            ).toEqual(sub);
            expect(
              JSON.parse(
                readFileSync(join(subpath, "agent-example.meta.json"), "utf8"),
              ),
            ).toEqual({ toolUseId: "tool-1", parentAgentId: "parent" });
            throw new Error("Materialization verified; no model spawned");
          },
        },
      });
      await expect(
        (async () => {
          try {
            for await (const message of stream) void message;
          } finally {
            stream.close();
          }
        })(),
      ).rejects.toThrow("Materialization verified; no model spawned");
      expect(materialized).toBeDefined();
      expect(load).toHaveBeenCalledWith(sdkKey);
      expect(
        await readFile(
          join(root, "empty-config", `${sdkKey.sessionId}.jsonl`),
          "utf8",
        ).catch(() => null),
      ).toBeNull();
    } finally {
      if (materialized)
        await rm(materialized, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);

  describe("deleteInactive", () => {
    const DAY = 86_400_000;
    const db = () => context.client.db(context.dbName);
    /** Backdates matching entries and counters, as if idle for `days`. */
    async function age(days: number, match: Record<string, string>) {
      const aged = {
        $set: { mtime: Long.fromNumber(Date.now() - days * DAY) },
      };
      await db().collection("claude_session_entries").updateMany(match, aged);
      await db()
        .collection("claude_session_counters")
        .updateMany(
          Object.fromEntries(
            Object.entries(match).map(([k, v]) => [`_id.${k}`, v]),
          ),
          aged,
        );
    }
    const at = (sessionId: string, projectKey = "proj", subpath?: string) => ({
      projectKey,
      sessionId,
      ...(subpath ? { subpath } : {}),
    });
    const sub = "subagents/agent-1";

    it("deletes idle sessions whole across projects and keeps active ones whole", async () => {
      const store = context.store;
      await store.append(at("idle"), [{ type: "user", customTitle: "idle" }]);
      await store.append(at("idle", "proj", sub), [{ type: "user" }]);
      await age(40, { session_id: "idle" });
      await store.append(at("active"), [{ type: "user", n: 1 }]);
      await age(40, { session_id: "active" });
      await store.append(at("active"), [{ type: "user", n: 2 }]);
      await store.append(at("sub_active"), [{ type: "user" }]);
      await age(40, { session_id: "sub_active" });
      await store.append(at("sub_active", "proj", sub), [{ type: "user" }]);
      await store.append(at("orphan", "proj", sub), [{ type: "user" }]);
      await age(40, { session_id: "orphan" });
      await store.append(at("idle", "other"), [{ type: "user" }]);
      await age(40, { project_key: "other" });

      expect(await store.deleteInactive(30 * DAY)).toBe(3);

      expect(await store.load(at("idle"))).toBeNull();
      expect(await store.load(at("idle", "proj", sub))).toBeNull();
      expect(await store.load(at("orphan", "proj", sub))).toBeNull();
      expect(await store.load(at("idle", "other"))).toBeNull();
      expect(await store.load(at("active"))).toEqual([
        { type: "user", n: 1 },
        { type: "user", n: 2 },
      ]);
      expect(await store.load(at("sub_active", "proj", sub))).toEqual([
        { type: "user" },
      ]);
      expect(
        (await store.listSessionSummaries("proj"))
          .map((s) => s.sessionId)
          .sort(),
      ).toEqual(["active", "sub_active"]);
      const counters = await db()
        .collection<{
          _id: { session_id: string; subpath: string };
        }>("claude_session_counters")
        .find({})
        .toArray();
      expect(
        counters.map((c) => [c._id.session_id, c._id.subpath]).sort(),
      ).toEqual([
        ["active", ""],
        ["sub_active", ""],
        ["sub_active", sub],
      ]);
    });

    it("deletes nothing when nothing is idle", async () => {
      await context.store.append(at("s"), [{ type: "user" }]);
      expect(await context.store.deleteInactive(30 * DAY)).toBe(0);
      expect(await context.store.load(at("s"))).toEqual([{ type: "user" }]);
    });

    it("removes counters left by delete without counting them", async () => {
      await context.store.append(at("gone"), [{ type: "user" }]);
      await context.store.delete(at("gone"));
      await age(40, { session_id: "gone" });
      expect(await context.store.deleteInactive(30 * DAY)).toBe(0);
      expect(
        await db().collection("claude_session_counters").countDocuments(),
      ).toBe(0);
    });

    it("keeps the counter of a transcript appended to during the sweep", async () => {
      await context.store.append(at("s"), [{ type: "user" }]);
      await age(40, { session_id: "s" });
      const entries = (context.store as unknown as { entries: Collection })
        .entries;
      const deleteMany = entries.deleteMany.bind(entries);
      const spy = vi
        .spyOn(entries, "deleteMany")
        .mockImplementationOnce(async (...args) => {
          // An append reserves positions after the sweep chose the session.
          await db()
            .collection("claude_session_counters")
            .updateOne(
              { "_id.session_id": "s" },
              {
                $inc: { last_position: Long.ONE },
                $max: { mtime: Long.fromNumber(Date.now()) },
              },
            );
          return deleteMany(...args);
        });
      try {
        await context.store.deleteInactive(30 * DAY);
      } finally {
        spy.mockRestore();
      }
      const [counter] = await db()
        .collection("claude_session_counters")
        .find({})
        .toArray();
      expect(Number(counter.last_position)).toBe(2);
    });

    it.each([0, -1, 1.5, Number.NaN])(
      "rejects olderThanMs %s",
      async (value) => {
        await expect(context.store.deleteInactive(value)).rejects.toThrow(
          RangeError,
        );
      },
    );
  });
});
