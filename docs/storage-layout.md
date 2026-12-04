# Canonical storage and SDK compatibility

Reference: MongoDB Python adapter 0.1.1, commit
`55cd88ae94ca89608d263fdbde6aabdd8c064a0f`; Python SDK 0.2.161 and TypeScript
SDK 0.3.318. The TypeScript package writes one Python-compatible representation,
not parallel language-specific collections.

## Collections

| Collection                 | Fields                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `claude_session_entries`   | `_id`, `project_key`, `session_id`, `subpath`, `position`, optional string `uuid`, opaque `entry`, `mtime` |
| `claude_session_summaries` | `_id: {project_key, session_id}`, `rev: ObjectId`, `mtime`, `last_position`, canonical `data`              |
| `claude_session_counters`  | `_id: {project_key, session_id, subpath}`, `last_position`, `mtime`                                        |

Embedded ID field order is significant and matches Python. The main subpath
is stored as `""`; an SDK key omits `subpath`. An explicit empty/null subpath
is rejected at the TypeScript public boundary. The Python helper is more
permissive, but genuine SDK-generated keys do not use that empty form.

Storage timestamps and positions are BSON int64 in TypeScript writes.
Python's small integers may be int32; both forms are supported, along with
driver `Long`/bigint read options. SDK-facing numbers must be safe JavaScript
integers; overflow fails explicitly. Summary `created_at` is also stored as
int64 and normalized to a number at the SDK boundary.

`entry` is never recursively renamed or folded into a replacement transcript.
Fields such as `parentUuid`, `sessionId`, `isSidechain` and nested messages
remain exactly as the CLI recorded them, including when written by Python.
Synthetic `agent_metadata` entries retain their original payload.

## Indexes

| Collection/index                  | Keys and constraints                                                   |
| --------------------------------- | ---------------------------------------------------------------------- |
| entries / `key_position_idx`      | unique `(project_key, session_id, subpath, position)`                  |
| entries / `key_uuid_idx`          | unique `(project_key, session_id, subpath, uuid)`, partial string UUID |
| entries / `sessions_idx`          | `(project_key, subpath, session_id, mtime DESC)`                       |
| summaries / `summaries_idx`       | `(_id.project_key)`                                                    |
| counters / `counters_session_idx` | `(_id.project_key, _id.session_id)`                                    |

No TTL indexes, layout-version documents or migrations are introduced.

## Summary boundary

| Stored Python name    | TypeScript SDK name |
| --------------------- | ------------------- |
| `is_sidechain`        | `isSidechain`       |
| `created_at`          | `createdAt`         |
| `first_prompt`        | `firstPrompt`       |
| `first_prompt_locked` | `firstPromptLocked` |
| `command_fallback`    | `commandFallback`   |
| `custom_title`        | `customTitle`       |
| `ai_title`            | `aiTitle`           |
| `last_prompt`         | `lastPrompt`        |
| `summary_hint`        | `summaryHint`       |
| `git_branch`          | `gitBranch`         |

`cwd`, `tag` and unknown keys pass through unchanged on reads.

Summary `data` at rest is exactly what the released Python adapter writes:
the output of Python SDK 0.2.161 `fold_session_summary`. The TypeScript
adapter folds with a direct port of that function (`src/summary.ts`), not
with the TypeScript SDK's `foldSessionSummary`, and renames the known fields
to camelCase only when returning `listSessionSummaries()`. The port
reproduces Python's set-once and last-wins fields, first-prompt rules,
`str.strip()` whitespace, code-point truncation, and `created_at` parsing,
including Python 3.10's accepted ISO formats and its float truncation (about
1% of millisecond timestamps come out 1 ms lower than `Date.parse`). A
400-case generated corpus in the interoperability suite checks the port
against the Python SDK. TypeScript-only behaviour such as relocated-cwd
handling is intentionally not adopted.

Incremental folding requires a wholly new contiguous batch. Otherwise the
adapter rebuilds in position order. A fresh ObjectId revision protects each
summary replacement with compare-and-swap; lost races re-read/rebuild and
exhaustion after 16 attempts propagates. This works with the unchanged
Python writer using the same revision protocol.

Missing/stale summaries can fall back to transcript reads in both SDKs.
Fresh foreign-format summaries cannot safely rely on that fallback: their
missing expected metadata can cause the SDK to omit the session. Both
languages therefore maintain the one shared cache in the Python format.

## Append and failures

The shared counter reserves positions with `$inc` and `$max` storage mtime.
Entries are inserted with one unordered `insertMany`, as in Python: an entry
whose UUID is already stored in the same transcript is rejected by
`key_uuid_idx` and skipped, and the rest of the batch is still inserted.
Only duplicate-key errors on that index are ignored. Any other write error,
a write-concern error or a network failure propagates. A skipped duplicate
or a position gap makes the summary rebuild.

This is not a transaction: interrupted writes can leave entries ahead of their
summary, and append/delete races have the same limits as the Python design.
Main delete removes entries/subagents and the summary, but retains counters.
Subpath delete does not delete the main transcript or its summary.

## Retention

`deleteInactive(olderThanMs)` is `delete_inactive()`: it groups the counters
by session, and deletes every session (all transcripts and the summary)
whose newest append is older than the cutoff, across all projects, then the
counters not touched since the cutoff. Either language's sweep cleans up
sessions written by the other. As in Python, an append that lands while its
session is being swept can be lost; the session had been idle for the whole
period. Never TTL individual entries: that truncates live sessions.

## Project identity and compatibility boundary

Session lookup is `(project_key, session_id, subpath)`, not a global ID scan.
Explicit resume avoids the SDKs' differing newest-session selection behavior
but does not bypass the project namespace.

Use the same canonical cwd for SDK-driven interoperability. Differences in
absolute paths, TypeScript-only project-name overrides, non-BMP Unicode
sanitization and non-macOS Unicode normalization cannot be recovered from an
already-sanitized project key by a database adapter.

History-reader algorithms also differ across the pinned SDKs (for example
newer compaction-chain handling). Preserve all entries; do not rewrite their
relationships to compensate inside storage. The compatibility work aligns
the adapter protocol and known summary semantics, not all native engine
features. Real-model replay is a separate acceptance gate from model-free
transcript reconstruction.
