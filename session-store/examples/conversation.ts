import {
  query,
  type SDKResultMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk";

export async function runTurn(
  prompt: string,
  sessionId?: string,
  sessionStore?: SessionStore,
): Promise<{ text: string; sessionId: string }> {
  if (!prompt.trim()) {
    throw new Error("A non-empty prompt is required.");
  }

  let result: SDKResultMessage | undefined;
  const failures: string[] = [];
  for await (const message of query({
    prompt,
    options: {
      cwd: process.cwd(),
      tools: [],
      settingSources: [],
      persistSession: true,
      maxTurns: 1,
      ...(sessionId ? { resume: sessionId } : {}),
      ...(sessionStore ? { sessionStore } : {}),
    },
  })) {
    if (message.type === "result") {
      result = message;
    }
    if (message.type === "system" && message.subtype === "mirror_error") {
      failures.push(`MongoDB mirror failed: ${message.error}`);
    }
    if (
      message.type === "system" &&
      message.subtype === "session_writes_lost"
    ) {
      // Claude Code's local disk is full; the store itself is not at fault.
      failures.push("Claude Code could not write local files: disk full.");
    }
  }

  if (!result) {
    throw new Error(
      ["The SDK ended without a result.", ...failures].join("\n"),
    );
  }
  if (result.subtype !== "success")
    failures.push(result.errors.join("\n") || result.subtype);
  else if (result.is_error) failures.push(result.result);
  if (failures.length) throw new Error(failures.join("\n"));
  if (result.subtype !== "success") throw new Error(result.subtype);
  return { text: result.result, sessionId: result.session_id };
}
