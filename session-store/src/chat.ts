import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { runTurn } from "./conversation.js";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      resume: { type: "string" },
      prompt: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: npm run chat -- [--resume SESSION_ID] [--prompt TEXT]\n" +
        "Without --prompt, enter messages interactively. Use /exit to quit.\n" +
        "Sessions currently use the SDK's local storage, not MongoDB.",
    );
    return;
  }

  let sessionId = values.resume;
  const send = async (prompt: string): Promise<void> => {
    const turn = await runTurn(prompt, sessionId);
    sessionId = turn.sessionId;
    console.log(`Claude: ${turn.text}\nSession ID: ${sessionId}`);
  };

  if (values.prompt !== undefined) {
    await send(values.prompt);
    return;
  }

  console.log("Local SDK conversation. Enter a message, or /exit to quit.");
  if (sessionId) {
    console.log(`Resuming session: ${sessionId}`);
  }
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
    prompt: "You> ",
  });
  try {
    if (process.stdin.isTTY) input.prompt();
    for await (const line of input) {
      const prompt = line.trim();
      if (prompt === "/exit") break;
      if (prompt) await send(prompt);
      if (process.stdin.isTTY) input.prompt();
    }
  } finally {
    input.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
