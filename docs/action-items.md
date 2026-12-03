# Session store action items

Local tracking list (git-ignored). Sources: the release audit (items 1-10) and
the design document review ("Tyopescript design session-store.pdf", findings
A1-A3, B1-B8, C).

Status: `todo`, `in progress`, `done (PR #n)`, `local`, `decision`.

## Code fixes, in PR order

| ID | Change | Source | PR | Status |
|---|---|---|---|---|
| A-1 | Reads return plain JavaScript values whatever the client's BSON options (`promoteValues`, `promoteLongs`, `useBigInt64`, `bsonRegExp`, `raw`) | audit 2, design A1 | A | done (PR #4, merged) |
| A-2 | Store collections read from the primary whatever the client's read preference | audit 4 | A | done (PR #4, merged) |
| A-3 | The summary compare-and-swap failure names the session | audit 8 | A | done (PR #4, merged) |
| B-1 | Run every suite on driver 7.x, then widen the peer range to `^6.18.0 \|\| ^7.0.0` | audit 1 | B | done (PR #5, merged) |
| B-2 | `prepack` builds before every pack and publish | audit 3 | B | done (PR #5, merged) |
| B-3 | `default` export condition so `require()` works on Node 22.12+; README states ESM | audit 9 | B | done (PR #5, merged) |
| C-1 | Commit a Python-generated fold corpus fixture as a unit test; generator stays local | audit 6 | C | done (PR #6, merged) |
| L-1 | Interop cases: Python stores, TypeScript resends the same uuids, and the reverse | audit 5, design A2 | local only | done (local, 2 interop cases) |
| D-1 | Keep the uuid-duplicate message match (driver exposes no `keyPattern`); add a live test pinning the server message format | audit 7 | with B | done (PR #5, merged) |
| R-1 | License (Apache-2.0) and package metadata | audit 10 | R | done (PR #7, merged) |
| R-2 | Release PR: version 0.1.0, CHANGELOG in Python's format, drop `private` | audit 10 | release | todo (at release) |
| R-3 | CI workflows | audit 10 | task 4 | todo (task 4) |
| M-1 | Manual review: drop the misleading `timeoutMS` note; keep `index.ts` in `src/` | task 5 | M | done (PR #10, merged) |

| S-1 | Comment standard (max 2 lines): no enforcement test (user decision); shorten the 17 longer blocks on `main` when their files are next touched | user standard, 2026-11-25 | ongoing | ongoing |

| K-1 | Anthropic's 13-contract SessionStore conformance suite, run locally only (fetched at pinned commit `0e9214d`, never committed; all rights reserved by Anthropic) until Anthropic exports it | user, 2026-11-25 | local only | done (13/13 pass); awaiting export |

Deferred by the user: regex to string matching (not now).

Already applied: PR #4 and PR #3 comments shortened to two lines.

## Design document corrections (the document is external; text to be provided)

| ID | Correction | Status |
|---|---|---|
| A3 | Requirement "a deleted session must stay deleted" contradicts its own trade-offs; reword | text ready in docs/design-corrections.md |
| B1 | Interop paths: `session-store/interop/run.sh` and `session-store/interop/interop.test.ts`, not `session-store/tests/interop/...` | text ready in docs/design-corrections.md |
| B2 | Apply and delete the leftover "Small edits elsewhere" notes (Peer dependencies row, Package name row, package suite) | text ready in docs/design-corrections.md |
| B3 | Verification: unit suite needs no server and mocks the SDK in demo tests; add package and boundary tests; add query plans and round trips once PR #3 merges | text ready in docs/design-corrections.md |
| B4 | Listing pipeline renders `$first` as maths; use a code block | text ready in docs/design-corrections.md |
| B5 | `src/summary.ts` should read `session-store/src/summary.ts` | text ready in docs/design-corrections.md |
| B6 | Typo: "newest commit, is older" | text ready in docs/design-corrections.md |
| B7 | "About 1%" measured as 1.2% (optional) | text ready in docs/design-corrections.md |
| B8 | "Not yet covered": driver 7 (until B-1), clean-install packaging test, profiler permission on managed tiers | text ready in docs/design-corrections.md |
| C | After PRs A-C: Intentional differences (primary reads, BSON read options, ESM loading), driver range, prepack, fold fixture in SDK upgrades | text ready in docs/design-corrections.md |

## Threat-model follow-ups (2026-11-30)

| ID | Change | Source | Status |
|---|---|---|---|
| T-6 | Port Python's `EntryTooLargeError` (branch `entry-too-large-error`, commit 185bfb3): oversized entry raises an error naming session, uuid, size; minimal change in `store.ts` + test + README + export | threat model finding 6 | in progress |
