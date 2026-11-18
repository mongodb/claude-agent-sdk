"""Runs one real Claude turn through the released Python adapter (paid smoke).

The Python counterpart of session-worker.ts. Reads {dbName, cwd, prompt,
sessionId?} on stdin and prints one JSON result with the session ID, reply
text, the store keys loaded and appended, and whether the final assistant
message reached MongoDB. Authentication comes only from the environment the
test passes in; nothing here reads or copies user credentials.
"""

import asyncio
import json
import os
import sys

sys.path.insert(0, os.environ["SESSION_STORE_PYTHON_REFERENCE"])

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ResultMessage,
    SystemMessage,
    query,
)
from claude_agent_sdk_mongodb_session_store import MongoDBSessionStore
from pymongo import AsyncMongoClient


class RecordingStore(MongoDBSessionStore):
    """Records which keys the SDK loads and appends."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.loads = []
        self.appends = []

    async def load(self, key):
        self.loads.append(
            {"projectKey": key["project_key"], "sessionId": key["session_id"]}
        )
        return await super().load(key)

    async def append(self, key, entries):
        if "subpath" not in key:
            self.appends.append(
                {"projectKey": key["project_key"], "sessionId": key["session_id"]}
            )
        await super().append(key, entries)


async def main():
    request = json.load(sys.stdin)
    client = AsyncMongoClient(
        os.environ["SESSION_STORE_MONGODB_URL"], serverSelectionTimeoutMS=5000
    )
    store = RecordingStore(client=client, db_name=request["dbName"])
    output = {"ok": False, "loads": store.loads, "appends": store.appends}
    try:
        await store.create_schema()
        result = None
        assistant_uuid = None
        failures = []
        async for message in query(
            prompt=request["prompt"],
            options=ClaudeAgentOptions(
                cwd=request["cwd"],
                resume=request.get("sessionId"),
                session_store=store,
                tools=[],
                setting_sources=[],
                max_turns=1,
                max_budget_usd=0.5,
            ),
        ):
            if isinstance(message, AssistantMessage) and message.uuid:
                assistant_uuid = message.uuid
            elif isinstance(message, ResultMessage):
                result = message
            elif (
                isinstance(message, SystemMessage) and message.subtype == "mirror_error"
            ):
                failures.append(str(message.data))
        if failures:
            raise RuntimeError("\n".join(failures))
        if result is None or result.subtype != "success" or result.is_error:
            raise RuntimeError("SDK did not produce a successful result")
        output.update(text=result.result, sessionId=result.session_id)
        main_key = next(
            (k for k in store.appends if k["sessionId"] == result.session_id), None
        )
        if main_key is None or assistant_uuid is None:
            raise RuntimeError(
                "No main transcript or final assistant UUID was observed"
            )
        entries = await store.load(
            {"project_key": main_key["projectKey"], "session_id": main_key["sessionId"]}
        )
        store.loads.pop()  # the check above is ours, not the SDK's
        output["finalAssistantPersisted"] = any(
            entry.get("uuid") == assistant_uuid for entry in entries or []
        )
        output["ok"] = output["finalAssistantPersisted"]
    except Exception as error:  # noqa: BLE001 -- reported; the test fails on ok=False
        output["error"] = str(error)
    finally:
        await client.close()
    print(json.dumps(output))
    if not output["ok"]:
        sys.exit(1)


asyncio.run(main())
