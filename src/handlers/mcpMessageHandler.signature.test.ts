import { describe, expect, it, vi } from "vitest";
import {
  callSignature,
  callTarget,
  canonicalPath,
  failureSignature,
  processMCPToolCalls,
  tracebackPlace,
} from "./mcpMessageHandler";
import type { Message } from "../hooks/useLlama";

// Seen in the app, 2026-09-22: "read the index and find bugs" read
// {"path":"index.html"} and then {"path":"C:\...\EXPERIMENT\index.html"},
// and the repeat check treated them as different calls.
describe("callSignature on Windows paths", () => {
  const ws = String.raw`C:\Users\me\Projects\EXPERIMENT`;
  const call = (path: string) => ({
    serverName: "filesystem",
    tool: "read_text_file",
    arguments: { path },
  });

  it("treats relative and absolute paths to the same file as one call", () => {
    const relative = callSignature(call("index.html"), ws, "windows");
    expect(
      callSignature(call(String.raw`${ws}\index.html`), ws, "windows")
    ).toBe(relative);
    expect(callSignature(call("./index.html"), ws, "windows")).toBe(relative);
    const forwardSlashes = ws.split("\\").join("/");
    expect(
      callSignature(call(`${forwardSlashes}/INDEX.html`), ws, "windows")
    ).toBe(relative);
  });

  it("treats '.' as the workspace itself", () => {
    const listing = (path: string) => ({
      serverName: "filesystem",
      tool: "list_directory",
      arguments: { path },
    });
    expect(callSignature(listing("."), ws, "windows")).toBe(
      callSignature(listing(ws), ws, "windows")
    );
  });

  it("keeps different files and different tools apart", () => {
    expect(callSignature(call("a.md"), ws, "windows")).not.toBe(
      callSignature(call("b.md"), ws, "windows")
    );
    expect(callSignature(call("a.md"), ws, "windows")).not.toBe(
      callSignature({ ...call("a.md"), tool: "get_file_info" }, ws, "windows")
    );
  });

  it("answers the relative-then-absolute reread from memory", async () => {
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "" });
    const read = (path: string) =>
      `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>${JSON.stringify({ path })}</arguments>\n</tool_call>`;
    const onToolCallDetected = vi
      .fn()
      .mockResolvedValue({ success: true, data: "<html>" });
    const continueConversation = vi
      .fn()
      .mockResolvedValueOnce(read(String.raw`${ws}\index.html`))
      .mockResolvedValueOnce("Found two bugs.");

    await processMCPToolCalls(
      {
        id: "r",
        role: "assistant",
        content: read("index.html"),
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage: vi.fn(),
        continueConversation,
        workspaceFolder: ws,
      }
    );

    expect(onToolCallDetected).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe("callTarget", () => {
  it("is the role for a delegation", () => {
    expect(
      callTarget({
        serverName: "agents",
        tool: "delegate",
        arguments: { role: " Coder ", task: "x" },
      })
    ).toBe("coder");
    expect(
      callTarget({
        serverName: "agents",
        tool: "delegate",
        arguments: { task: "x" },
      })
    ).toBeUndefined();
  });
  it("is still the path, query, url or command for other tools", () => {
    expect(
      callTarget({
        serverName: "filesystem",
        tool: "read_text_file",
        arguments: { path: "/a" },
      })
    ).toBe("/a");
    expect(
      callTarget({
        serverName: "terminal",
        tool: "run_command",
        arguments: { command: "ls" },
      })
    ).toBe("ls");
  });
});

describe("callSignature on Linux and macOS paths", () => {
  const ws = "/home/me/projects/app";
  const call = (path: string, tool = "read_text_file") => ({
    serverName: "filesystem",
    tool,
    arguments: { path },
  });
  const sig = (path: string, tool?: string) =>
    callSignature(call(path, tool), ws, "linux");

  it("treats relative and absolute paths to the same file as one call", () => {
    const relative = sig("index.html");
    expect(sig(`${ws}/index.html`)).toBe(relative);
    expect(sig("./index.html")).toBe(relative);
    expect(sig("src/../index.html")).toBe(relative);
    expect(sig(`${ws}//index.html`)).toBe(relative);
  });

  it("treats '.' as the workspace itself", () => {
    expect(sig(".", "list_directory")).toBe(sig(ws, "list_directory"));
    expect(sig(`${ws}/`, "list_directory")).toBe(sig(ws, "list_directory"));
  });

  it("keeps files whose names differ only in case apart", () => {
    expect(sig("README.md")).not.toBe(sig("readme.md"));
  });

  it("keeps different files and different tools apart", () => {
    expect(sig("a.md")).not.toBe(sig("b.md"));
    expect(sig("a.md")).not.toBe(sig("a.md", "get_file_info"));
  });

  it("does not let '..' climb out of the root", () => {
    expect(canonicalPath("/../../etc/passwd", ws, "linux")).toBe("/etc/passwd");
  });
});

describe("the same error again", () => {
  // LFM3 1.7B's crash in the complex task (2026-11-10)
  const crash = (seconds: string) =>
    `Exit code 1 · ${seconds} s\nTraceback (most recent call last):\n  File "/p/kitplan.py", line 264, in <module>\n    main()\n  File "/p/kitplan.py", line 109, in build_parser\n    subparsers.add_parser("summary", dest="x")\n  File "/usr/lib/python3.14/argparse.py", line 1269, in add_parser\n    raise ValueError(f'conflicting subparser: {name}')\nValueError: conflicting subparser: summary`;

  it("reads the failure and where the project's code raised it", () => {
    expect(failureSignature(crash("0.1"))).toBe(failureSignature(crash("0.3")));
    expect(failureSignature("Exit code 0 · 0.1 s\nok")).toBeNull();
    expect(tracebackPlace(crash("0.1"))).toBe("line 109 of kitplan.py");
  });

  it("says so when a command ends with the same error and nothing was edited", async () => {
    const call = (tool: string, args: Record<string, unknown>) =>
      `<tool_call>\n<server>terminal</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;
    const replies = [
      call("run_command", {
        command: "python3 kitplan.py F search water",
        reason: "try",
      }),
      call("edit_file", {
        path: "/p/kitplan.py",
        edits: [{ oldText: "a", newText: "b" }],
      }),
      call("run_command", {
        command: "python3 kitplan.py F missing 1 3",
        reason: "try",
      }),
      "Done.",
    ];
    const onToolCallDetected = vi.fn(async (c: { tool: string }) =>
      c.tool === "run_command"
        ? { success: true, data: crash("0.1") }
        : { success: true, data: "Edited." }
    );
    const addMessage = vi.fn();
    let n = 0;
    await processMCPToolCalls(
      {
        id: "a-same-error",
        role: "assistant",
        content: call("run_command", {
          command: "python3 kitplan.py F summary",
          reason: "try",
        }),
        timestamp: new Date(),
      },
      {
        onToolCallDetected,
        addMessage,
        continueConversation: vi.fn(async () => replies[n++] ?? "Done."),
        maxToolRounds: 6,
      }
    );
    const results = addMessage.mock.calls
      .map((c) => (c[0] as Message).content)
      .filter((t) => t.includes("<tool_result"));
    expect(results[0]).not.toContain("same error");
    expect(results[1]).toContain("same error as an earlier command");
    expect(results[1]).toContain("raised at line 109 of kitplan.py");
    // After an edit the slate is clean
    expect(results[3]).not.toContain("same error");
  });
});
