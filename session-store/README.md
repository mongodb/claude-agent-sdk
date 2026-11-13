# TypeScript MongoDB session store development baseline

This workspace currently runs real Claude Agent SDK conversations using the
SDK's **local transcript storage**. The MongoDB session-store adapter is not
implemented yet. No Anthropic conformance tests have been copied.

## Run

Use Node.js 22 or later. Dependencies are pinned in `package-lock.json`.

```sh
npm ci
npm run chat
```

Enter messages to have a multi-turn conversation. Each turn prints its session
ID. Enter `/exit` to end the process.

Resume from another process, from this same workspace:

```sh
npm run chat -- --resume YOUR_SESSION_ID
```

Or run individual turns:

```sh
npm run chat -- --prompt "Remember the identifier mongo-session-demo."
npm run chat -- --resume YOUR_SESSION_ID --prompt "What identifier did I ask you to remember?"
```

Real conversations require working SDK authentication and may incur usage
charges. The SDK uses its supported authentication configuration; this workspace
does not read or copy credentials. If authentication fails, configure an
approved Anthropic API/provider credential or supported local login. Never
commit credentials. Session transcripts can contain sensitive conversation data.

The demo disables tools and filesystem settings for a conversation-only baseline.
The SDK uses its default model. Each turn starts a new SDK query, resuming the
previous session after the first turn. It does not keep an agent process alive
between turns. Default local transcripts live under `~/.claude/projects/`, unless
`CLAUDE_CONFIG_DIR` is configured.

## Development checks

```sh
npm run check
```

Unit tests mock SDK messages and make no model requests. Actual conversation
and fresh-process resume must also be checked using the commands above.

## MongoDB prerequisite

MongoDB is installed natively on this machine; Docker is not required.

```sh
brew services start mongodb-community@8.0
mongosh mongodb://127.0.0.1:27017 --quiet --eval 'db.adminCommand({ping: 1})'
```

The Node MongoDB driver is installed for adapter development. No application
collections are created by this baseline, and no MongoDB connection is used by
the chat yet.

Check the application-owned development client:

```sh
npm run db:check
```

This defaults to `mongodb://127.0.0.1:27017` and database `claude`. It only pings;
it does not create collections or implement session storage. For overrides,
copy `.env.example` to `.env` and edit it, or set environment variables:

```sh
MONGODB_URI='mongodb://127.0.0.1:27017' MONGODB_DB_NAME=claude npm run db:check
```

`db:check` loads an optional `.env`; existing environment variables take
precedence. Never commit a real connection URI containing credentials.

`src/mongodb-client.ts` belongs to the demo/application, not the future adapter.
It creates a client with primary reads, majority writes, a 10-second server
selection timeout and a 20-second operation timeout, matching the Python
reference's recommended configuration. The application must connect and close
its client; the adapter must not close a caller-owned client.
The driver is pinned to 6.18.0, the scope's minimum for `appendMetadata`.
Driver 7.8.0 was initially installed but ignored `timeoutMS`; expanding the
supported driver range requires checking its timeout and metadata behavior.

For Atlas, supply the cluster's `mongodb+srv://` URI and the intended database
using the same variables. Configure a dedicated database user, TLS, and network
access for the application. No separate cloud adapter is needed. The future chat
integration must explicitly load the same configuration and pass this client
to the store; the chat does not yet consume these variables.

Local standalone MongoDB is sufficient for basic development, but it does not
exercise replica-set elections, retryable writes or cloud network behavior.
Validate those deployment-specific cases on a replica set/Atlas before release.
Moving to Atlas changes the connection, not the existing data: local sessions
must be migrated separately if they are to remain resumable there.

## Target feature and acceptance

Implement a reusable TypeScript `SessionStore` and integrate it through the
SDK's `options.sessionStore`. The installed SDK API is alpha. It mirrors
transcripts to the external store **and still writes a local copy**;
`persistSession: false` is incompatible with mirroring.

The local `Claude Agent SDK SessionStorage Adapter – Scope.docx` export includes
both Scope and Design sections. Scope explicitly requires a caller-supplied
client and excludes client creation, a second pool, and `close()` responsibility
from the package. Its TypeScript example passes `{ client, dbName }` and calls
`ensureSchema()` before starting the SDK. The current Python implementation
follows the same caller-owned-client model and provides collection overrides.

Agree the shared storage layout before creating collections. Some scope text is
older than its Design section and the current Python implementation: references
to per-session locks and per-entry TTL do not reflect the current CAS summaries
and whole-session retention design. Do not port those older statements blindly.
Include ordered transcript entries, isolation by
project/session/subpath, indexes, deduplication, summaries and maintenance
behavior required by that scope.

The key end-to-end test is: process A writes a conversation through the MongoDB
adapter, exits, and process B resumes the same session using the same store and
project identity but an empty local transcript location. This must prove history
was loaded from MongoDB rather than accidentally reused from disk. Do not point
either process at an untrusted transcript store.

Before calling the feature complete, also verify the applicable conformance
contracts, adapter-specific ordering/concurrency/error cases, and a packaged
consumer install. Cross-language resume requires an agreed compatible layout
and its own test; it is not implied by two adapters using the same database.
