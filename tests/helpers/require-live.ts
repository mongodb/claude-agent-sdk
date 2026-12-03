if (!process.env.SESSION_STORE_MONGODB_URL) {
  throw new Error(
    "Set SESSION_STORE_MONGODB_URL to enable live tests explicitly",
  );
}
if (
  process.argv.includes("smoke") &&
  (process.env.RUN_CLAUDE_SMOKE !== "1" || !process.env.ANTHROPIC_API_KEY)
) {
  throw new Error(
    "Paid smoke tests require RUN_CLAUDE_SMOKE=1 and an approved ANTHROPIC_API_KEY",
  );
}
