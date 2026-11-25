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

const client = new MongoClient(process.env.MONGODB_URI!, {
  readPreference: "primary",
  writeConcern: { w: "majority" },
  serverSelectionTimeoutMS: 10_000,
  socketTimeoutMS: 20_000,
});
const store = new MongoDBSessionStore({ client, dbName: "claude" });
await client.connect();
await store.ensureSchema(); // idempotent; creates the indexes

for await (const message of query({
  prompt: "Hello",
  options: { sessionStore: store },
})) {
  // Keep the result's session_id to resume later. Treat mirror_error and
  // session_writes_lost messages as failures.
}
```

To resume, pass `resume: sessionId` with the same store and the same project
directory. The store looks sessions up by ID and never selects the most
recent one. Construct the store before connecting the client so that the
first handshake carries its attribution.

| Method                                                                            | Purpose                                                   |
| --------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `ensureSchema()`                                                                  | Creates the collections' indexes if absent                |
| `append`, `load`, `listSessions`, `listSessionSummaries`, `listSubkeys`, `delete` | The SDK's `SessionStore` contract; called by the SDK      |
| `deleteInactive(olderThanMs)`                                                     | Deletes every session with no append for the given period |

## Client configuration

The application owns the `MongoClient`: its URI, authentication, TLS,
connection pool, timeouts and lifecycle. The store never connects or closes
it. Atlas needs only an Atlas connection string, with credentials, TLS and
network access configured as usual. Changing the URI does not migrate
existing data.

The example above shows the recommended settings:

- **Primary reads and majority writes**, so that a resumed session reads the
  latest entries and an acknowledged append survives a failover.
- **`serverSelectionTimeoutMS` and `socketTimeoutMS`**, so that an unreachable
  server or a stalled connection fails the call instead of running into the
  SDK's 60-second limit on each `append()`. `socketTimeoutMS` bounds each
  command's wait, not a call's total time; an `append()` sends at least four
  commands. These settings behave the same on driver 6 and 7. The driver's
  `timeoutMS` has no effect on driver 7 and is not recommended.

For its own collections only, the store always reads from the primary and
always decodes documents as plain JavaScript values, whatever the client's
read preference or BSON options (`promoteValues`, `promoteLongs`,
`useBigInt64`, `bsonRegExp`, `raw`). Entries therefore reach the SDK
unchanged and JSON-compatible.

| Option                                                           | Default                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `dbName`                                                         | The database in the connection string, otherwise `test`; set it explicitly      |
| `entriesCollection`, `summariesCollection`, `countersCollection` | `claude_session_entries`, `claude_session_summaries`, `claude_session_counters` |

## Retention

Nothing expires automatically. Schedule `deleteInactive`, for example from
cron or an Atlas scheduled trigger:

```ts
await store.deleteInactive(30 * 86_400_000); // sessions idle for 30 days
```

It removes whole sessions, all transcripts and the summary, and returns how
many it deleted. It spans every project in the database, so run it from a
privileged maintenance job. Do not expire individual entries with a TTL
index; that would truncate live sessions.

## Behaviour and limits

- **Ordering.** Each transcript's entries are ordered by positions reserved
  atomically on the server, not by client clocks. Failed writes and skipped
  duplicates can leave harmless gaps.
- **Retries.** Entries that carry a `uuid` are stored once per transcript; a
  resent entry keeps its original payload. Entries without a `uuid`, such as
  titles and tags, are stored again if the SDK resends them. Other write,
  write-concern and network errors are raised, never treated as duplicates.
- **Summaries.** A per-session summary is maintained on each append, so that
  listing sessions does not reload every transcript. Concurrent writers, in any process,
  update it with an optimistic concurrency check; after 16 lost attempts the
  append fails and the SDK retries it.
- **Deletes.** `delete` removes one subagent transcript, or the whole session
  when no subpath is given. There are no transactions: an append already in
  flight can still land after a delete, and the SDK hides a summary whose
  session has no entries.
- **Local transcripts.** The SDK still writes local transcript files.
  `persistSession: false` and file checkpointing are not compatible with a
  session store.
- **Security.** Transcripts contain everything the agent saw, including tool
  output, and are untrusted input when resumed. Connect with TLS and a
  least-privilege user, and derive project keys and session IDs from an
  authenticated identity: project keys are namespaces, not access control.

## Compatibility with the Python adapter

The store uses the same collections, document layout and concurrency
protocol as the released
[Python adapter](https://github.com/mongodb-developer/claude-agent-sdk-mongodb-session-store),
so a session written by either can be listed, resumed, extended and deleted
by the other. Both SDKs scope sessions by a key derived from the project
directory, so both applications must run from the same canonical directory
on the same operating system family, with an explicit `dbName`.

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
