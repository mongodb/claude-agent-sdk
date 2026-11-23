import type {
  SessionKey,
  SessionStore,
  SessionStoreEntry,
  SessionSummaryEntry,
} from "@anthropic-ai/claude-agent-sdk";
import {
  Long,
  MongoBulkWriteError,
  MongoClient,
  MongoServerError,
  ObjectId,
  type Collection,
  type CollectionOptions,
} from "mongodb";
import { foldSummary, toSdkSummary } from "./summary.js";
import { safeInteger as integer, type Integer } from "./numbers.js";
import { VERSION } from "./version.js";

export interface MongoDBSessionStoreOptions {
  client: MongoClient;
  dbName?: string;
  entriesCollection?: string;
  summariesCollection?: string;
  countersCollection?: string;
}

type SessionId = { project_key: string; session_id: string };
type CounterId = SessionId & { subpath: string };
type Entry = CounterId & {
  position: Integer;
  mtime: Integer;
  entry: SessionStoreEntry;
  uuid?: string;
};
type Summary = {
  _id: SessionId;
  rev: ObjectId;
  mtime: Integer;
  last_position: Integer;
  data: Record<string, unknown>;
};
type Counter = { _id: CounterId; last_position: Integer; mtime: Integer };

/** The main transcript's stored subpath, as in the Python adapter. */
const MAIN = "";
const DRIVER_NAME = "claude-sdk-sessionstore";
const SUMMARY_WRITE_ATTEMPTS = 16;
const UUID_DUPLICATE = /\bindex: key_uuid_idx dup key:/;

/**
 * How the store reads, whatever the caller's client is configured with.
 * Entries are handed to the SDK as plain JSON-compatible values, so numbers
 * must be numbers (not Int32/Double/Long objects or bigint, which
 * JSON.stringify rejects) and patterns plain strings. Python writes integers
 * above 2^31 as int64, so this matters for Python-written sessions. The
 * summary compare-and-swap and resume must see the latest writes, so reads
 * go to the primary; unlike Python, which inherits the client's setting.
 * Stored data is unchanged either way.
 */
const COLLECTION_OPTIONS: CollectionOptions = {
  readPreference: "primary",
  promoteValues: true,
  promoteLongs: true,
  useBigInt64: false,
  bsonRegExp: false,
  raw: false,
};

function requireString(label: string, value: unknown): asserts value is string {
  if (typeof value !== "string")
    throw new TypeError(`${label} must be a string`);
  if (!value) throw new RangeError(`${label} must not be empty`);
}

/**
 * Validates a key before it reaches a query filter (a non-string such as
 * `{ $ne: "" }` would act as an operator). The SDK omits `subpath` for the
 * main transcript; an explicit empty subpath is rejected.
 */
function keyParts(key: Partial<SessionKey>): CounterId {
  if (!key || typeof key !== "object") {
    throw new TypeError("key must be an object");
  }
  requireString("projectKey", key.projectKey);
  requireString("sessionId", key.sessionId);
  if (key.subpath !== undefined) requireString("subpath", key.subpath);
  return {
    project_key: key.projectKey,
    session_id: key.sessionId,
    subpath: key.subpath ?? MAIN,
  };
}

function collectionName(value: unknown): asserts value is string {
  requireString("collection name", value);
  if (
    value.includes("\0") ||
    value.includes("$") ||
    value.includes("..") ||
    value.startsWith(".") ||
    value.endsWith(".") ||
    value.startsWith("system.")
  ) {
    throw new RangeError("Invalid collection name");
  }
}

/** Appends package attribution to a caller-owned client, once. */
function attributeClient(client: MongoClient): void {
  if (typeof client.appendMetadata !== "function") {
    throw new TypeError("MongoDB driver 6.18 or later is required");
  }
  const { driverInfo, additionalDriverInfo } = client.options;
  if (
    driverInfo?.name?.split("|").includes(DRIVER_NAME) ||
    additionalDriverInfo?.some((info) => info.name === DRIVER_NAME)
  ) {
    return;
  }
  client.appendMetadata({ name: DRIVER_NAME, version: VERSION });
}

/**
 * MongoDB-backed SessionStore sharing the released Python adapter's
 * collections, fields, indexes and concurrency protocol.
 */
export class MongoDBSessionStore implements SessionStore {
  private readonly entries: Collection<Entry>;
  private readonly summaries: Collection<Summary>;
  private readonly counters: Collection<Counter>;

  constructor(options: MongoDBSessionStoreOptions) {
    if (!options?.client || typeof options.client.db !== "function") {
      throw new TypeError("A caller-owned MongoClient is required");
    }
    if (options.dbName !== undefined) {
      requireString("dbName", options.dbName);
      if (/[ .$/\\\0"]/.test(options.dbName)) {
        throw new RangeError("Invalid database name");
      }
    }
    const names = [
      options.entriesCollection ?? "claude_session_entries",
      options.summariesCollection ?? "claude_session_summaries",
      options.countersCollection ?? "claude_session_counters",
    ];
    for (const name of names) collectionName(name);
    if (new Set(names).size !== names.length) {
      throw new RangeError("Store collections must have distinct names");
    }
    const db = options.client.db(options.dbName);
    this.entries = db.collection<Entry>(names[0], COLLECTION_OPTIONS);
    this.summaries = db.collection<Summary>(names[1], COLLECTION_OPTIONS);
    this.counters = db.collection<Counter>(names[2], COLLECTION_OPTIONS);
    attributeClient(options.client);
  }

  /** Creates the indexes if absent. Idempotent; same names and options as Python's create_schema(). */
  async ensureSchema(): Promise<void> {
    await this.entries.createIndexes([
      {
        key: { project_key: 1, session_id: 1, subpath: 1, position: 1 },
        name: "key_position_idx",
        unique: true,
      },
      {
        key: { project_key: 1, session_id: 1, subpath: 1, uuid: 1 },
        name: "key_uuid_idx",
        unique: true,
        partialFilterExpression: { uuid: { $type: "string" } },
      },
      {
        key: { project_key: 1, subpath: 1, session_id: 1, mtime: -1 },
        name: "sessions_idx",
      },
    ]);
    await this.summaries.createIndex(
      { "_id.project_key": 1 },
      { name: "summaries_idx" },
    );
    await this.counters.createIndex(
      { "_id.project_key": 1, "_id.session_id": 1 },
      { name: "counters_session_idx" },
    );
  }

  async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    const parts = keyParts(key);
    if (!Array.isArray(entries))
      throw new TypeError("entries must be an array");
    if (!entries.length) return;
    const mtime = Date.now();
    // Server-side reservation orders entries across processes and clocks.
    const counter = await this.counters.findOneAndUpdate(
      { _id: parts },
      {
        $inc: { last_position: Long.fromNumber(entries.length) },
        $max: { mtime: Long.fromNumber(mtime) },
      },
      { upsert: true, returnDocument: "after", includeResultMetadata: false },
    );
    if (!counter) throw new Error("Position reservation returned no counter");
    const first = integer(counter.last_position) - entries.length + 1;
    const docs: Entry[] = entries.map((entry, index) => ({
      ...parts,
      position: Long.fromNumber(first + index),
      entry,
      mtime: Long.fromNumber(mtime),
      ...(typeof entry.uuid === "string" ? { uuid: entry.uuid } : {}),
    }));
    const allNew = await this.insertNew(docs);
    // Subagent transcripts must not contribute to the main session's summary.
    if (parts.subpath === MAIN) {
      await this.updateSummary(parts, entries, first, mtime, allNew);
    }
  }

  /**
   * Inserts `docs`, skipping any whose uuid is already stored in the same
   * transcript (SDK retries and re-imports resend entries). Unordered, so
   * entries after a duplicate are still inserted; order comes from position.
   * Returns whether nothing was skipped.
   */
  private async insertNew(docs: Entry[]): Promise<boolean> {
    try {
      await this.entries.insertMany(docs, { ordered: false });
      return true;
    } catch (error) {
      const failures =
        error instanceof MongoBulkWriteError ? [error.writeErrors].flat() : [];
      if (
        !failures.length ||
        (error as MongoBulkWriteError).result?.getWriteConcernError() ||
        !failures.every(
          (failure) =>
            failure.code === 11000 && UUID_DUPLICATE.test(failure.errmsg ?? ""),
        )
      ) {
        throw error;
      }
      return false;
    }
  }

  async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    const docs = await this.entries
      .find(keyParts(key), { projection: { _id: 0, entry: 1 } })
      .sort({ position: 1 })
      .toArray();
    return docs.length ? docs.map((doc) => doc.entry) : null;
  }

  async listSessions(
    projectKey: string,
  ): Promise<Array<{ sessionId: string; mtime: number }>> {
    requireString("projectKey", projectKey);
    // Sorting in sessions_idx order lets $group/$first read one index key per session.
    const sessions = await this.entries
      .aggregate<{ _id: string; mtime: Integer }>([
        { $match: { project_key: projectKey, subpath: MAIN } },
        { $sort: { session_id: 1, mtime: -1 } },
        { $group: { _id: "$session_id", mtime: { $first: "$mtime" } } },
      ])
      .toArray();
    return sessions.map((s) => ({
      sessionId: s._id,
      mtime: integer(s.mtime),
    }));
  }

  async listSessionSummaries(
    projectKey: string,
  ): Promise<SessionSummaryEntry[]> {
    requireString("projectKey", projectKey);
    const docs = await this.summaries
      .find(
        { "_id.project_key": projectKey },
        { projection: { mtime: 1, data: 1 } },
      )
      .toArray();
    return docs.map((doc) => ({
      sessionId: doc._id.session_id,
      mtime: integer(doc.mtime),
      data: toSdkSummary(doc.data),
    }));
  }

  async listSubkeys(
    key: Pick<SessionKey, "projectKey" | "sessionId">,
  ): Promise<string[]> {
    const { project_key, session_id } = keyParts(key);
    return this.entries.distinct("subpath", {
      project_key,
      session_id,
      subpath: { $ne: MAIN },
    });
  }

  /**
   * Deletes one subagent transcript, or the whole session (every transcript
   * and the summary) when `key` has no subpath. Counters are kept so an
   * append racing the delete cannot restart positions; deleteInactive()
   * removes them once idle.
   */
  async delete(key: SessionKey): Promise<void> {
    const parts = keyParts(key);
    if (parts.subpath !== MAIN) {
      await this.entries.deleteMany(parts);
      return;
    }
    await this.deleteSession({
      project_key: parts.project_key,
      session_id: parts.session_id,
    });
  }

  /**
   * Deletes every session, across all projects, with no append to any of
   * its transcripts for `olderThanMs`. Sessions are removed whole, never
   * truncated, along with their idle counters. Returns how many sessions
   * had entries deleted. Run on a schedule. Same semantics as Python's
   * delete_inactive(); an append landing while its session is swept can be
   * lost, as there it had been idle for the whole period.
   */
  async deleteInactive(olderThanMs: number): Promise<number> {
    if (!Number.isSafeInteger(olderThanMs) || olderThanMs <= 0) {
      throw new RangeError("olderThanMs must be a positive integer");
    }
    const cutoff = Long.fromNumber(Date.now() - olderThanMs);
    const idle = await this.counters
      .aggregate<{ _id: SessionId }>([
        {
          $group: {
            _id: {
              project_key: "$_id.project_key",
              session_id: "$_id.session_id",
            },
            mtime: { $max: "$mtime" },
          },
        },
        { $match: { mtime: { $lt: cutoff } } },
      ])
      .toArray();
    let deleted = 0;
    for (const { _id } of idle) {
      const id = { project_key: _id.project_key, session_id: _id.session_id };
      if (await this.deleteSession(id)) deleted++;
      // A counter an append touched since the cutoff is kept.
      await this.counters.deleteMany({
        "_id.project_key": id.project_key,
        "_id.session_id": id.session_id,
        mtime: { $lt: cutoff },
      });
    }
    return deleted;
  }

  /** Deletes all entries, main and subagent, then the summary. Returns entries deleted. */
  private async deleteSession(id: SessionId): Promise<number> {
    const result = await this.entries.deleteMany({
      project_key: id.project_key,
      session_id: id.session_id,
    });
    await this.summaries.deleteOne({ _id: id });
    return result.deletedCount;
  }

  /**
   * Folds a main-transcript batch into the summary with a compare-and-swap
   * on `rev`, which changes on every write, so writers in any process or
   * language cannot overwrite each other. A lost race, a gap in positions or
   * a skipped duplicate rebuilds the summary from the stored entries.
   */
  private async updateSummary(
    parts: CounterId,
    entries: SessionStoreEntry[],
    first: number,
    mtime: number,
    allNew: boolean,
  ): Promise<void> {
    const id = { project_key: parts.project_key, session_id: parts.session_id };
    for (let attempt = 0; attempt < SUMMARY_WRITE_ATTEMPTS; attempt++) {
      const previous = await this.summaries.findOne({ _id: id });
      const next = await this.nextSummary(
        id,
        previous,
        allNew && attempt === 0 ? entries : undefined,
        first,
        mtime,
      );
      if (!next) return;
      const doc: Summary = { _id: id, rev: new ObjectId(), ...next };
      if (!previous) {
        try {
          await this.summaries.insertOne(doc);
          return;
        } catch (error) {
          if (!(error instanceof MongoServerError) || error.code !== 11000) {
            throw error;
          }
          await contentionBackoff(attempt);
          continue;
        }
      }
      const result = await this.summaries.replaceOne(
        { _id: id, rev: previous.rev },
        doc,
      );
      if (result.matchedCount) return;
      await contentionBackoff(attempt);
    }
    throw new Error(
      `Summary for project_key ${JSON.stringify(id.project_key)}, ` +
        `session_id ${JSON.stringify(id.session_id)} kept changing; ` +
        `compare-and-swap exhausted ${SUMMARY_WRITE_ATTEMPTS} attempts`,
    );
  }

  /**
   * The summary fields to write, or undefined if the session has no main
   * entries left. Only a batch that directly follows the last folded
   * position is folded incrementally; refolding an old entry would roll its
   * last-wins fields back.
   */
  private async nextSummary(
    id: SessionId,
    previous: Summary | null,
    batch: SessionStoreEntry[] | undefined,
    first: number,
    mtime: number,
  ): Promise<Omit<Summary, "_id" | "rev"> | undefined> {
    const last = previous ? integer(previous.last_position) : 0;
    if (batch && last === first - 1) {
      return {
        mtime: Long.fromNumber(
          previous ? Math.max(mtime, integer(previous.mtime)) : mtime,
        ),
        last_position: Long.fromNumber(first + batch.length - 1),
        data: storedData(foldSummary(previous?.data, batch)),
      };
    }
    const stored = await this.entries
      .find(
        { ...id, subpath: MAIN },
        { projection: { _id: 0, entry: 1, position: 1, mtime: 1 } },
      )
      .sort({ position: 1 })
      .toArray();
    if (!stored.length) return undefined;
    return {
      mtime: Long.fromNumber(
        stored.reduce((max, doc) => Math.max(max, integer(doc.mtime)), 0),
      ),
      last_position: Long.fromNumber(
        integer(stored[stored.length - 1].position),
      ),
      data: storedData(
        foldSummary(
          undefined,
          stored.map((doc) => doc.entry),
        ),
      ),
    };
  }
}

/**
 * Waits a random 0 to min(2^attempt, 64) ms after losing a summary race, so
 * writers contending for one session stop retrying in lockstep. Only retry
 * timing differs from the Python adapter, which retries immediately; what is
 * stored is the same.
 */
function contentionBackoff(attempt: number): Promise<void> {
  const ms = Math.random() * Math.min(2 ** attempt, 64);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Writes created_at as int64, as Python does; a JS number would be a BSON double. */
function storedData(data: Record<string, unknown>): Record<string, unknown> {
  return typeof data.created_at === "number"
    ? { ...data, created_at: Long.fromNumber(data.created_at) }
    : data;
}
