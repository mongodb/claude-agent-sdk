# Session store

`@mongodb/claude-agent-sdk/session-store` provides `MongoDBSessionStore`, a
[SessionStore](https://code.claude.com/docs/en/agent-sdk/session-storage) for
the Claude Agent SDK. It mirrors each session's transcript, including subagent
transcripts, to MongoDB so that a session can be listed, resumed or deleted
from any host.

## Usage

```ts
import { MongoClient } from "mongodb";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { MongoDBSessionStore } from "@mongodb/claude-agent-sdk/session-store";

// Production URIs must use TLS and authentication; Atlas (mongodb+srv://) does by default.
const client = new MongoClient(process.env.MONGODB_URI!, {
  readPreference: "primary",
  writeConcern: { w: "majority" },
  serverSelectionTimeoutMS: 10_000,
  socketTimeoutMS: 20_000,
});
const store = new MongoDBSessionStore({ client, dbName: "claude" });
await client.connect();
await store.ensureSchema(); // required before the first append; idempotent

for await (const message of query({
  prompt: "Hello",
  options: { sessionStore: store },
})) {
  // Keep the result's session_id to resume later. Drain the stream, even after result.
  // Treat mirror_error and session_writes_lost with lost.includes("transcript")
  // as persistence failures; warn for configuration-only loss.
}
```

To resume, pass `resume: sessionId` with the same store and the same project
directory. The store looks sessions up by ID and never selects the most
recent one. Construct the store before connecting the client so that the
first handshake carries its attribution. Call `ensureSchema()` before the
first append: it creates the unique `key_uuid_idx` index that keeps a retried
entry from being stored twice. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
for how errors surface and what to check first.

| Method                                                                            | Purpose                                                   |
| --------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `ensureSchema()`                                                                  | Creates the collections' indexes if absent                |
| `append`, `load`, `listSessions`, `listSessionSummaries`, `listSubkeys`, `delete` | The SDK's `SessionStore` contract; called by the SDK      |
| `deleteInactive(olderThanMs)`                                                     | Deletes every session with no append for the given period |

| Option                                                           | Default                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `dbName`                                                         | The database in the connection string, otherwise `test`; set it explicitly      |
| `entriesCollection`, `summariesCollection`, `countersCollection` | `claude_session_entries`, `claude_session_summaries`, `claude_session_counters` |

## Client configuration

The application owns the `MongoClient`; the store never connects or closes
it. Any connection string works, including Atlas (`mongodb+srv://`).
Recommended settings, as in the example:

| Setting                    | Value               | Why                                                                    |
| -------------------------- | ------------------- | ---------------------------------------------------------------------- |
| `readPreference`           | `"primary"`         | A resumed session reads the latest entries                             |
| `writeConcern`             | `{ w: "majority" }` | An acknowledged append survives a failover                             |
| `serverSelectionTimeoutMS` | `10_000`            | An unreachable server fails the call quickly                           |
| `socketTimeoutMS`          | `20_000`            | A stalled connection fails before the SDK's 60-second `append()` limit |

Writes need the primary, so appends fail during an election. The SDK retries
a failed `append()`, then drops the batch and the run continues: watch for
`mirror_error` messages. `load()` fails once the
SDK's load timeout passes. `delete` and `deleteInactive` use `deleteMany`,
which is not retryable, so a failover can stop them partway; run them again
to finish.

For its own collections, the store always reads from the primary and returns
plain JavaScript values, whatever the client's read preference or BSON
options.

## Retention

Nothing expires automatically. Schedule `deleteInactive`, for example from
cron or an Atlas scheduled trigger:

```ts
await store.deleteInactive(30 * 86_400_000); // sessions idle for 30 days
```

It removes whole sessions, all transcripts and the summary, and returns how
many it deleted. It spans every project in the database, so run it from a
dedicated maintenance job with its own database user, never from code acting
for one tenant. It reads only the counters collection (one small document per
transcript), not the entries, and compares timestamps written by application
hosts, so clock skew shifts the cutoff by the skew; use periods of days. Do
not expire individual entries with a TTL index; that would truncate live
sessions.

## Behaviour and limits

- **Ordering.** Each transcript's entries are ordered by positions reserved
  atomically on the server, not by client clocks. Failed writes and skipped
  duplicates can leave harmless gaps.
- **Retries.** Entries that carry a `uuid` are stored once per transcript; a
  resent entry keeps its original payload. Entries without a `uuid`, such as
  titles and tags, are stored again if the SDK resends them. Other write,
  write-concern and network errors are raised, never treated as duplicates.
- **Entry size.** An entry of 16 MiB or more, MongoDB's document limit, can never be
  stored, so retrying cannot help. `append()` throws `EntryTooLargeError`
  (a `MongoInvalidArgumentError`) naming the session, the entry's `uuid` and
  its size, and the SDK reports `mirror_error`. Nothing
  from that batch is stored, and the entry is never truncated.
- **Summaries.** A per-session summary is maintained on each append, so that
  listing sessions does not reload every transcript. Concurrent writers, in any process,
  update it with an optimistic concurrency check; after 16 lost attempts the
  append fails and the SDK retries it.
- **Deletes.** `delete` removes one subagent transcript, or the whole session
  when no subpath is given. There are no transactions: an append already in
  flight can still land after a delete, and the SDK hides a summary whose
  session has no entries.
- **Unbounded reads.** `load()` returns a whole transcript, and `append()`
  rebuilds the summary from the whole main transcript after a lost race or a
  duplicate. Very large sessions under heavy write contention make a single
  append expensive; `deleteInactive` keeps the data set bounded.
- **Local transcripts.** The SDK still writes local transcript files.
  `persistSession: false` and file checkpointing are not compatible with a
  session store. Mirroring follows successful local writes. If the local
  disk is full (`ENOSPC`) or its quota is exhausted (`EDQUOT`), the CLI can emit
  `session_writes_lost` at exit, after the last result. Drain the stream to
  receive it. When `lost` includes `"transcript"`, the sessions listed in
  `transcript_session_ids` may also be incomplete in MongoDB; entries already
  stored there remain intact. If `lost` contains only `"global_config"`,
  changes to `~/.claude.json` were not saved, but no transcript loss was
  reported. This is separate from MongoDB append failures (`mirror_error`).

## Security

**Transcripts are sensitive.** Every entry is stored verbatim: prompts,
replies, tool inputs and tool results, which can include file contents,
command output and credentials. The summary's `data` holds a digest of the
same material. Treat the three collections as a store of user conversations:

- Connect with TLS and authentication, configured on the `MongoClient` you
  pass in. The store never reads credentials itself.
- Give the application a dedicated database user with the `readWrite` role on
  this one database. `ensureSchema()` needs `createIndex`, which `readWrite`
  includes; if your user lacks it, run `ensureSchema()` once as an admin.
- Turn on encryption at rest. If plaintext transcripts must never reach the
  server, use [Client-Side Field Level Encryption with randomized encryption](https://www.mongodb.com/docs/manual/core/csfle/fundamentals/encryption-algorithms/)
  on the whole `entry` and `data` objects. The store never queries inside
  them. Keep identifiers and indexed metadata unencrypted.
- Project keys and session IDs are namespaces, not access control. The SDK's
  `SessionStore` interface carries no caller identity, so the store cannot
  tell who is asking and does not authenticate callers or sign entries.
  Anyone who can call the store, or read the collections, can read any
  session. Derive both keys from an authenticated identity, never from
  untrusted input. For hard isolation between tenants, give each tenant its
  own database and database user, or encrypt with a separate CSFLE data key
  per tenant.
- Write access to these collections controls what a resumed session believes.
  Never resume from a database that untrusted parties can write to.

Keys are validated before every query: a non-string such as `{ $ne: "" }`
throws `TypeError` and an empty `projectKey` or `sessionId` throws
`RangeError`, before any I/O.

## Compatibility with the Python adapter

Both packages read and write the same collections and documents, so a
session can be shared between a TypeScript and a Python application.

|                  | This package                                            | [Python adapter](https://github.com/mongodb-developer/claude-agent-sdk-mongodb-session-store) |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Package          | `@mongodb/claude-agent-sdk/session-store`               | `claude-agent-sdk-mongodb-session-store`                                                      |
| Claude Agent SDK | `@anthropic-ai/claude-agent-sdk` 0.3.318 or later 0.3.x | `claude-agent-sdk` 0.1.66 or later                                                            |
| MongoDB driver   | `mongodb` 6.18 or later, including 7.x                  | `pymongo` 4.14 or later                                                                       |
| Runtime          | Node.js 22 or later                                     | Python 3.10 or later                                                                          |
| Validated with   | SDK 0.3.318, driver 6.18.0 and 7.9.1                    | Adapter 0.1.1, SDK 0.2.161, pymongo 4.18.2                                                    |

| Operation                         | TypeScript, on a Python session | Python, on a TypeScript session |
| --------------------------------- | ------------------------------- | ------------------------------- |
| Resume, including subagents       | Supported                       | Supported                       |
| List, with title and first prompt | Supported                       | Supported                       |
| Append, also concurrently         | Supported                       | Supported                       |
| Resend entries without duplicates | Supported                       | Supported                       |
| Delete and retention sweep        | Supported                       | Supported                       |

Both applications must use the same database name and run from the same
project directory on the same operating system family, because both SDKs
derive the session's project key from that directory.

## Demo

`examples/` contains a command-line conversation that can store its session
locally or in MongoDB:

```sh
npm run db:check                                   # verify the MongoDB connection
npm run chat -- --storage mongodb --prompt "Remember the identifier mongo-demo."
npm run chat -- --storage mongodb --resume SESSION_ID --prompt "What identifier did I give you?"
```

It reads `MONGODB_URI` and `MONGODB_DB_NAME` (defaults
`mongodb://127.0.0.1:27017` and `claude`) from the environment or an optional
`.env` file; see `.env.example` in the repository root. Without `--prompt` it is interactive, and
`/exit` ends it. Conversations use the SDK's configured authentication and
may incur charges.

## Tests

`npm run test:all` from the repository root runs everything below except the
paid smoke test.

| Suite                                                                               | Command                                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Unit, including the summary fold checked against 400 cases folded by the Python SDK | `npm test`                                                               |
| Live: contract, concurrency, failures, retention, query plans and round trips       | `SESSION_STORE_MONGODB_URL=mongodb://127.0.0.1:27017 npm run test:live`  |
| Paid smoke: a real resumed conversation                                             | `RUN_CLAUDE_SMOKE=1 SESSION_STORE_MONGODB_URL=... npm run smoke:mongodb` |

Live tests create uniquely named databases and drop only those. The query
plan tests need permission to run the profiler on them. The paid smoke test
runs only with `RUN_CLAUDE_SMOKE=1` and an approved `ANTHROPIC_API_KEY` in the
environment; each query requests a USD 0.50 budget.

Validated with Claude Agent SDK 0.3.318 and MongoDB Node.js driver 6.18.0 and
7.9.1, against MongoDB 8.0.
