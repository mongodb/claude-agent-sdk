import { describe, expect, it } from "vitest";
import {
  foldSummary,
  isoToEpochMs,
  toSdkSummary,
} from "../../src/session-store/summary.js";

describe("Python-compatible summary fold", () => {
  it("renames every stored field for the SDK without touching unknown or nested data", () => {
    const stored = {
      is_sidechain: false,
      created_at: 123,
      first_prompt: "First",
      first_prompt_locked: true,
      command_fallback: "/help",
      custom_title: "Custom",
      ai_title: "AI",
      last_prompt: "Last",
      summary_hint: "Hint",
      git_branch: "main",
      cwd: "/project",
      tag: "work",
      future_field: { custom_title: "do not rename nested data" },
    };
    expect(toSdkSummary(stored)).toEqual({
      isSidechain: false,
      createdAt: 123,
      firstPrompt: "First",
      firstPromptLocked: true,
      commandFallback: "/help",
      customTitle: "Custom",
      aiTitle: "AI",
      lastPrompt: "Last",
      summaryHint: "Hint",
      gitBranch: "main",
      cwd: "/project",
      tag: "work",
      future_field: stored.future_field,
    });
  });

  it("latches set-once fields, overwrites last-wins fields and does not mutate the previous data", () => {
    const previous = {
      is_sidechain: false,
      created_at: 1,
      cwd: "/original",
      first_prompt: "Original",
      first_prompt_locked: true,
    };
    const result = foldSummary(previous, [
      {
        type: "user",
        isSidechain: true,
        timestamp: "2026-01-01T00:00:00Z",
        cwd: "/other",
        message: { content: "Later" },
      },
      { type: "relocated", relocatedCwd: "/relocated" },
      { type: "custom-title", customTitle: "One" },
      { type: "custom-title", customTitle: "Two" },
      { type: "summary", summary: "Hint" },
      { type: "user", gitBranch: "main", lastPrompt: "Last" },
    ]);
    expect(result).toEqual({
      ...previous,
      custom_title: "Two",
      summary_hint: "Hint",
      git_branch: "main",
      last_prompt: "Last",
    });
    expect(previous).not.toHaveProperty("custom_title");
  });

  it.each([
    "<bash-input>pwd</bash-input>",
    "<customer-question>hello</customer-question>",
  ])("keeps Python's first-prompt interpretation of %s", (text) => {
    expect(
      foldSummary(undefined, [{ type: "user", message: { content: text } }]),
    ).toMatchObject({ first_prompt: text, first_prompt_locked: true });
  });

  it("skips generated prompts, meta, compaction and tool results, and stores a command fallback", () => {
    const result = foldSummary(undefined, [
      { type: "user", message: { content: "<tick>generated</tick>" } },
      { type: "user", isMeta: true, message: { content: "meta" } },
      { type: "user", isCompactSummary: true, message: { content: "compact" } },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", content: "x" },
            { type: "text", text: "with tool result" },
          ],
        },
      },
      { type: "assistant", message: { content: "not a user" } },
      {
        type: "user",
        message: { content: "<command-name>/help</command-name>" },
      },
      { type: "user", message: { content: [{ type: "text", text: " \n " }] } },
    ]);
    expect(result).toEqual({ is_sidechain: false, command_fallback: "/help" });
  });

  it("truncates by code point and strips Python whitespace, not JavaScript's", () => {
    const emoji = "\u{1F680}";
    expect(
      foldSummary(undefined, [
        { type: "user", message: { content: emoji.repeat(201) } },
      ]).first_prompt,
    ).toBe(emoji.repeat(200) + "…");
    // U+FEFF is whitespace to JavaScript's trim() but not to Python's strip().
    expect(
      foldSummary(undefined, [
        { type: "user", message: { content: "﻿hi\x1f" } },
      ]).first_prompt,
    ).toBe("﻿hi");
  });

  it("clears the tag on an empty tag entry", () => {
    expect(
      foldSummary({ tag: "work" }, [{ type: "tag", tag: "" }]),
    ).not.toHaveProperty("tag");
  });

  it.each([
    ["2026-01-01T00:00:00Z", Date.UTC(2026, 0, 1)],
    ["2026-01-01T05:30:00+05:30", Date.UTC(2026, 0, 1)],
    ["2026-01-01T00:00:00.123456Z", Date.UTC(2026, 0, 1) + 123],
    // Python's float arithmetic truncates this one to ...495, not ...496.
    ["2039-07-19T07:46:48.496Z", 2194674408495],
    ["2026-01-01", new Date(2026, 0, 1).getTime()],
    ["2026-13-01T00:00:00Z", undefined],
    ["2026-01-01T00:00:00.5Z", undefined],
    ["yesterday", undefined],
    [1767225600000, undefined],
  ])("parses timestamps like Python 3.10: %j", (value, expected) => {
    expect(isoToEpochMs(value)).toBe(expected);
  });
});
