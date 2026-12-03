import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liveContext, liveUri } from "../tests/helpers/mongodb.js";
import {
  runWorker,
  typescriptWorker,
  type WorkerResult,
} from "../tests/helpers/workers.js";

/** One turn through the released Python adapter (fixtures/python-session-worker.py). */
function pythonWorker(
  config: string,
  request: Record<string, unknown>,
): Promise<WorkerResult> {
  return runWorker(
    "Python smoke worker",
    process.env.SESSION_STORE_PYTHON!,
    [
      fileURLToPath(
        new URL("./fixtures/python-session-worker.py", import.meta.url),
      ),
    ],
    config,
    request,
  );
}

describe.skipIf(process.env.RUN_CLAUDE_SMOKE !== "1" || !liveUri)(
  "paid cross-language MongoDB resume",
  () => {
    const context = liveContext();
    it("continues one conversation Python -> TypeScript -> Python through MongoDB", async () => {
      if (!process.env.ANTHROPIC_API_KEY) {
        throw new Error(
          "Approved ANTHROPIC_API_KEY is required for isolated smoke authentication",
        );
      }
      const root = await mkdtemp(join(tmpdir(), "session-store-xlang-"));
      try {
        const cwd = join(await realpath(root), "work");
        await mkdir(cwd);
        const first = `py-${randomUUID()}`;
        const second = `ts-${randomUUID()}`;
        const python = await pythonWorker(join(root, "config-py"), {
          dbName: context.dbName,
          cwd,
          prompt: `Remember this exact identifier for this conversation: ${first}. Reply only ACK.`,
        });
        expect(python.ok).toBe(true);
        expect(python.finalAssistantPersisted).toBe(true);

        const typescript = await typescriptWorker(join(root, "config-ts"), {
          dbName: context.dbName,
          cwd,
          sessionId: python.sessionId,
          prompt:
            "What exact identifier did I ask you to remember? Reply with it, " +
            `then remember this second identifier too: ${second}.`,
        });
        expect(typescript.ok).toBe(true);
        expect(typescript.text).toContain(first);
        expect(typescript.loads).toContainEqual({
          projectKey: python.appends[0].projectKey,
          sessionId: python.sessionId,
        });

        const back = await pythonWorker(join(root, "config-py-2"), {
          dbName: context.dbName,
          cwd,
          sessionId: typescript.sessionId,
          prompt:
            "List both exact identifiers I asked you to remember, one per line.",
        });
        expect(back.ok).toBe(true);
        expect(back.loads).toContainEqual({
          projectKey: python.appends[0].projectKey,
          sessionId: typescript.sessionId,
        });
        expect(back.text).toContain(first);
        expect(back.text).toContain(second);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 480_000);
  },
);
