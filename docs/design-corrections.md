# Corrections for "Design: MongoDB SessionStore adapter (TypeScript)"

Replacement text for the design document, by section, in document order. It
reflects `main` after PRs #4 and #5 and PR #6 (open). Each item gives the
current text, or where to add, and the replacement.

## Applies to (p. 2)

Replace the **MongoDB driver** row:

> Node.js driver `mongodb` `^6.18.0 || ^7.0.0` (validated: 6.18.0 and 7.9.1).
> 6.18 is the floor because `appendMetadata` first appears there.

Replace the **Runtime** row:

> Node.js 22+, ESM (also loadable with `require()` on Node.js 22.12+), `.d.ts`
> types.

Add a **Peer dependencies** row (from the p. 20 note), linking to Package shape
and dependencies:

> `@anthropic-ai/claude-agent-sdk` `^0.3.318` and `mongodb`
> `^6.18.0 || ^7.0.0`.

## Intentional differences from Python (p. 5-6)

Replace the **Summary fold** row's location: `Port in src/summary.ts` becomes
`Port in session-store/src/summary.ts`.

Add these rows:

| Area | Python | TypeScript | Effect on shared data |
| --- | --- | --- | --- |
| Package name | One package per integration (`claude-agent-sdk-mongodb-session-store`) | One shared package with a subpath (`@mongodb/claude-agent-sdk/session-store`) | None |
| Read preference | The client's | Always primary for the store's collections | None: same stored data; resume and the summary compare-and-swap always see the latest writes |
| Decoding | PyMongo returns native types | Always plain JavaScript values, whatever the client's `promoteValues`, `promoteLongs`, `useBigInt64`, `bsonRegExp` or `raw` | None: entries reach the SDK JSON-compatible |
| Recommended client timeouts | `timeoutMS` about 20 s | `serverSelectionTimeoutMS` and `socketTimeoutMS`; `timeoutMS` has no effect on driver 7 | None |

## Numbers and BSON types (p. 9-10)

Replace the **Read every integer form** bullet:

> **Read plain values.** The store opens its collections with fixed decoding
> options, so entries and summaries reach the SDK as plain numbers whatever
> the client's BSON options; an int64 written by Python never arrives as a
> `Long` or a `bigint`. `safeInteger()` still accepts `number`, `Long` and
> `bigint` for envelope fields such as positions and `mtime`.

The **Python standard** note stays as is; it is now true for entries too.

## Listing sessions (p. 11)

The pipeline rendered `$first` as mathematics. Put it in a code block:

```
$match { project_key, subpath: "" }
$sort  { session_id: 1, mtime: -1 }
$group { _id: "$session_id", mtime: { $first: "$mtime" } }
```

## Matching Python exactly (p. 14)

Optional: "about 1% of millisecond timestamps" becomes "about 1.2% of
millisecond timestamps" (measured).

## Concurrent writers and deletes (p. 15)

Replace the last sentence of **The requirement**:

> A delete must remove every transcript and the summary, and must not break
> the next session written under the same key. A batch already in flight
> when the delete runs can still land; see Consequences and trade-offs.

## Idempotency (p. 17)

Replace the last part of the third bullet, "identified by name from the error
message":

> identified by the index name in the server's error message, because the
> Node.js driver does not expose `keyPattern` on bulk write errors (Python
> checks `keyPattern`). A live test pins the message format.

Replace the **Interoperability** note:

> The index is shared, so an entry either language stored is skipped when the
> other resends its uuid, and the first payload is kept. Proven by Resends
> across languages; a TypeScript-only live test also has two clients append
> the same uuid at once.

## Retention (p. 18)

Typo: "whose newest commit, is older than the cutoff" becomes "whose newest
commit is older than the cutoff".

## Client ownership and boundary validation (p. 18)

Add to the **Handshake attribution** bullet:

> Driver 6 appends duplicate attribution, so the store checks
> `additionalDriverInfo` first; driver 7 removed that field and skips an
> identical append itself.

Add a bullet:

> **Read settings.** Read preference and decoding are fixed for the store's
> collections only (see Intentional differences); every other client setting
> is the application's.

## Package shape and dependencies (p. 19-20)

In **Peer dependencies**, replace `mongodb (^6.18.0)` with
`mongodb (^6.18.0 || ^7.0.0)`.

Add under **The choice**:

> **Build on pack.** `prepack` runs the build, so `npm pack` and `npm publish`
> never ship a stale or missing `dist/`. The export has a `default`
> condition, so `require()` works on Node.js 22.12+.

Delete the **Small edits elsewhere** notes (p. 20); they are applied in this
list.

## Verification (p. 21-22)

Replace the first sentence:

> Every live suite runs against a real MongoDB server; there is no in-process
> mock of the database. The unit suite needs no server, and the demo CLI's
> tests mock the SDK.

Replace the **Unit** row's Proves:

> Constructor and key validation, handshake attribution on driver 6 and 7,
> the collections' read settings, the fold port (Python whitespace,
> truncation, timestamps) and its 400-case corpus folded by Python SDK
> 0.2.161, stored-to-SDK renames; and package-wide checks: the export map,
> imports and `require()` by name, typechecking under nodenext, node16 and
> bundler, the exact published file list, and integration boundaries
> (`tests/package.test.ts`, `tests/boundaries.test.ts`).

Replace the **Live adapter** row's Proves:

> Contract, idempotency (including the server's duplicate-key message
> format), concurrency, failure propagation, delete, retention, int64 types,
> plain-value decoding under every client BSON option, profiler-pinned query
> plans, round trips per call, real SDK history reads and resume without a
> model.

Replace the **Python interop** command `bash session-store/tests/interop/run.sh`
with `bash session-store/interop/run.sh`, and its Proves with:

> The released Python adapter's own 144 tests, then the 15 cross-language
> cases below.

Replace the heading path `session-store/tests/interop/interop.test.ts` with
`session-store/interop/interop.test.ts`, and add a row to the cross-language
table:

| Case | Proves |
| --- | --- |
| Resends across languages | An entry Python stored is skipped when TypeScript resends its uuid, and the reverse; the first payload is kept, and the summary equals Python's fold of the stored entries |

## SDK upgrades (p. 23)

Replace the paragraph:

> The package maintainer owns SDK and driver upgrades. `npm test` checks the
> fold port against the committed Python corpus, so a port regression fails
> in CI. Every change to the supported range, including raising the `<0.4.0`
> SDK cap, also requires a local run of `bash session-store/interop/run.sh`
> and regenerating the corpus with `session-store/interop/generate-fold-corpus.ts`
> from the new Python SDK. The maintainer reviews the field mapping. A
> failure blocks the change.

## Not yet covered (p. 24)

Replace the list:

> - Replica-set failover, Atlas, network partitions and write-concern
>   timeouts against a real cluster; the primary read preference is checked
>   through the collections' settings, since a standalone server ignores it.
> - Running driver 6 and 7 on every change (validated manually so far).
> - Installing the packed package into a clean application.
> - The profiler tests on managed tiers that do not grant profiler access,
>   such as Atlas shared tiers.
> - Repeating the Python benchmarks for TypeScript.

## Conformance (p. 23)

Replace the paragraph:

> The TypeScript SDK does not export its conformance harness. Anthropic's
> 13-contract suite (`examples/session-stores/shared/conformance.ts` in
> `anthropics/claude-agent-sdk-typescript`, all rights reserved) is run
> locally only, fetched at a pinned commit by
> `session-store/interop/conformance.sh` and never committed or
> redistributed; `MongoDBSessionStore` passes all 13 contracts. We have asked
> Anthropic to export the harness, and will run it in CI once it is.
