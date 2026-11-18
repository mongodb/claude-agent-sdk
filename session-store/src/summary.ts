import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { safeInteger, type Integer } from "./numbers.js";

/**
 * Summary `data` is stored exactly as the released Python adapter writes it:
 * the output of Python SDK 0.2.161 `fold_session_summary`. This module is a
 * direct port of that fold, so both languages maintain one shared cache.
 * The TypeScript SDK reads camelCase names, so `toSdkSummary` renames the
 * known fields on the way out. This interprets SDK-owned data on purpose;
 * see docs/storage-layout.md.
 */
type Data = Record<string, unknown>;

/** Stored (Python) name -> TypeScript SDK name. Other keys pass through. */
const SDK_NAMES: Record<string, string> = {
  is_sidechain: "isSidechain",
  created_at: "createdAt",
  first_prompt: "firstPrompt",
  first_prompt_locked: "firstPromptLocked",
  command_fallback: "commandFallback",
  custom_title: "customTitle",
  ai_title: "aiTitle",
  last_prompt: "lastPrompt",
  summary_hint: "summaryHint",
  git_branch: "gitBranch",
};

/** Transcript entry key -> stored key, for Python's last-wins fields. */
const LAST_WINS: Record<string, string> = {
  customTitle: "custom_title",
  aiTitle: "ai_title",
  lastPrompt: "last_prompt",
  summary: "summary_hint",
  gitBranch: "git_branch",
};

// Python's str.isspace() / Unicode `\s`, which differs from JavaScript's `\s`.
const SPACE =
  "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");
const STRIP_END = new RegExp(`[${SPACE}]+$`, "u");
// Python's `.` excludes only "\n"; JavaScript's also excludes "\r", U+2028/9.
const COMMAND = /<command-name>([^\n]*?)<\/command-name>/u;
const SKIP = new RegExp(
  "^(?:<local-command-stdout>|<session-start-hook>|<tick>|<goal>|" +
    "\\[Request interrupted by user[^\\]]*\\]|" +
    `[${SPACE}]*<ide_opened_file>[\\s\\S]*</ide_opened_file>[${SPACE}]*$|` +
    `[${SPACE}]*<ide_selection>[\\s\\S]*</ide_selection>[${SPACE}]*$)`,
  "u",
);
// The formats Python 3.10 `datetime.fromisoformat` accepts after the SDK
// rewrites a trailing "Z" to "+00:00". Later Pythons accept more.
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2})(?:\.(\d{3}|\d{6}))?)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Python `_iso_to_epoch_ms`, including its float truncation. */
export function isoToEpochMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = ISO.exec(value);
  if (!match) return undefined;
  const [y, mo, d, h, mi, s] = match
    .slice(1, 7)
    .map((part) => (part === undefined ? 0 : Number(part)));
  const fraction = match[7] ?? "";
  const zone = match[8];
  const micro = Number(fraction.padEnd(6, "0"));
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || s > 59)
    return undefined;
  if (zone === undefined) {
    // Naive: local time. Python returns mktime seconds + microsecond / 1e6.
    const seconds = new Date(y, mo - 1, d, h, mi, s).getTime() / 1000;
    return Math.trunc((seconds + micro / 1e6) * 1000);
  }
  let offset = 0;
  if (zone !== "Z") {
    const [oh, om] = zone.slice(1).split(":").map(Number);
    if (oh > 23 || om > 59) return undefined;
    offset = (zone[0] === "-" ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  // Aware: Python divides whole microseconds since the epoch by 1e6.
  const us = (Date.UTC(y, mo - 1, d, h, mi, s) - offset) * 1000 + micro;
  return Math.trunc((us / 1e6) * 1000);
}

function stripPython(text: string): string {
  return text.replace(STRIP, "");
}

function textBlocks(entry: SessionStoreEntry): string[] {
  if (!isObject(entry.message)) return [];
  const content = entry.message.content;
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content
    .filter(
      (block) =>
        isObject(block) &&
        block.type === "text" &&
        typeof block.text === "string",
    )
    .map((block) => block.text as string);
}

function foldFirstPrompt(data: Data, entry: SessionStoreEntry): void {
  if (data.first_prompt_locked) return;
  if (entry.type !== "user") return;
  if (entry.isMeta === true || entry.isCompactSummary === true) return;
  const content = isObject(entry.message) ? entry.message.content : undefined;
  if (
    Array.isArray(content) &&
    content.some((block) => isObject(block) && block.type === "tool_result")
  ) {
    return;
  }
  for (const raw of textBlocks(entry)) {
    let result = stripPython(raw.replaceAll("\n", " "));
    if (!result) continue;
    const command = COMMAND.exec(result);
    if (command) {
      if (!data.command_fallback) data.command_fallback = command[1];
      continue;
    }
    if (SKIP.test(result)) continue;
    const characters = Array.from(result);
    if (characters.length > 200) {
      result = characters.slice(0, 200).join("").replace(STRIP_END, "") + "…";
    }
    data.first_prompt = result;
    data.first_prompt_locked = true;
    return;
  }
}

/**
 * Port of Python `fold_session_summary(...)["data"]`. Returns new data in
 * the stored (snake_case) shape; `previous` is not modified.
 */
export function foldSummary(
  previous: Data | undefined,
  entries: SessionStoreEntry[],
): Data {
  const data: Data = { ...previous };
  for (const entry of entries) {
    const ms = isoToEpochMs(entry.timestamp);
    if (!Object.hasOwn(data, "is_sidechain")) {
      data.is_sidechain = entry.isSidechain === true;
    }
    if (!Object.hasOwn(data, "created_at") && ms !== undefined) {
      data.created_at = ms;
    }
    if (
      !Object.hasOwn(data, "cwd") &&
      typeof entry.cwd === "string" &&
      entry.cwd
    ) {
      data.cwd = entry.cwd;
    }
    foldFirstPrompt(data, entry);
    for (const [source, target] of Object.entries(LAST_WINS)) {
      if (typeof entry[source] === "string") data[target] = entry[source];
    }
    if (entry.type === "tag") {
      if (typeof entry.tag === "string" && entry.tag) data.tag = entry.tag;
      else delete data.tag;
    }
  }
  return data;
}

/** Stored summary data -> the camelCase data the TypeScript SDK reads. */
export function toSdkSummary(data: Data): Data {
  const result: Data = {};
  for (const [name, value] of Object.entries(data)) {
    result[SDK_NAMES[name] ?? name] = value;
  }
  if (result.createdAt !== undefined) {
    try {
      result.createdAt = safeInteger(result.createdAt as Integer);
    } catch {
      delete result.createdAt;
    }
  }
  return result;
}
