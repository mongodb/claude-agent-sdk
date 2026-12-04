# Always remember

Standing instructions for Copilot and other coding agents working in this repo.
When the user says "always remember" something, add it to this list.

1. **Test locally before committing.** Run the relevant checks on every change
   first. If a tool is missing (for example `zizmor` or `actionlint`), install
   it, run it, and only then commit.
   - Workflows: `uvx zizmor --config .github/zizmor.yml .github/workflows` and
     `actionlint`
   - Code: `npm run typecheck`, `npm test`, `npm run format:check`
2. **Commit only what you changed.** Stage files explicitly; leave unrelated
   untracked files alone.
