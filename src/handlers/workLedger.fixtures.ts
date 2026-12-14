/** Chat messages for the work ledger tests: calls, results, and the wifi session */

import type { Message } from "@/types/conversation";
import { formatToolResult } from "./mcpToolHandler";

export const WORKSPACE = String.raw`C:\Users\me\wifi`;

let id = 0;

export const call = (
  tool: string,
  args: Record<string, unknown>,
  server = "filesystem"
) =>
  `<tool_call>\n<server>${server}</server>\n<tool>${tool}</tool>\n<arguments>${JSON.stringify(args)}</arguments>\n</tool_call>`;

export const assistant = (...calls: string[]): Message => ({
  id: String(id++),
  role: "assistant",
  content: calls.join("\n"),
  timestamp: new Date(),
});

/** A tool-result message as mcpMessageHandler stores it */
export const result = (
  tool: string,
  outcome: {
    success: boolean;
    data?: unknown;
    error?: string;
    blocked?: boolean;
  },
  target?: string,
  content?: string
): Message => ({
  id: String(id++),
  role: "user",
  content:
    content ??
    formatToolResult(
      { serverName: "filesystem", tool, arguments: {} },
      outcome
    ),
  timestamp: new Date(),
  toolResult: {
    tool,
    serverName: "filesystem",
    success: outcome.success,
    blocked: outcome.blocked,
    target,
  },
});

export const text = (value: string) => ({
  success: true,
  data: { content: [{ type: "text", text: value }] },
});

export const user = (content: string): Message => ({
  id: String(id++),
  role: "user",
  content,
  timestamp: new Date(),
});

// The wifi session, 2026-09-27/28: one edit applied, one never matched -
// and the model went on to say both fixes were applied
export const freeData = { oldText: "function FreeData($p) {", newText: "..." };

export const guid = {
  oldText:
    "# --- 2. Enum interfaces (correct signature: pReserved, out list ptr) ---\n$list = 0",
  newText: "...",
};

export const session: Message[] = [
  user("apply these fixes"),
  assistant(call("edit_file", { path: "set-radio.ps1", edits: [freeData] })),
  result("edit_file", text("```diff\n+ fixed\n```"), "set-radio.ps1"),
  assistant(call("edit_file", { path: "set-radio.ps1", edits: [guid] })),
  result(
    "edit_file",
    { success: false, error: "Could not find exact match for edit:\n# --- 2." },
    "set-radio.ps1"
  ),
  assistant(call("edit_file", { path: "set-radio.ps1", edits: [guid] })),
  result(
    "edit_file",
    { success: false, error: "Could not find exact match" },
    "set-radio.ps1",
    "This exact call (edit_file) already failed in this turn and would fail the same way, so it was not run again."
  ),
  user("document them and proceed"),
  assistant(
    call("write_file", { path: `${WORKSPACE}\\FIXES.md`, content: "x" })
  ),
  result("write_file", text("Successfully wrote"), `${WORKSPACE}\\FIXES.md`),
  assistant(
    call(
      "run_command",
      { command: "powershell -File set-radio.ps1", reason: "Runs it" },
      "terminal"
    ),
    call(
      "run_command",
      { command: "powershell -File diag.ps1", reason: "Runs it" },
      "terminal"
    )
  ),
  result(
    "run_command",
    text("Exit code 1 · 1.0 s\nSelect-Object : A parameter cannot be found")
  ),
  result(
    "run_command",
    text(
      "Exit code 0 · 1.6 s\nERR: 404\n\n[Exit code 0, but 3 lines of the output look like failures. ...]"
    )
  ),
];
