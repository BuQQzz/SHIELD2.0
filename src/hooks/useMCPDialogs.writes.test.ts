import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useMCPDialogs } from "./useMCPDialogs";
import { useSettingsStore } from "@/store/settingsStore";
import { DEFAULT_SETTINGS } from "@/types/settings";
import type { ToolPolicy } from "./useToolPolicy";
import type { MCPToolResult } from "@/types/electron";

const WORKSPACE = String.raw`C:\Users\me\wifi`;

/** Auto-mode-like policy: everything runs except commands, which ask */
const policy: ToolPolicy = {
  advertisedTools: [
    {
      name: "write_file",
      description: "",
      serverName: "filesystem",
      parameters: [],
    },
    {
      name: "run_command",
      description: "",
      serverName: "terminal",
      parameters: [],
    },
  ],
  allows: () => true,
  decide: (call) => (call.name === "run_command" ? "ask" : "run"),
  isPlanning: false,
  mode: "auto",
};

const text = (value: string): MCPToolResult => ({
  success: true,
  data: { content: [{ type: "text", text: value }] },
});

const request = (tool: string, args: Record<string, unknown>) => ({
  serverName: "filesystem",
  tool,
  arguments: args,
});

// These tests use Windows paths and PowerShell commands, so the renderer is
// Windows here whatever the test machine is
beforeEach(() => {
  vi.stubGlobal("navigator", { platform: "Win32", userAgent: "" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useMCPDialogs - writes", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        mcp: { ...DEFAULT_SETTINGS.mcp, workspaceFolder: WORKSPACE },
      },
    });
  });
  afterEach(cleanup);

  const write = (path: string, content: string) =>
    request("write_file", { path, content });

  // 2026-09-28: Qwen3-Coder copied a removal note from its trimmed history
  // into write_file and replaced a working script.js, then PLAN.md, with it
  it("refuses to write one of SHIELD's removal notes into a file", async () => {
    const callTool = vi.fn(async () => text("Successfully wrote"));
    const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));
    let outcome: MCPToolResult | undefined;
    await act(async () => {
      outcome = await result.current.handleToolCallRequest(
        write("PLAN.md", "[2,450 characters, cleared to save space]")
      );
    });
    expect(outcome?.success).toBe(false);
    expect(outcome?.error).toMatch(
      /^Not run: the text you sent is SHIELD's note/
    );
    expect(callTool).not.toHaveBeenCalled();
  });

  /** A 10,388-character script of distinct lines */
  const script = Array.from(
    { length: 400 },
    (_, i) => `const value${i} = compute(${i});`
  ).join("\n");

  it("sends a rewrite of a sizeable existing file back once", async () => {
    const callTool = vi.fn(async (call: { tool: string }) =>
      call.tool === "get_file_info"
        ? text("size: 10388\nisFile: true")
        : call.tool === "read_text_file"
          ? text(script)
          : text("Successfully wrote")
    );
    const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));

    let first: MCPToolResult | undefined;
    await act(async () => {
      first = await result.current.handleToolCallRequest(
        write("script.js", "// new")
      );
    });
    expect(first?.success).toBe(false);
    expect(first?.error).toMatch(
      /^Not run: script\.js already exists \(10,388 characters\)\. To add to its end, use append_file/
    );
    expect(callTool.mock.calls.map((c) => c[0].tool)).toEqual([
      "get_file_info",
    ]);

    // sent again keeping the file's lines: it goes through
    let second: MCPToolResult | undefined;
    await act(async () => {
      second = await result.current.handleToolCallRequest(
        write("script.js", `${script}\nexport { value0 };`)
      );
    });
    expect(second?.success).toBe(true);
    expect(callTool.mock.calls.at(-1)?.[0].tool).toBe("write_file");
  });

  it("writes the text it holds when the rewrite is confirmed", async () => {
    const written: unknown[] = [];
    const callTool = vi.fn(
      async (call: { tool: string; arguments: Record<string, unknown> }) => {
        if (call.tool === "write_file") written.push(call.arguments.content);
        return call.tool === "get_file_info"
          ? text("size: 10388\nisFile: true")
          : call.tool === "read_text_file"
            ? text(script)
            : text("Successfully wrote");
      }
    );
    const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));
    const send = async (content: string) => {
      let outcome: MCPToolResult | undefined;
      await act(async () => {
        outcome = await result.current.handleToolCallRequest(
          write("script.js", content)
        );
      });
      return outcome;
    };
    const rewritten = `${script}\nexport { value0 };`;
    expect((await send(rewritten))?.error).toContain(
      "the content USE_HELD_TEXT"
    );
    expect((await send("USE_HELD_TEXT"))?.success).toBe(true);
    expect(written).toEqual([rewritten]);

    // Written once: the text is gone, and the file is never blanked
    for (const nothing of ["", "USE_HELD_TEXT"]) {
      const again = await send(nothing);
      expect(again?.success).toBe(false);
      expect(again?.error).toContain("not holding any text for script.js");
    }
    expect(written).toHaveLength(1);
  });

  it.each([
    ["cut short", script.slice(0, 7000)],
    // Qwen3.8 IQ1_M retyped a 6,101-character file at 6,500, changing lines
    ["retyped at its size", script.replace(/compute/g, "computed")],
  ])(
    "asks the user about a resent rewrite of a file %s, even in Auto",
    async (_, content) => {
      const callTool = vi.fn(async (call: { tool: string }) =>
        call.tool === "get_file_info"
          ? text("size: 10388\nisFile: true")
          : call.tool === "read_text_file"
            ? text(script)
            : text("Successfully wrote")
      );
      const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));
      const rewrite = write("script.js", content);
      await act(async () => {
        await result.current.handleToolCallRequest(rewrite);
      });
      act(() => {
        void result.current.handleToolCallRequest(rewrite);
      });
      await waitFor(() => expect(result.current.pendingRequest).not.toBeNull());
      expect(callTool.mock.calls.map((c) => c[0].tool)).not.toContain(
        "write_file"
      );
      act(() => result.current.handleDeny());
    }
  );

  it("writes a new or small file at once", async () => {
    const callTool = vi.fn(
      async (call: { tool: string; arguments: { path?: string } }) =>
        call.tool === "get_file_info"
          ? call.arguments.path === "small.js"
            ? text("size: 800")
            : ({
                success: false,
                error: "ENOENT: no such file",
              } as MCPToolResult)
          : text("Successfully wrote")
    );
    const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));
    for (const path of ["new.js", "small.js"]) {
      let outcome: MCPToolResult | undefined;
      await act(async () => {
        outcome = await result.current.handleToolCallRequest(write(path, "x"));
      });
      expect(outcome?.success).toBe(true);
    }
  });
});

describe("useMCPDialogs - AGENTS.md", () => {
  afterEach(cleanup);

  // AGENTS.md is read into every later session: the user sees each change
  it("asks before writing it even in Auto, with the text to read", async () => {
    const callTool = vi.fn(async (call: { tool: string }) =>
      call.tool === "get_file_info"
        ? ({ success: false, error: "ENOENT" } as MCPToolResult)
        : text("Successfully wrote")
    );
    const { result } = renderHook(() => useMCPDialogs({ callTool, policy }));
    act(() => {
      void result.current.handleToolCallRequest(
        request("write_file", {
          path: "AGENTS.md",
          content: "# Repository Guidelines",
        })
      );
    });
    await waitFor(() => expect(result.current.pendingRequest).not.toBeNull());
    expect(result.current.pendingRequest).toMatchObject({
      instructionsFile: true,
      proposed: "# Repository Guidelines",
    });
    // "Allow for session" does not carry over to later writes
    await act(async () => {
      await result.current.handleApprove(true);
    });
    act(() => {
      void result.current.handleToolCallRequest(
        request("write_file", { path: "AGENTS.md", content: "v2" })
      );
    });
    await waitFor(() => expect(result.current.pendingRequest).not.toBeNull());
    act(() => result.current.handleDeny());
  });
});
