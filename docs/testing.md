# Testing

## Local setup

Prerequisites: Node.js 22+, the MongoDB Shell (`mongosh`), and either a
running MongoDB server or `mongod`. Docker, Python and Git are not required.

```sh
npm run setup:local   # once; idempotent
npm run test:all      # every model-free suite
```

`setup:local` installs Node dependencies, then uses
`SESSION_STORE_MONGODB_URL`, else a server on `127.0.0.1:27017`, else starts a
disposable `mongod` on `127.0.0.1:27018` with data in `tmp/mongodb` (stop it
with `npm run db:stop-local`). It writes the URL to `tmp/test.env`.

`test:all` runs, in order: typecheck, format and unit tests; the build; the
live suite; and, only with `RUN_CLAUDE_SMOKE=1` and an approved
`ANTHROPIC_API_KEY` in the environment, the paid smoke. A standalone server
is enough; nothing uses transactions or change streams. Every suite creates
uniquely named databases and drops only those.

The Python interoperability suites are optional and separate; see
[`tests/interop/README.md`](../tests/interop/README.md), local only. Nothing above installs or needs
them.

## What each suite proves

### Unit (`npm test`, no server)

- Constructor and key validation: caller-owned client is never connected or
  closed, handshake attribution is added once with the package version,
  invalid collection names and operator-shaped or empty keys are rejected
  before any I/O.
- Summary fold port: set-once and last-wins fields, Python's first-prompt
  rules (skip patterns, commands, meta, compaction, tool results), Python
  whitespace and code-point truncation, tag clearing, timestamps parsed with
  Python 3.10's formats and float truncation, and the stored-to-SDK renames.
- Demo CLI turn handling (mocked SDK).

### Live TypeScript adapter (`npm run test:live`)

| Area        | Cases                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract    | unknown key loads `null`; order kept; opaque nested entries round-trip; projects and subpaths isolated; listSubkeys; listSessions; summaries                                                    |
| Idempotency | duplicate UUID inside a batch keeps the rest of the batch and rebuilds the summary; same UUID from two clients at once is stored once; UUID-less replays kept                                   |
| Concurrency | two independent clients appending to one session keep unique positions and a correct summary; summary CAS exhaustion fails after 16 attempts                                                    |
| Failures    | position-index collisions, empty write errors, write-concern and network failures propagate; unsafe counter values are rejected, not rounded                                                    |
| Delete      | main delete cascades to subagents and the summary and keeps counters; subpath delete keeps the main transcript; orphan summary after a delete race is hidden from SDK listings                  |
| Retention   | deleteInactive removes idle sessions whole across projects, keeps sessions active in any transcript, removes counters left by delete, keeps a counter touched mid-sweep, validates its argument |
| Types       | int64 storage; Long, bigint and number reads normalised                                                                                                                                         |
| Indexes     | contiguous appends do not re-read entries; listing is a covered DISTINCT_SCAN (profiler)                                                                                                        |
| SDK         | real SDK history read and listing with fresh, stale and missing summaries; real SDK resume materialises main and subagent files without a model                                                 |
| CLI         | local and MongoDB modes start and exit without a model request                                                                                                                                  |
| Parallel    | three separate processes appending to one session at once: contiguous unique positions, each writer's order, real interleaving, correct summary and counter; twenty parallel sessions with subagents across two clients stay isolated (`concurrency.live.test.ts`) |

### Paid smoke (`RUN_CLAUDE_SMOKE=1 npm run smoke:mongodb`)

Requires an approved `ANTHROPIC_API_KEY` in the process environment. Each
query requests a USD 0.50 SDK budget.

A fresh process recalls an identifier from MongoDB, the final assistant
entry is stored, and a store with no history cannot recall it.

## Not covered

- Replica-set failover, Atlas, network partitions and write-concern timeouts
  against a real cluster.
- SDK versions other than the pinned TypeScript SDK 0.3.318 and MongoDB Node
  driver 6.18.0.
- Upstream Anthropic conformance suites (not copied; see the README).
