import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { runTurn } from "../examples/conversation.js";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: vi.fn() }));

function messages(...items: unknown[]): void {
  vi.mocked(query).mockReturnValue(
    (async function* () {
      for (const item of items) yield item as SDKMessage;
    })() as ReturnType<typeof query>,
  );
}

describe("local SDK conversation", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("returns the session ID and resumes it on the next turn", async () => {
    messages({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Remembered.",
      session_id: "session-one",
    });
    const first = await runTurn("Remember my test identifier.");
    expect(first).toEqual({ text: "Remembered.", sessionId: "session-one" });
    expect(vi.mocked(query).mock.calls[0][0].options).not.toHaveProperty(
      "resume",
    );

    messages({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Your identifier.",
      session_id: "session-one",
    });
    await runTurn("What was it?", first.sessionId);
    expect(vi.mocked(query).mock.calls[1][0].options).toMatchObject({
      resume: "session-one",
      persistSession: true,
    });
  });

  it("rejects an empty prompt before starting the SDK", async () => {
    await expect(runTurn(" \n")).rejects.toThrow("non-empty prompt");
    expect(query).not.toHaveBeenCalled();
  });

  it("surfaces an SDK execution failure", async () => {
    messages({
      type: "result",
      subtype: "error_during_execution",
      errors: ["Authentication failed."],
    });
    await expect(runTurn("Hello")).rejects.toThrow("Authentication failed.");
  });

  it("does not report an API error as a successful conversation", async () => {
    messages({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Rate limit reached.",
    });
    await expect(runTurn("Hello")).rejects.toThrow("Rate limit reached.");
  });

  it("rejects a stream that ends without a result", async () => {
    messages();
    await expect(runTurn("Hello")).rejects.toThrow("without a result");
  });

  it("passes the store on every turn and drains late mirror failures", async () => {
    const store = { append: vi.fn(), load: vi.fn() };
    messages(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Model succeeded",
        session_id: "session-one",
      },
      { type: "system", subtype: "mirror_error", error: "Write failed" },
    );
    await expect(runTurn("Hello", "session-one", store)).rejects.toThrow(
      "MongoDB mirror failed: Write failed",
    );
    expect(vi.mocked(query).mock.calls[0][0].options).toMatchObject({
      resume: "session-one",
      sessionStore: store,
    });
  });

  it.each([
    { error_code: "ENOSPC", lost: ["transcript"] },
    { error_code: "EDQUOT", lost: ["transcript", "global_config"] },
  ])("rejects late transcript loss: $error_code, $lost", async (event) => {
    messages(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Model succeeded",
        session_id: "session-one",
      },
      {
        type: "system",
        subtype: "session_writes_lost",
        ...event,
        transcript_session_ids: ["earlier-session", "session-one"],
      },
    );
    const outcome = runTurn("Hello");
    await expect(outcome).rejects.toThrow(
      `session_writes_lost (${event.error_code}): Local transcript writes were lost for sessions ["earlier-session","session-one"]`,
    );
    await expect(outcome).rejects.toThrow(
      "MongoDB may also have an incomplete transcript",
    );
  });

  it("warns about config-only loss without failing a successful turn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    messages(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Model succeeded",
        session_id: "session-one",
      },
      {
        type: "system",
        subtype: "session_writes_lost",
        error_code: "EDQUOT",
        lost: ["global_config"],
      },
    );
    await expect(runTurn("Hello")).resolves.toEqual({
      text: "Model succeeded",
      sessionId: "session-one",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "session_writes_lost (EDQUOT): Local configuration changes were not saved (global_config)",
      ),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("no transcript loss was reported"),
    );
  });
});
