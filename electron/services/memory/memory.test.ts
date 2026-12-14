// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  entriesOf,
  ftsQuery,
  notDoneLines,
  queryTerms,
  recordLinesFor,
  type MemoryConversation,
} from "./memoryEntries";

const envelope = (tool: string, body: string, error = false) =>
  `<tool_result trusted="false">\n<tool>${tool}</tool>\n${error ? `<error>${body}</error>` : `<result>\n${body}\n</result>`}\n</tool_result>`;

const wifi: MemoryConversation = {
  id: "conv-wifi",
  title: "Folder Contents Inquiry",
  kind: "code",
  folder: String.raw`C:\Users\me\Continue\wifi`,
  createdAt: "2026-09-27T10:00:00Z",
  updatedAt: "2026-09-27T12:00:00Z",
  messages: [
    { role: "user", content: "look for bugs in the wifi radio scripts" },
    {
      role: "assistant",
      content:
        'Let me check.\n<tool_call>\n<server>filesystem</server>\n<tool>edit_file</tool>\n<arguments>{"path":"set-radio.ps1","edits":[]}</arguments>\n</tool_call>',
    },
    {
      role: "user",
      content: envelope(
        "edit_file",
        "Could not find exact match for edit: GUID section",
        true
      ),
      toolResult: {
        tool: "edit_file",
        target: "set-radio.ps1",
        success: false,
      },
    },
    {
      role: "assistant",
      content:
        "The GUID handling in set-radio.ps1 still uses the hardcoded netsh GUID.",
    },
  ],
};

const recipes: MemoryConversation = {
  id: "conv-food",
  title: "Dinner ideas",
  createdAt: "2026-09-20T18:00:00Z",
  updatedAt: "2026-09-20T18:05:00Z",
  messages: [
    { role: "user", content: "what can I cook with rice and beans" },
    { role: "assistant", content: "Rice and beans make a good burrito bowl." },
  ],
};

describe("entriesOf", () => {
  it("indexes requests, replies with the calls they made, and tool results", () => {
    const entries = entriesOf(wifi);
    expect(entries.map((e) => [e.id, e.role])).toEqual([
      ["conv-wifi#0", "user"],
      ["conv-wifi#1", "assistant"],
      ["conv-wifi#2", "tool"],
      ["conv-wifi#3", "assistant"],
      ["conv-wifi#record", "record"],
    ]);
    // What the session actually did, from the tools' results
    expect(entries[4]!.text).toBe(
      "SHIELD's record of what this session actually changed and ran, from the tools' results:\n- edit of set-radio.ps1 FAILED - nothing changed (Could not find exact match for edit: GUID section)"
    );
    expect(entries[1]!.text).toBe(
      "Let me check.\ncalled edit_file set-radio.ps1"
    );
    expect(entries[2]!.text).toBe(
      "edit_file set-radio.ps1 (failed)\nCould not find exact match for edit: GUID section"
    );
    expect(entries[0]!.kind).toBe("code");
    expect(entriesOf(recipes)[0]!.kind).toBe("chat");
  });
});

describe("the session's plan", () => {
  it("is indexed as it was left, open steps and all", () => {
    const entries = entriesOf({
      ...wifi,
      plan: {
        steps: [
          { step: "Fix the GUID section", status: "completed" },
          { step: "Test on the laptop", status: "pending" },
        ],
        note: "Waiting on the laptop",
        updatedAt: "2026-09-28T10:00:00Z",
        by: "model",
      },
    });
    const plan = entries.at(-1)!;
    expect([plan.id, plan.role]).toEqual(["conv-wifi#plan", "plan"]);
    expect(plan.text).toBe(
      "The session's plan, as it was left (1 of 2 steps still open):\n[x] Fix the GUID section\n[ ] Test on the laptop\nNote: Waiting on the laptop"
    );
    expect(plan.createdAt).toBe(Date.parse("2026-09-28T10:00:00Z"));
  });
});

describe("what is not indexed", () => {
  it("leaves out memory's own results, which only copy other entries", () => {
    const entries = entriesOf({
      ...recipes,
      id: "conv-recall",
      messages: [
        { role: "user", content: "what did we cook" },
        {
          role: "user",
          content: envelope("search_memory", "Memory matches for rice ..."),
          toolResult: { tool: "search_memory", success: true },
        },
      ],
    });
    expect(entries.map((e) => e.role)).toEqual(["user"]);
  });
});

describe("queryTerms", () => {
  it("keeps the words that say what to find, split like the index", () => {
    expect(queryTerms("Is the GUID fix in set-radio.ps1 applied?")).toEqual([
      "guid",
      "fix",
      "set",
      "radio",
      "ps1",
      "applied",
    ]);
    expect(queryTerms("is it ok?")).toEqual([]);
    expect(ftsQuery(['say "hi"'])).toBe('"say ""hi"""');
  });
});

describe("record lines", () => {
  const lines = [
    "edited set-radio.ps1",
    "edit of set-radio.ps1 FAILED - nothing changed (no match)",
    "ran `pwsh -File diag.ps1` - exit 0",
    "wrote FIXES.md",
    "delete of old.ps1 - declined by the user, not done",
  ];

  it("picks the lines about the files a message names", () => {
    expect(recordLinesFor(lines, "In set-radio.ps1, replace the GUID")).toEqual(
      [lines[0], lines[1]]
    );
    // A file named only inside a command is not a change to it
    expect(recordLinesFor(lines, "diag.ps1 has error handling")).toEqual([]);
    expect(recordLinesFor(lines, "no files here")).toEqual([]);
  });

  it("finds what was not done", () => {
    expect(notDoneLines(lines)).toEqual([lines[1], lines[4]]);
  });
});
