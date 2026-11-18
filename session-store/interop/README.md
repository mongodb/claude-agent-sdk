# Python interoperability (optional)

Checks the TypeScript adapter against the released MongoDB Python adapter on
one MongoDB server. This folder is not part of the TypeScript package. The
package's own scripts (`npm test`, `npm run test:live`, `npm run test:all`,
`npm run build`) never collect, typecheck or install anything here, and it is
not published.

## Run

Prerequisites, on top of the package's own (`npm run setup:local`): Git,
[uv](https://docs.astral.sh/uv/) and `mongosh`.

```sh
npm run setup:local      # Node dependencies and MongoDB, if not done already
bash interop/setup.sh    # once; idempotent
bash interop/run.sh      # every model-free interoperability suite
```

`setup.sh` writes `interop/.local/test.env` (no secrets). Everything it
creates stays in `interop/.local/`, which git ignores; delete that folder to
remove it all.

| Need                    | Taken from, in order                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MongoDB                 | `SESSION_STORE_MONGODB_URL`; the URL in `tmp/test.env` from `npm run setup:local`                                                                                                                                        |
| Released Python adapter | `SESSION_STORE_PYTHON_REFERENCE` (an existing checkout at the pinned commit with a `.venv`, never modified); otherwise a clone in `interop/.local/python-reference`, synced with `uv` (runtime packages and pytest only) |

Pinned versions: Python adapter `55cd88a` (0.1.1) with Python SDK 0.2.161,
TypeScript SDK 0.3.318.

`run.sh` runs, in order: a typecheck of this folder; the released Python
adapter's own test suite against the same server; the cross-language suite;
and, only with `RUN_CLAUDE_SMOKE=1` and an approved `ANTHROPIC_API_KEY` in the
environment, the paid cross-language smoke. Missing settings fail the run
rather than skipping tests.

## What each suite proves

### Python adapter's own suite

The unchanged released package's 144 tests, run against the same server,
confirm the standard itself is green in this environment.

### Cross-language (`interop.test.ts`)

| Case                              | Proves                                                                                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python creates the schema first   | TypeScript `ensureSchema()` accepts Python's indexes; TypeScript reads Python entries and updates Python's summary                                    |
| Fold corpus (400 generated cases) | TypeScript's fold equals Python SDK `fold_session_summary`, incrementally and in one pass, byte for byte                                              |
| First-prompt edge cases           | a TypeScript-written summary equals Python's own fold of the stored entries                                                                           |
| Alternating appends               | one canonical cache and counter; Python-written summary read correctly by the TypeScript SDK and the reverse                                          |
| Concurrent appends                | Python and TypeScript writing one session at the same time keep unique positions, each writer's order and a valid summary                             |
| Cross deletes                     | each language's delete cascades on the other's data and keeps counters; subpath delete keeps the main summary                                         |
| Retention, both sweepers          | Python `delete_inactive` and TypeScript `deleteInactive` each sweep idle sessions from both languages and keep active ones                            |
| Listing and subagents             | both SDKs list both languages' sessions with identical summary, prompt, title, branch, tag and creation time; subkeys and subagent entries cross over |
| Resume materialisation, both ways | Python SDK resume files from TypeScript-written main and subagent data; TypeScript SDK resume from Python-written data                                |

### Paid smoke (`smoke.test.ts`)

Requires an approved `ANTHROPIC_API_KEY` in the process environment. Each
query requests a USD 0.50 SDK budget. A Python turn stores an identifier, a
TypeScript process resumes it and adds a second one, and a new Python process
resumes the TypeScript-extended session and recalls both.

## Not covered

- Different machines or operating systems for the two languages (project-key
  derivation and Unicode normalisation of the working directory).
- SDK versions other than the pinned ones; recheck the fold corpus and the
  summary field mapping on every SDK upgrade.

## Files

- `fixtures/python-store.py`: drives the Python adapter and SDK for one
  request on stdin (writes, reads, listing, deletes, retention, fold).
- `fixtures/python-session-worker.py`: one paid Python turn for the smoke.
