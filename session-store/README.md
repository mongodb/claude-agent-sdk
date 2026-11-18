# MongoDB SessionStore for the Claude Agent SDK

Private TypeScript development package. Stores transcripts and resumable
subagent history using the released MongoDB Python adapter's collection layout.
The final npm name, support ranges and release configuration are not decided.
No upstream Anthropic conformance tests have been copied.

## Local setup and conversation

Use Node.js 22+ and a running MongoDB server. Docker is not required.

```sh
npm ci
npm run db:check
npm run chat
npm run chat -- --storage mongodb --prompt "Remember the identifier mongo-demo."
npm run chat -- --storage mongodb --resume SESSION_ID --prompt "What identifier did I give you?"
```

Without `--prompt`, the CLI is interactive; `/exit` ends the process. Local
storage remains the default. MongoDB mode initializes the schema once, uses
the same store on every turn, and closes the application-owned client on exit.
Each turn starts a new SDK query, resuming the previous session by ID.
The demo disables tools and filesystem settings.

`chat` and `db:check` load an optional `.env`; existing environment variables
take precedence. Defaults are `MONGODB_URI=mongodb://127.0.0.1:27017` and
`MONGODB_DB_NAME=claude`. See `.env.example`.

Real conversations require approved SDK authentication and can incur charges.
Never commit credentials or transcripts. The demo reports SDK mirror/write-loss
events as failures even when the model returned an answer.

## Library usage

Build locally with `npm run build`. The package root exports only the store
and its options, not the CLI or development-client factory.

```ts
import { MongoClient } from "mongodb";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { MongoDBSessionStore } from "./dist/index.js";

const client = new MongoClient("mongodb://127.0.0.1:27017", {
  readPreference: "primary",
  writeConcern: { w: "majority" },
  serverSelectionTimeoutMS: 10_000,
  timeoutMS: 20_000,
});
try {
  const store = new MongoDBSessionStore({ client, dbName: "claude" });
  await client.connect();
  await store.ensureSchema();
  for await (const message of query({
    prompt: "Hello",
    options: { sessionStore: store },
  })) {
    // Retain result.session_id; surface mirror_error and session_writes_lost.
    console.log(message);
  }
} finally {
  await client.close();
}
```

For retention, call `await store.deleteInactive(30 * 86_400_000)` on a
schedule; it deletes whole sessions with no append for that long.

For resume, pass `resume: savedSessionId` and the same store/project identity.
The adapter never chooses the newest session. SDK `continue` is not used by
the demo because its selection behavior differs between SDK versions.

The application owns the client, authentication, TLS, pooling, timeouts,
connection and shutdown. Construct the store before connecting to include its
handshake attribution. Collection options are `entriesCollection`,
`summariesCollection` and `countersCollection`; defaults match Python.
An omitted `dbName` uses the Node driver's URI database or `test`; use an
explicit name for interoperability.

For Atlas, change the client URI and configure database credentials, TLS and
network access. No different adapter is needed. Changing the URI does not
migrate existing local data.

## Python interoperability

One persisted representation is used by both languages:

- Python snake_case envelope fields and the same three default collections.
- Opaque transcript entries preserved without renaming nested payload fields.
- Shared position counters, UUID deduplication and revision-based summary CAS.
- Summary data at rest is exactly the Python SDK fold's output. The adapter
  folds with a direct port of it and renames fields to camelCase only for
  the TypeScript SDK. This intentionally interprets SDK-owned summary data
  rather than following the SDK's opaque-data recommendation; a generated
  corpus checks the port against the Python SDK.

See [storage layout](docs/storage-layout.md) for the exact mappings and limits.
Both SDKs scope a session ID by a directory-derived project key. The same ID
under a different project key is a different lookup. For SDK-driven cross-language
use, supply the same canonical project directory in both applications. Do not
use the TypeScript-only project-name override; non-BMP Unicode paths and
cross-platform normalization can produce different SDK keys. Explicit IDs do
not remove this project-identity requirement.

The optional, separately run [interoperability suites](interop/README.md)
exercise both actual SDKs and the unchanged Python adapter: alternating and
concurrent writes, SDK cache reads, deletes, retention and resume-file
reconstruction in both directions. The model-free suite is not a claim that a
real model has completed a cross-language resumed turn.

## Validation

```sh
npm run setup:local   # Node dependencies and MongoDB, written to tmp/test.env
npm run test:all      # check, build, live
```

None of this needs Python. See [testing](docs/testing.md) for what each suite
covers. Individual suites:

```sh
npm run check
npm run build

SESSION_STORE_MONGODB_URL=mongodb://127.0.0.1:27017 npm run test:live
```

Tests create uniquely named databases and remove only those databases.
Ordinary `npm test` skips live suites unless their environment prerequisites
are set. Explicit live commands reject missing prerequisites;
connection failures are failures, not skips.
The profiler test requires permission to profile the disposable test database
and restores its previous profiling level.

All tests here are independently authored regression tests; formal upstream
conformance is still awaiting rights-holder permission.

### Opt-in paid smoke

Securely provide an approved `ANTHROPIC_API_KEY` in the process environment.
Do not paste it into source files or command arguments. Then:

```sh
RUN_CLAUDE_SMOKE=1 \
SESSION_STORE_MONGODB_URL=mongodb://127.0.0.1:27017 \
npm run smoke:mongodb
```

The cross-language smoke (Python -> TypeScript -> Python) is part of the
optional [interoperability suites](interop/README.md).
The smoke uses separate processes, a shared test-owned cwd and fresh config
directories. It verifies the final assistant UUID is stored, records the
MongoDB load on resume, and checks that missing store history cannot recover
the identifier. No test code copies user credentials or deletes real sessions.
Each query requests a USD 0.50 SDK budget; this is not a billing guarantee.
Without the explicit flag and credential, no paid smoke is started.

## Guarantees and limits

- `ensureSchema`, `append`, `load`, `listSessions`, `listSubkeys`, `delete`,
  `listSessionSummaries` and `deleteInactive` are implemented. Unknown
  transcripts load as `null`.
- Atomic counter reservations define ordering, not multi-collection transaction
  commit order. Failed writes and duplicate UUIDs can leave position gaps.
- UUID-bearing entries are deduplicated; UUID-less titles/tags/metadata are
  appended again on replay. A duplicate UUID does not overwrite its payload.
- Summaries fold contiguous new batches; gaps/replays/contention rebuild from
  stored entries. Revision CAS is bounded at 16 attempts and failures propagate.
- There are no transactions or global session locks. Concurrent append/delete
  can leave late entries or an orphan cache, as in the Python design. The SDK
  history listing filters summaries for sessions absent from entry listings.
- SDK retries can duplicate UUID-less entries. After retry exhaustion or a
  timeout it may drop a mirrored batch while the agent continues; callers
  must observe mirror errors. Oversized entries and write-concern/network
  failures propagate rather than being mistaken for duplicate UUIDs.
- Whole-session delete retains counters and is not automatically retried.
  `deleteInactive(olderThanMs)` matches Python's `delete_inactive()`; schedule
  it yourself (cron, an Atlas scheduled trigger). Either language's sweep
  cleans the other's sessions. Never TTL individual transcript entries.
- The SDK still writes local transcripts. `persistSession: false` and file
  checkpointing are incompatible with store-backed operation. Resume can use
  SDK-owned temporary transcript files removed after shutdown; do not assume
  a MongoDB session can subsequently resume in local-only mode.
- Transcripts are sensitive and untrusted input. Project keys are namespaces,
  not authorization controls. Use application-level tenant/access controls.

Validated development pins: TypeScript SDK 0.3.318, MongoDB driver 6.18.0,
Python SDK 0.2.161, Python adapter 0.1.1 at `55cd88a`. No broader version range
is implied. Replica-set/Atlas failures, full real-agent cross-language resume,
retention, clean-consumer packaging, CI and publication are later gates.
