import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

// Deterministic 400 summary-fold cases (each a list of batches); Python's
// folds of them are in fold-corpus.expected.json.
export function foldCorpusCases(): SessionStoreEntry[][][] {
  let seed = 20261117;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  const texts = [
    "Plain prompt",
    " \n padded \n ",
    "<command-name>/review</command-name>",
    "<command-name>/a\rb</command-name>",
    "<local-command-stdout>out</local-command-stdout>",
    "<tick>auto</tick>",
    "[Request interrupted by user for tool use]",
    " <ide_opened_file>a.ts</ide_opened_file> ",
    "<ide_selection>x</ide_selection> trailing",
    "﻿bom prefixed",
    "control\x1c",
    "　ideographic　",
    "\u0085next line",
    "\u{1F680}".repeat(205),
    "a".repeat(199) + " " + "b",
    "",
  ];
  const timestamps = [
    undefined,
    "2026-01-01T00:00:00Z",
    "2026-01-01T00:00:00.123Z",
    "2039-07-19T07:46:48.496Z",
    "2026-06-01T12:30:00.123456+05:30",
    "2026-06-01T12:30:00",
    "2026-06-01",
    "2026-06-01T12:30:00.5Z",
    "not a date",
    1767225600000,
  ];
  const content = () =>
    pick([
      () => pick(texts),
      () => [{ type: "text", text: pick(texts) }],
      () => [
        { type: "text", text: pick(texts) },
        { type: "text", text: pick(texts) },
      ],
      () => [
        { type: "tool_result", content: "r" },
        { type: "text", text: "t" },
      ],
      () => [{ type: "image" }, "loose string"],
      () => 42,
    ])();
  const entry = (): SessionStoreEntry => {
    const e: SessionStoreEntry = {
      type: pick([
        "user",
        "user",
        "user",
        "assistant",
        "tag",
        "summary",
        "custom-title",
      ]),
    };
    if (random() < 0.8) e.timestamp = pick(timestamps) as string;
    if (random() < 0.3) e.isSidechain = pick([true, false, "true", 1]);
    if (random() < 0.4) e.cwd = pick(["/a", "/b", "", 7]);
    if (random() < 0.2) e.isMeta = pick([true, "true"]);
    if (random() < 0.1) e.isCompactSummary = true;
    if (random() < 0.8)
      e.message = random() < 0.9 ? { content: content() } : "not an object";
    for (const field of [
      "customTitle",
      "aiTitle",
      "lastPrompt",
      "summary",
      "gitBranch",
    ]) {
      if (random() < 0.15) e[field] = pick(["value", "", 3, null]);
    }
    if (e.type === "tag" || random() < 0.1)
      e.tag = pick(["work", "", 5, undefined]);
    return e;
  };
  // JSON round trip drops undefined fields, as every store and fixture does.
  return JSON.parse(
    JSON.stringify(
      Array.from({ length: 400 }, () =>
        Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
          Array.from({ length: 1 + Math.floor(random() * 5) }, entry),
        ),
      ),
    ),
  );
}
