"""Drives the released Python adapter for the interoperability suite.

Reads one JSON request on stdin, performs the requested operations with the
unchanged Python adapter and SDK, and prints one JSON result. Request keys:

  dbName, key             always; key is a Python SessionKey (may include subpath)
  entries                 append one batch
  batches                 append several batches, one append() each, in order
  delete                  delete(key)
  delete_inactive_ms      delete_inactive(older_than) -> "deleted"
  directory               list_sessions_from_store(directory) -> "listed"
  materialize             materialize a resume from the store -> "materialized"
  fold                    list of cases, each a list of batches folded
                          incrementally with fold_session_summary -> "fold"
                          (one data dict per case; no database access)
"""

import asyncio
import json
import os
import sys
from datetime import timedelta

sys.path.insert(0, os.environ["SESSION_STORE_PYTHON_REFERENCE"])

from claude_agent_sdk import ClaudeAgentOptions, fold_session_summary
from claude_agent_sdk._internal import session_resume
from claude_agent_sdk._internal.sessions import list_sessions_from_store
from claude_agent_sdk_mongodb_session_store import MongoDBSessionStore
from pymongo import AsyncMongoClient


def fold(key, batches):
    summary = None
    for batch in batches:
        summary = fold_session_summary(summary, key, batch)
    return summary["data"] if summary else {}


async def main():
    request = json.load(sys.stdin)
    key = request["key"]
    if "fold" in request:
        print(json.dumps({"fold": [fold(key, case) for case in request["fold"]]}))
        return
    client = AsyncMongoClient(
        os.environ["SESSION_STORE_MONGODB_URL"], serverSelectionTimeoutMS=5000
    )
    try:
        store = MongoDBSessionStore(client=client, db_name=request["dbName"])
        await store.create_schema()
        result = {}
        if request.get("entries"):
            await store.append(key, request["entries"])
        for batch in request.get("batches", []):
            await store.append(key, batch)
        if request.get("delete"):
            await store.delete(key)
        if "delete_inactive_ms" in request:
            result["deleted"] = await store.delete_inactive(
                timedelta(milliseconds=request["delete_inactive_ms"])
            )
        entries = await store.load(key)
        main_key = {"project_key": key["project_key"], "session_id": key["session_id"]}
        main_entries = await store.load(main_key)
        result.update(
            entries=entries,
            summaries=await store.list_session_summaries(key["project_key"]),
            subkeys=sorted(await store.list_subkeys(main_key)),
            expected_data=fold_session_summary(None, main_key, main_entries or [])[
                "data"
            ],
        )
        if directory := request.get("directory"):
            infos = await list_sessions_from_store(store, directory=directory)
            result["listed"] = [
                {
                    "session_id": info.session_id,
                    "summary": info.summary,
                    "first_prompt": info.first_prompt,
                    "custom_title": info.custom_title,
                    "git_branch": info.git_branch,
                    "tag": info.tag,
                    "created_at": info.created_at,
                }
                for info in infos
            ]
        if request.get("materialize"):
            # This model-free fixture must never read or copy user credentials.
            session_resume._copy_auth_files = lambda *_: None
            materialized = await session_resume.materialize_resume_session(
                ClaudeAgentOptions(
                    cwd=request["directory"],
                    resume=key["session_id"],
                    session_store=store,
                )
            )
            if materialized is None:
                raise RuntimeError("Python SDK did not materialize the stored session")
            try:
                project = materialized.config_dir / "projects" / key["project_key"]
                result["materialized"] = [
                    json.loads(line)
                    for line in (project / f"{key['session_id']}.jsonl")
                    .read_text()
                    .splitlines()
                ]
                subdir = project / key["session_id"]
                result["subfiles"] = {
                    str(path.relative_to(subdir)): path.read_text()
                    for path in subdir.rglob("*")
                    if path.is_file()
                }
            finally:
                await materialized.cleanup()
        print(json.dumps(result))
    finally:
        await client.close()


asyncio.run(main())
