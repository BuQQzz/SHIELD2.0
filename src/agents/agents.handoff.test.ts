import { describe, expect, it } from "vitest";
import { toolsForRole } from "./roles";
import type { ToolDefinition } from "../types/prompts";
import {
  describeWork,
  handoffNote,
  parseHandoff,
  stripHandoff,
} from "./handoff";

describe("parseHandoff", () => {
  const block = `Fixed it.

HANDOFF
STATUS: PARTIAL
DONE: added add.sh
  wrote test_add.sh
IN PROGRESS: wiring the sub command
NEXT: implement sub in add.sh, then run ./test_add.sh
NOTES: bash 5 only`;

  it("reads every field, including continuation lines", () => {
    expect(parseHandoff(block)).toEqual({
      found: true,
      status: "PARTIAL",
      done: "added add.sh\nwrote test_add.sh",
      inProgress: "wiring the sub command",
      next: "implement sub in add.sh, then run ./test_add.sh",
      notes: "bash 5 only",
    });
  });

  it("is lenient about markdown", () => {
    const parsed = parseHandoff(
      "## HANDOFF\n**STATUS:** done\n**DONE:** all of it\n**NEXT:** nothing"
    );
    expect(parsed).toMatchObject({
      found: true,
      status: "DONE",
      done: "all of it",
      next: "nothing",
    });
  });

  it("takes the last block when there are several", () => {
    const parsed = parseHandoff(
      "HANDOFF\nSTATUS: PARTIAL\nNEXT: a\n\nmore work\n\nHANDOFF\nSTATUS: DONE\nNEXT: b"
    );
    expect(parsed.status).toBe("DONE");
    expect(parsed.next).toBe("b");
  });

  it("reports no block, and an unreadable status, plainly", () => {
    expect(parseHandoff("All done, tests pass.").found).toBe(false);
    expect(
      parseHandoff("HANDOFF\nSTATUS: kind of\nDONE: x").status
    ).toBeUndefined();
  });

  it("strips the block from the reply", () => {
    expect(stripHandoff(block)).toBe("Fixed it.");
    expect(stripHandoff("no block here")).toBe("no block here");
  });
});

describe("handoffNote", () => {
  it("gives a fresh agent the narrative and SHIELD's facts, and warns the notes may be incomplete", () => {
    const note = handoffNote({
      fromRole: "coder",
      status: "PARTIAL",
      parsed: {
        found: true,
        status: "PARTIAL",
        done: "add.sh",
        inProgress: "",
        next: "write sub",
        notes: "",
      },
      work: {
        files: [{ path: "add.sh", action: "written", ok: true }],
        commands: [{ command: "./test.sh", exitCode: 1, suspectLines: 0 }],
        refused: [],
      },
    });
    expect(note).toContain("previous coder stopped with status PARTIAL");
    expect(note).toContain("DONE: add.sh");
    expect(note).toContain("NEXT: write sub");
    expect(note).not.toContain("IN PROGRESS");
    expect(note).toContain("- files: add.sh written");
    expect(note).toContain("./test.sh -> exit 1");
    expect(note).toContain("do not assume the notes are complete");
  });
});

describe("describeWork", () => {
  it("says plainly when nothing was done, and flags failures", () => {
    expect(describeWork({ files: [], commands: [], refused: [] })).toEqual([
      "- files: none changed",
      "- commands: none run",
    ]);
    const lines = describeWork({
      files: [{ path: "a.js", action: "edited", ok: false }],
      commands: [{ command: "npm test", exitCode: 0, suspectLines: 2 }],
      refused: ["tester may only change test files"],
    });
    expect(lines[0]).toBe("- files: a.js edited (FAILED)");
    expect(lines[1]).toContain("exit 0 (2 output lines looked like failures)");
    expect(lines[2]).toContain("refused: tester may only change test files");
  });

  it("says when an edit changed checks already in a test file", () => {
    const lines = describeWork({
      files: [
        { path: "test_calc.py", action: "edited", ok: true, changedChecks: 3 },
      ],
      commands: [],
      refused: [],
    });
    expect(lines[0]).toBe(
      "- files: test_calc.py edited (changed 3 existing test checks: tell the user)"
    );
  });
});

describe("toolsForRole", () => {
  const def = (name: string): ToolDefinition => ({
    name,
    description: name,
    serverName: "filesystem",
    parameters: [],
  });
  const ALL = [
    "read_text_file",
    "list_directory",
    "search_files",
    "write_file",
    "edit_file",
    "create_directory",
    "move_file",
    "delete_file",
    "run_command",
    "web_search",
    "search_memory",
    "update_plan",
    "delegate",
  ].map(def);
  const namesFor = (role: "coder" | "tester" | "reviewer") =>
    toolsForRole(role, ALL).map((t) => t.name);

  it("never shows workers the orchestrator's or the chat's tools", () => {
    for (const role of ["coder", "tester", "reviewer"] as const) {
      for (const hidden of [
        "delegate",
        "update_plan",
        "web_search",
        "search_memory",
      ]) {
        expect(namesFor(role)).not.toContain(hidden);
      }
    }
  });

  it("shows the coder every project tool", () => {
    expect(namesFor("coder")).toEqual([
      "read_text_file",
      "list_directory",
      "search_files",
      "write_file",
      "edit_file",
      "create_directory",
      "move_file",
      "delete_file",
      "run_command",
    ]);
  });

  it("shows the tester what it may use: reads, test-file writes, commands", () => {
    expect(namesFor("tester")).toEqual([
      "read_text_file",
      "list_directory",
      "search_files",
      "write_file",
      "edit_file",
      "create_directory",
      "run_command",
    ]);
  });

  it("shows the reviewer reads and commands only", () => {
    expect(namesFor("reviewer")).toEqual([
      "read_text_file",
      "list_directory",
      "search_files",
      "run_command",
    ]);
  });
});
