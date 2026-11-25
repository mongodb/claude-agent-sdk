# @mongodb/claude-agent-sdk

MongoDB integrations for the Claude Agent SDK. Each integration is a subpath
of one package; the first is the session store:

```ts
import { MongoDBSessionStore } from "@mongodb/claude-agent-sdk/session-store";
```

`@mongodb/claude-agent-sdk/session-store` stores transcripts and resumable
subagent history using the released MongoDB Python adapter's collection
layout. The package is not published yet; release configuration is not
decided. No upstream Anthropic conformance tests have been copied.

## Repository layout

One package, `@mongodb/claude-agent-sdk`. Each integration is a top-level
folder, published as a subpath export, that keeps everything for it together:

```
package.json, tsconfig*.json   one package and its build
scripts/                       shared local MongoDB setup
tests/                         package-wide checks only
session-store/                 @mongodb/claude-agent-sdk/session-store
  src/                         the library (published)
  tests/                       unit, live and smoke tests, fixtures, helpers
  examples/                    the demo CLI (not published)
```

Package-wide tests check that every integration folder (one with
`src/index.ts`) is exported, imports by name and is published with nothing
else, and that an integration's `src/` imports only its own code, Node
built-ins and peer dependencies, never another integration's internals.
Code shared between integrations would go in a non-exported `shared/src/`.

To add an integration, create `<name>/src/index.ts` and `<name>/tests/`, then
add `"./<name>"` to `exports` in `package.json`; the package tests report
anything missing. Typechecking, the build and test discovery need no changes:
`*.live.test.ts` run in `npm run test:live` and `*.smoke.test.ts` in
`npm run smoke:mongodb`. Give an integration's own peer dependencies
`peerDependenciesMeta` `optional: true` so other integrations' users need not
install them.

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

`mongodb` (6.18 or later, including 7.x) and `@anthropic-ai/claude-agent-sdk`
(0.3.318 or later 0.3.x) are peer dependencies: the store uses your
application's copies, so the client you pass in and the store share one
driver. The package is ESM; it can also be loaded with `require()` on Node.js
22.12 or later. The subpath exports only the store and its options, not the
CLI or development-client factory; the bare package name exports nothing.

The example bounds waiting with `serverSelectionTimeoutMS` and
`socketTimeoutMS`, which behave the same on driver 6 and 7: an unreachable
server or a stalled connection fails the call instead of hanging until the
SDK's 60-second limit on each `append()`. `socketTimeoutMS` limits how long
one command may wait for a reply, not a call's total time; an `append()`
sends at least four commands, and more under contention. The driver's
`timeoutMS` is not used: it is deprecated in driver 7 and has no effect there.

```ts
import { MongoClient } from "mongodb";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { MongoDBSessionStore } from "@mongodb/claude-agent-sdk/session-store";

const client = new MongoClient("mongodb://127.0.0.1:27017", {
  readPreference: "primary",
  writeConcern: { w: "majority" },
  serverSelectionTimeoutMS: 10_000,
  socketTimeoutMS: 20_000,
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
handshake attribution. Two client settings are overridden for the store's own
collections only: reads always go to the primary, so resume and the summary
compare-and-swap see the latest writes, and documents are always decoded as
plain JavaScript values (numbers, not `Int32`/`Long` objects or `bigint`), so
entries passed to the SDK stay JSON-compatible whatever `promoteValues`,
`promoteLongs`, `useBigInt64`, `bsonRegExp` or `raw` the client uses. The
Python adapter inherits the client's read preference; stored data is the same. Collection options are `entriesCollection`,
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
  rather than following the SDK's opaque-data recommendation. `npm test`
  checks the port against 400 generated cases folded by Python SDK 0.2.161
  (`session-store/tests/fixtures/fold-corpus.expected.json`), with no Python
  needed.

Both SDKs scope a session ID by a directory-derived project key. The same ID
under a different project key is a different lookup. For SDK-driven cross-language
use, supply the same canonical project directory in both applications. Do not
use the TypeScript-only project-name override; non-BMP Unicode paths and
cross-platform normalization can produce different SDK keys. Explicit IDs do
not remove this project-identity requirement.

Cross-language behaviour against the released Python adapter is tested
separately and those suites are not part of this repository yet.

## Validation

```sh
npm run setup:local   # Node dependencies and MongoDB, written to tmp/test.env
npm run test:all      # check, build, live
```

None of this needs Python. Individual suites:

```sh
npm run check
npm run build

SESSION_STORE_MONGODB_URL=mongodb://127.0.0.1:27017 npm run test:live
```

`test:live` includes the parallel-session suite: three separate Node
processes appending to one session at once keep unique, contiguous positions,
each writer's order and a correct summary; twenty sessions with subagents
written in parallel through two clients stay isolated.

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
  stored entries. Revision CAS is bounded at 16 attempts with a short random
  backoff between them (Python retries immediately; stored data is the same),
  and failures propagate.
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

Validated development pins: TypeScript SDK 0.3.318, MongoDB driver 6.18.0
(also validated on 7.9.1), Python SDK 0.2.161, Python adapter 0.1.1 at
`55cd88a`. The peer ranges admit later minor and patch releases, but only
these versions are tested. `npm test`
checks the package's import path, types and published file list from inside
the repository. Replica-set/Atlas failures, full real-agent cross-language
resume, installing the packed tarball into a clean application, CI and
publication are later gates.

## License

Apache License 2.0; see [LICENSE](LICENSE).
