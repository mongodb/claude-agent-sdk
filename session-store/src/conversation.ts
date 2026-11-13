import { query, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

export async function runTurn(
  prompt: string,
  sessionId?: string,
): Promise<{ text: string; sessionId: string }> {
  if (!prompt.trim()) {
    throw new Error("A non-empty prompt is required.");
  }

  let result: SDKResultMessage | undefined;
  for await (const message of query({
    prompt,
    options: {
      cwd: process.cwd(),
      tools: [],
      settingSources: [],
      persistSession: true,
      maxTurns: 1,
      ...(sessionId ? { resume: sessionId } : {}),
    },
  })) {
    if (message.type === "result") {
      result = message;
    }
  }

  if (!result) {
    throw new Error("The SDK ended without a result.");
  }
  if (result.subtype !== "success") {
    throw new Error(result.errors.join("\n") || result.subtype);
  }
  if (result.is_error) {
    throw new Error(result.result);
  }
  return { text: result.result, sessionId: result.session_id };
}
