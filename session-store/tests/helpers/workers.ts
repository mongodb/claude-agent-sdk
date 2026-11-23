import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

export type WorkerResult = {
  ok: boolean;
  sessionId: string;
  text?: string;
  loads: Array<{ projectKey: string; sessionId: string }>;
  appends: Array<{ projectKey: string; sessionId: string }>;
  finalAssistantPersisted?: boolean;
};

/**
 * Runs one paid Claude turn in a fresh process with its own config
 * directory. The worker reads the request on stdin and prints one JSON result.
 */
export function runWorker(
  label: string,
  command: string,
  args: string[],
  config: string,
  request: Record<string, unknown>,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: config,
          CLAUDE_CODE_PROJECT_DIR_NAME: undefined,
        },
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        try {
          resolve(JSON.parse(stdout.trim()) as WorkerResult);
        } catch {
          reject(
            new Error(
              error
                ? `${label} failed or timed out`
                : `${label} returned invalid output`,
            ),
          );
        }
      },
    );
    child.stdin!.end(JSON.stringify(request));
  });
}

/** One turn through the TypeScript adapter (session-store/tests/fixtures/session-worker.ts). */
export function typescriptWorker(
  config: string,
  request: Record<string, unknown>,
): Promise<WorkerResult> {
  return runWorker(
    "Smoke worker",
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(new URL("../fixtures/session-worker.ts", import.meta.url)),
    ],
    config,
    request,
  );
}
