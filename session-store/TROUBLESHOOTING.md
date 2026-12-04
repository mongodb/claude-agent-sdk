# Troubleshooting

A guide to reading what the session store reports and what to check first.
Errors from MongoDB reach your code as the driver raised them, so the driver
documentation applies to them directly.

## Where an error shows up

| How you call it                                                        | What you see                                                                                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A store method called directly (`append`, `load`, `ensureSchema`, ...) | The method rejects with the driver's error, or with `EntryTooLargeError`.                               |
| `query()` with `sessionStore`                                          | The SDK retries a failed `append()` 3 times, then emits a `mirror_error` system message and carries on. |
| `renameSession()`, `deleteSession()`                                   | The call rejects with the error.                                                                        |

To find the cause of a `mirror_error`, call `store.append()` directly with the
same key and read the error it throws.

## Connecting to MongoDB

Connect once at startup, so a wrong URI or credential is reported where you
can act on it:

```ts
const client = new MongoClient(uri);
await client.connect();
const store = new MongoDBSessionStore({ client });
await store.ensureSchema();
```

If the first `connect()` fails, the driver closes that client and later calls
report `MongoTopologyClosedError: Topology is closed`. Call `client.connect()`
again, or create a new client. A client that has connected recovers by itself
when the server comes back.

Things to check, in order:

1. The connection string: host, port or `mongodb+srv://` name.
2. The Atlas network access list contains your IP address.
3. The username, password and `authSource`.
4. The database user has `readWrite` on the session database.

## Setting up the collections

Call `ensureSchema()` once before the first `append()`. It creates the unique
`key_uuid_idx` index that lets the store skip an entry the SDK sends again
after a retry.

If a database already holds entries stored without that index, remove the
duplicate `uuid` values for each session before running `ensureSchema()`, or it
reports `E11000 ... Index build failed`.

## Common messages

| Message                                                 | Meaning                                                                                       | What to do                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mirror_error`                                          | The SDK could not store a batch after 3 attempts.                                             | Read the stream to the end, because it can arrive after `result`. Reproduce it with a direct `append()`.                                                                                                                                                                                        |
| `EntryTooLargeError`                                    | One entry is 16 MiB or more, MongoDB's document limit.                                        | Keep large tool output out of the transcript.                                                                                                                                                                                                                                                   |
| `No conversation found` on resume                       | `load()` returned `null` for that session.                                                    | Use the same `dbName`, collection names, project directory and session ID as when it was written.                                                                                                                                                                                               |
| `kept changing; compare-and-swap exhausted 16 attempts` | Many writers updated one session's summary at the same moment.                                | Make sure only one process writes to a session.                                                                                                                                                                                                                                                 |
| `Claude Code returned an error result: ...`             | The Claude Code CLI reported an error, such as a missing or invalid `ANTHROPIC_API_KEY`.      | See the Claude Agent SDK documentation.                                                                                                                                                                                                                                                         |
| `session_writes_lost`                                   | Local writes failed because the disk is full (`ENOSPC`) or its quota is exhausted (`EDQUOT`). | Free disk space or quota. If `lost` includes `"transcript"`, MongoDB may also be incomplete because mirroring follows successful local writes. Config-only loss warrants a warning, not a session-persistence failure. Drain the stream: this event arrives at CLI exit, after the last result. |

## Checking the setup

`npm run db:check` connects with `MONGODB_URI` and confirms that the server
answers.
