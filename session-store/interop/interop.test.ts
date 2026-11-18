import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  listSessions,
  query,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { Long } from "mongodb";
import { foldSummary } from "../src/summary.js";
import { liveContext } from "../tests/helpers/mongodb.js";

type PythonResult = {
  entries: SessionStoreEntry[] | null;
  expected_data: Record<string, unknown>;
  summaries: Array<{ session_id: string; data: Record<string, unknown> }>;
  subkeys: string[];
  listed: Array<{
    session_id: string;
    summary: string;
    first_prompt: string | null;
    custom_title: string | null;
    git_branch: string | null;
    tag: string | null;
    created_at: number | null;
  }>;
  materialized: SessionStoreEntry[];
  subfiles: Record<string, string>;
  deleted: number;
  fold: Record<string, unknown>[];
};

function python(request: Record<string, unknown>): Promise<PythonResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.env.SESSION_STORE_PYTHON!,
      [fileURLToPath(new URL("./fixtures/python-store.py", import.meta.url))],
      { env: process.env, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(
              `Python interoperability failed: ${stderr || error.message}`,
            ),
          );
        else {
          try {
            resolve(JSON.parse(stdout) as PythonResult);
          } catch (parseError) {
            reject(parseError);
          }
        }
      },
    );
    child.stdin!.end(JSON.stringify(request));
  });
}

describe("released Python adapter interoperability", () => {
  const context = liveContext();

  it("accepts schema setup in Python before TypeScript", async () => {
    await context.client.db(context.dbName).dropDatabase();
    const key = { projectKey: "project", sessionId: randomUUID() };
    const entries = [
      {
        type: "user",
        uuid: randomUUID(),
        message: { content: "Python first" },
      },
    ];
    await python({
      dbName: context.dbName,
      key: { project_key: key.projectKey, session_id: key.sessionId },
      entries,
    });
    await context.store.ensureSchema();
    expect(await context.store.load(key)).toEqual(entries);
    await context.store.append(key, [
      { type: "custom-title", customTitle: "TS update" },
    ]);
    expect(
      (await context.store.listSessionSummaries(key.projectKey))[0].data,
    ).toMatchObject({
      firstPrompt: "Python first",
      customTitle: "TS update",
    });
  });

  it.each([
    "<bash-input>pwd</bash-input>",
    "\u{1F680}".repeat(201),
    "<command-name>/help</command-name>",
  ])(
    "matches the released Python fold for first-prompt edge cases",
    async (content) => {
      const key = { projectKey: "project", sessionId: randomUUID() };
      await context.store.append(key, [
        {
          type: "user",
          uuid: randomUUID(),
          timestamp: "2026-01-01T00:00:00Z",
          message: { content },
        },
      ]);
      const result = await python({
        dbName: context.dbName,
        key: { project_key: key.projectKey, session_id: key.sessionId },
      });
      expect(result.summaries[0].data).toEqual(result.expected_data);
    },
  );

  it("alternates Python and TypeScript appends with one canonical cache and counter", async () => {
    const directory = await realpath(process.cwd());
    const key = {
      projectKey: directory.replace(/[^a-zA-Z0-9]/g, "-"),
      sessionId: randomUUID(),
    };
    const request = {
      dbName: context.dbName,
      key: { project_key: key.projectKey, session_id: key.sessionId },
      directory,
    };
    const first: SessionStoreEntry = {
      type: "user",
      uuid: randomUUID(),
      sessionId: key.sessionId,
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      cwd: "/original",
      message: {
        role: "user",
        content: "<customer-question>Hello</customer-question>",
      },
    };
    const initial = await python({ ...request, entries: [first] });
    expect(await context.store.load(key)).toEqual(initial.entries);
    expect(
      await listSessions({ dir: directory, sessionStore: context.store }),
    ).toMatchObject([
      {
        firstPrompt:
          first.message && (first.message as { content: string }).content,
      },
    ]);
    const next: SessionStoreEntry[] = [
      first,
      { type: "relocated", relocatedCwd: "/different" },
      { type: "custom-title", customTitle: "TypeScript title" },
      { type: "tag", tag: "work" },
    ];
    await context.store.append(key, next);
    const afterTs = await python(request);
    expect(afterTs.entries).toEqual([first, ...next.slice(1)]);
    expect(afterTs.summaries[0].data).toEqual(afterTs.expected_data);
    expect(afterTs.summaries[0].data).toMatchObject({
      cwd: "/original",
      custom_title: "TypeScript title",
    });
    const afterPython = await python({
      ...request,
      entries: [
        { type: "custom-title", customTitle: "Python title" },
        { type: "tag", tag: "" },
      ],
    });
    expect(afterPython.summaries[0].data).toEqual(afterPython.expected_data);
    const sdkSummaries = await context.store.listSessionSummaries(
      key.projectKey,
    );
    expect(sdkSummaries[0].data).toMatchObject({
      customTitle: "Python title",
      firstPromptLocked: true,
    });
    expect(sdkSummaries[0].data).not.toHaveProperty("tag");
    const raw = await context.client
      .db(context.dbName)
      .collection("claude_session_summaries")
      .findOne({});
    expect(raw!.data).not.toHaveProperty("customTitle");
    expect(raw!.data).toEqual(afterPython.expected_data);
    const docs = await context.client
      .db(context.dbName)
      .collection("claude_session_entries")
      .find({})
      .sort({ position: 1 })
      .toArray();
    expect(new Set(docs.map((doc) => doc.position)).size).toBe(docs.length);
  }, 30_000);

  it("reconstructs TypeScript-written main/subagent files with the Python SDK", async () => {
    const root = await mkdtemp(join(tmpdir(), "session-store-python-"));
    try {
      const directory = await realpath(root);
      const key = {
        projectKey: directory.replace(/[^a-zA-Z0-9]/g, "-"),
        sessionId: randomUUID(),
      };
      const main: SessionStoreEntry = {
        type: "user",
        uuid: randomUUID(),
        sessionId: key.sessionId,
        message: { content: "Remember the fixture" },
      };
      const sub = {
        type: "assistant",
        uuid: randomUUID(),
        message: { content: [] },
      };
      await context.store.append(key, [main]);
      await context.store.append(
        { ...key, subpath: "subagents/workflows/run/agent-fixture" },
        [
          sub,
          {
            type: "agent_metadata",
            toolUseId: "tool-1",
            parentAgentId: "parent",
          },
        ],
      );
      const result = await python({
        dbName: context.dbName,
        key: { project_key: key.projectKey, session_id: key.sessionId },
        directory,
        materialize: true,
      });
      expect(result.materialized).toEqual([main]);
      expect(
        JSON.parse(
          result.subfiles["subagents/workflows/run/agent-fixture.jsonl"],
        ),
      ).toEqual(sub);
      expect(
        JSON.parse(
          result.subfiles["subagents/workflows/run/agent-fixture.meta.json"],
        ),
      ).toEqual({ toolUseId: "tool-1", parentAgentId: "parent" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("reconstructs a Python-written transcript through TypeScript SDK resume", async () => {
    const root = await mkdtemp(join(tmpdir(), "session-store-ts-"));
    let materialized: string | undefined;
    try {
      const directory = await realpath(root);
      const sessionId = randomUUID();
      const projectKey = directory.replace(/[^a-zA-Z0-9]/g, "-");
      const entry = {
        type: "user",
        uuid: randomUUID(),
        sessionId,
        parentUuid: null,
        message: { content: "Python-written history" },
      };
      await python({
        dbName: context.dbName,
        key: { project_key: projectKey, session_id: sessionId },
        entries: [entry],
      });
      const stream = query({
        prompt: "Do not start a model",
        options: {
          cwd: directory,
          resume: sessionId,
          sessionStore: context.store,
          settingSources: [],
          env: { CLAUDE_CONFIG_DIR: join(root, "empty-config") },
          spawnClaudeCodeProcess: ({ env }) => {
            materialized = env.CLAUDE_CONFIG_DIR!;
            expect(
              JSON.parse(
                readFileSync(
                  join(
                    materialized,
                    "projects",
                    projectKey,
                    `${sessionId}.jsonl`,
                  ),
                  "utf8",
                ),
              ),
            ).toEqual(entry);
            throw new Error("Python transcript materialized; no model spawned");
          },
        },
      });
      try {
        await expect(
          (async () => {
            for await (const message of stream) void message;
          })(),
        ).rejects.toThrow("Python transcript materialized; no model spawned");
      } finally {
        stream.close();
      }
      expect(materialized).toBeDefined();
    } finally {
      if (materialized)
        await rm(materialized, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  const DAY = 86_400_000;
  const pyKey = (key: {
    projectKey: string;
    sessionId: string;
    subpath?: string;
  }) => ({
    project_key: key.projectKey,
    session_id: key.sessionId,
    ...(key.subpath ? { subpath: key.subpath } : {}),
  });

  it("folds a varied corpus exactly like the Python SDK", async () => {
    // Deterministic generator so failures reproduce.
    let seed = 20261117;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(items: T[]): T =>
      items[Math.floor(random() * items.length)];
    const texts = [
      "Plain prompt",
      " \n padded \n ",
      "<command-name>/review</command-name>",
      "<command-name>/a\rb</command-name>",
      "<local-command-stdout>out</local-command-stdout>",
      "<tick>auto</tick>",
      "[Request interrupted by user for tool use]",
      " <ide_opened_file>a.ts</ide_opened_file> ",
      "<ide_selection>x</ide_selection> trailing",
      "﻿bom prefixed",
      "control\x1c",
      "　ideographic　",
      "\u0085next line",
      "\u{1F680}".repeat(205),
      "a".repeat(199) + " " + "b",
      "",
    ];
    const timestamps = [
      undefined,
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00.123Z",
      "2039-07-19T07:46:48.496Z",
      "2026-06-01T12:30:00.123456+05:30",
      "2026-06-01T12:30:00",
      "2026-06-01",
      "2026-06-01T12:30:00.5Z",
      "not a date",
      1767225600000,
    ];
    const content = () =>
      pick([
        () => pick(texts),
        () => [{ type: "text", text: pick(texts) }],
        () => [
          { type: "text", text: pick(texts) },
          { type: "text", text: pick(texts) },
        ],
        () => [
          { type: "tool_result", content: "r" },
          { type: "text", text: "t" },
        ],
        () => [{ type: "image" }, "loose string"],
        () => 42,
      ])();
    const entry = (): SessionStoreEntry => {
      const e: SessionStoreEntry = {
        type: pick([
          "user",
          "user",
          "user",
          "assistant",
          "tag",
          "summary",
          "custom-title",
        ]),
      };
      if (random() < 0.8) e.timestamp = pick(timestamps) as string;
      if (random() < 0.3) e.isSidechain = pick([true, false, "true", 1]);
      if (random() < 0.4) e.cwd = pick(["/a", "/b", "", 7]);
      if (random() < 0.2) e.isMeta = pick([true, "true"]);
      if (random() < 0.1) e.isCompactSummary = true;
      if (random() < 0.8)
        e.message = random() < 0.9 ? { content: content() } : "not an object";
      for (const field of [
        "customTitle",
        "aiTitle",
        "lastPrompt",
        "summary",
        "gitBranch",
      ]) {
        if (random() < 0.15) e[field] = pick(["value", "", 3, null]);
      }
      if (e.type === "tag" || random() < 0.1)
        e.tag = pick(["work", "", 5, undefined]);
      return e;
    };
    const cases = Array.from({ length: 400 }, () =>
      Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
        Array.from({ length: 1 + Math.floor(random() * 5) }, entry),
      ),
    );
    const key = { project_key: "project", session_id: randomUUID() };
    const { fold } = await python({ key, fold: cases });
    const mismatches = cases.flatMap((batches, index) => {
      // Incremental, as append() folds batch by batch.
      const incremental = batches.reduce<Record<string, unknown> | undefined>(
        (data, batch) => foldSummary(data, batch),
        undefined,
      );
      const full = foldSummary(undefined, batches.flat());
      return JSON.stringify(incremental ?? {}) ===
        JSON.stringify(fold[index]) &&
        JSON.stringify(full) === JSON.stringify(fold[index])
        ? []
        : [{ batches, python: fold[index], typescript: incremental }];
    });
    expect(mismatches.slice(0, 3)).toEqual([]);
  }, 30_000);

  it("keeps one ordered transcript and a valid summary while both languages append concurrently", async () => {
    const key = { projectKey: "project", sessionId: randomUUID() };
    const fromPython = Array.from({ length: 40 }, (_, n) => [
      {
        type: "user",
        uuid: randomUUID(),
        writer: "python",
        n,
        message: { content: `Python ${n}` },
      },
    ]);
    let done = false;
    const running = python({
      dbName: context.dbName,
      key: pyKey(key),
      batches: fromPython,
    }).finally(() => {
      done = true;
    });
    const fromTs: SessionStoreEntry[] = [];
    // Keep appending until Python finishes so the two writers overlap.
    while (!done && fromTs.length < 2_000) {
      const entry = {
        type: "user",
        uuid: randomUUID(),
        writer: "typescript",
        n: fromTs.length,
        message: { content: `TypeScript ${fromTs.length}` },
      };
      fromTs.push(entry);
      await context.store.append(key, [entry]);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await running;
    const raw = await context.client
      .db(context.dbName)
      .collection("claude_session_entries")
      .find({ session_id: key.sessionId })
      .sort({ position: 1 })
      .toArray();
    expect(raw).toHaveLength(fromPython.length + fromTs.length);
    expect(new Set(raw.map((d) => Number(d.position))).size).toBe(raw.length);
    for (const writer of ["python", "typescript"]) {
      const order = raw
        .filter((d) => d.entry.writer === writer)
        .map((d) => d.entry.n);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
    // The writers really interleaved: a TypeScript entry sits between two Python ones.
    const writers = raw.map((d) => d.entry.writer).join(",");
    expect(writers).toMatch(/python,(typescript,)+python/);
    const after = await python({ dbName: context.dbName, key: pyKey(key) });
    expect(after.summaries).toHaveLength(1);
    expect(after.summaries[0].data).toEqual(after.expected_data);
    const summary = await context.client
      .db(context.dbName)
      .collection("claude_session_summaries")
      .findOne({});
    expect(Number(summary!.last_position)).toBe(
      Number(raw[raw.length - 1].position),
    );
  }, 60_000);

  it("deletes sessions written by the other language, cascading and keeping counters", async () => {
    const sub = "subagents/agent-x";
    const db = context.client.db(context.dbName);
    const tsKey = { projectKey: "project", sessionId: randomUUID() };
    await context.store.append(tsKey, [{ type: "user", uuid: randomUUID() }]);
    await context.store.append({ ...tsKey, subpath: sub }, [{ type: "user" }]);
    const pySubDelete = await python({
      dbName: context.dbName,
      key: pyKey({ ...tsKey, subpath: sub }),
      delete: true,
    });
    expect(pySubDelete.subkeys).toEqual([]);
    expect(await context.store.load(tsKey)).not.toBeNull();
    expect(await context.store.listSessionSummaries("project")).toHaveLength(1);
    await python({ dbName: context.dbName, key: pyKey(tsKey), delete: true });
    expect(await context.store.load(tsKey)).toBeNull();
    expect(await context.store.listSessionSummaries("project")).toEqual([]);
    expect(
      await db
        .collection("claude_session_counters")
        .countDocuments({ "_id.session_id": tsKey.sessionId }),
    ).toBe(2);

    const pyWritten = { projectKey: "project", sessionId: randomUUID() };
    await python({
      dbName: context.dbName,
      key: pyKey(pyWritten),
      entries: [{ type: "user", uuid: randomUUID() }],
    });
    await python({
      dbName: context.dbName,
      key: pyKey({ ...pyWritten, subpath: sub }),
      entries: [{ type: "user" }],
    });
    await context.store.delete(pyWritten);
    const gone = await python({
      dbName: context.dbName,
      key: pyKey(pyWritten),
    });
    expect(gone.entries).toBeNull();
    expect(gone.subkeys).toEqual([]);
    expect(gone.summaries).toEqual([]);
  }, 30_000);

  it.each(["python", "typescript"])(
    "sweeps idle sessions written by both languages with the %s retention sweep",
    async (sweeper) => {
      const db = context.client.db(context.dbName);
      const age = async (sessionId: string) => {
        const aged = {
          $set: { mtime: Long.fromNumber(Date.now() - 40 * DAY) },
        };
        await db
          .collection("claude_session_entries")
          .updateMany({ session_id: sessionId }, aged);
        await db
          .collection("claude_session_counters")
          .updateMany({ "_id.session_id": sessionId }, aged);
      };
      const at = (sessionId: string) => ({ projectKey: "project", sessionId });
      const ids = {
        tsIdle: randomUUID(),
        pyIdle: randomUUID(),
        tsActive: randomUUID(),
        pyActive: randomUUID(),
      };
      await context.store.append(at(ids.tsIdle), [{ type: "user", n: 1 }]);
      await context.store.append(
        { ...at(ids.tsIdle), subpath: "subagents/agent-1" },
        [{ type: "user" }],
      );
      await python({
        dbName: context.dbName,
        key: pyKey(at(ids.pyIdle)),
        entries: [{ type: "user", n: 1 }],
      });
      await context.store.append(at(ids.tsActive), [{ type: "user", n: 1 }]);
      await python({
        dbName: context.dbName,
        key: pyKey(at(ids.pyActive)),
        entries: [{ type: "user", n: 1 }],
      });
      for (const id of Object.values(ids)) await age(id);
      // Each active session gets a fresh append from the other language.
      await python({
        dbName: context.dbName,
        key: pyKey(at(ids.tsActive)),
        entries: [{ type: "user", n: 2 }],
      });
      await context.store.append(at(ids.pyActive), [{ type: "user", n: 2 }]);

      const deleted =
        sweeper === "python"
          ? (
              await python({
                dbName: context.dbName,
                key: pyKey(at(ids.tsIdle)),
                delete_inactive_ms: 30 * DAY,
              })
            ).deleted
          : await context.store.deleteInactive(30 * DAY);

      expect(deleted).toBe(2);
      expect(await context.store.load(at(ids.tsIdle))).toBeNull();
      expect(await context.store.listSubkeys(at(ids.tsIdle))).toEqual([]);
      expect(await context.store.load(at(ids.pyIdle))).toBeNull();
      for (const id of [ids.tsActive, ids.pyActive]) {
        expect(await context.store.load(at(id))).toEqual([
          { type: "user", n: 1 },
          { type: "user", n: 2 },
        ]);
      }
      expect(
        (await context.store.listSessionSummaries("project"))
          .map((s) => s.sessionId)
          .sort(),
      ).toEqual([ids.tsActive, ids.pyActive].sort());
    },
    30_000,
  );

  it("lists sessions and subagent transcripts identically from either language", async () => {
    const directory = await realpath(process.cwd());
    const projectKey = directory.replace(/[^a-zA-Z0-9]/g, "-");
    const sub = "subagents/agent-list";
    const session = (sessionId: string, writer: string) => [
      {
        type: "user",
        uuid: randomUUID(),
        sessionId,
        parentUuid: null,
        timestamp: "2026-03-01T10:00:00.250Z",
        gitBranch: `${writer}-branch`,
        message: { content: `Prompt from ${writer}` },
      },
      { type: "custom-title", customTitle: `${writer} title` },
      { type: "tag", tag: writer },
    ];
    const tsKey = { projectKey, sessionId: randomUUID() };
    const pyWritten = { projectKey, sessionId: randomUUID() };
    await context.store.append(tsKey, session(tsKey.sessionId, "typescript"));
    await context.store.append({ ...tsKey, subpath: sub }, [
      { type: "user", uuid: randomUUID() },
    ]);
    await python({
      dbName: context.dbName,
      key: pyKey(pyWritten),
      entries: session(pyWritten.sessionId, "python"),
    });
    const pySub = await python({
      dbName: context.dbName,
      key: pyKey({ ...pyWritten, subpath: sub }),
      entries: [{ type: "user", uuid: randomUUID() }],
    });

    expect(await context.store.listSubkeys(pyWritten)).toEqual([sub]);
    expect(await context.store.load({ ...pyWritten, subpath: sub })).toEqual(
      pySub.entries,
    );
    const fromPython = await python({
      dbName: context.dbName,
      key: pyKey(tsKey),
      directory,
    });
    expect(fromPython.subkeys).toEqual([sub]);

    const fromTs = await listSessions({
      dir: directory,
      sessionStore: context.store,
    });
    for (const id of [tsKey.sessionId, pyWritten.sessionId]) {
      const ts = fromTs.find((info) => info.sessionId === id);
      const py = fromPython.listed.find((info) => info.session_id === id);
      expect(ts).toBeDefined();
      expect(py).toBeDefined();
      expect({
        summary: ts!.summary,
        firstPrompt: ts!.firstPrompt,
        customTitle: ts!.customTitle,
        gitBranch: ts!.gitBranch,
        tag: ts!.tag,
        createdAt: ts!.createdAt,
      }).toEqual({
        summary: py!.summary,
        firstPrompt: py!.first_prompt,
        customTitle: py!.custom_title,
        gitBranch: py!.git_branch,
        tag: py!.tag,
        createdAt: py!.created_at,
      });
    }
  }, 30_000);
});
