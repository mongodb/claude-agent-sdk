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
      if (message.lost.includes("transcript")) {
        failures.push(
          `session_writes_lost (${message.error_code}): Local transcript writes were lost for sessions ${JSON.stringify(message.transcript_session_ids)}. ` +
            "The local disk is full or its quota is exhausted; MongoDB may also have an incomplete transcript because mirroring follows successful local writes.",
        );
      } else {
        console.warn(
          `session_writes_lost (${message.error_code}): Local configuration changes were not saved (${message.lost.join(", ")}). ` +
            "The local disk is full or its quota is exhausted; no transcript loss was reported.",
        );
      }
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
