import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { liveContext, liveUri } from "./helpers/mongodb.js";
import { typescriptWorker as worker } from "./helpers/workers.js";

describe.skipIf(process.env.RUN_CLAUDE_SMOKE !== "1" || !liveUri)(
  "paid fresh-process MongoDB resume",
  () => {
    const context = liveContext();
    it("recalls history from MongoDB, not either process's local transcript", async () => {
      if (!process.env.ANTHROPIC_API_KEY) {
        throw new Error(
          "Approved ANTHROPIC_API_KEY is required for isolated smoke authentication",
        );
      }
      const root = await mkdtemp(join(tmpdir(), "session-store-smoke-"));
      try {
        const cwd = join(await realpath(root), "work");
        await mkdir(cwd);
        const identifier = `mongo-${randomUUID()}`;
        const first = await worker(join(root, "config-a"), {
          dbName: context.dbName,
          cwd,
          prompt: `Remember this exact identifier for this conversation: ${identifier}. Reply only ACK.`,
        });
        expect(first.ok).toBe(true);
        expect(first.finalAssistantPersisted).toBe(true);
        const resume = {
          dbName: context.dbName,
          cwd,
          sessionId: first.sessionId,
          prompt:
            "What exact identifier did I ask you to remember? Reply only with it.",
        };
        const second = await worker(join(root, "config-b"), resume);
        expect(second.ok).toBe(true);
        expect(second.text).toContain(identifier);
        expect(second.finalAssistantPersisted).toBe(true);
        expect(second.loads).toContainEqual({
          projectKey: first.appends[0].projectKey,
          sessionId: first.sessionId,
        });
        const negative = await worker(join(root, "config-negative"), {
          ...resume,
          missing: true,
        });
        expect(negative.loads.length).toBeGreaterThan(0);
        expect(negative.text ?? "").not.toContain(identifier);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 360_000);
  },
);
