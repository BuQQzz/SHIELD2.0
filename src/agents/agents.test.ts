import { describe, expect, it } from "vitest";
import {
  checkToolUse,
  isTestFile,
  ORCHESTRATOR_PROMPT,
  roleSpec,
} from "./roles";
import { DELEGATE_TOOL } from "./delegate";

describe("isTestFile", () => {
  it.each([
    "test.sh",
    "tests/helpers.py",
    "src/add.test.js",
    "src/add.spec.ts",
    "test_add.py",
    "add_test.go",
    "/home/me/app/__tests__/a.js",
    "C:\\app\\tests\\a.js",
  ])("is a test: %s", (path) => expect(isTestFile(path)).toBe(true));

  it.each([
    "add.sh",
    "src/latest.js",
    "contest.py",
    "src/attestation.ts",
    "README.md",
  ])("is not a test: %s", (path) => expect(isTestFile(path)).toBe(false));
});

describe("checkToolUse", () => {
  const call = (tool: string, args: Record<string, unknown> = {}) => ({
    tool,
    arguments: args,
  });

  it("lets the coder do everything but delegate", () => {
    expect(
      checkToolUse("coder", call("edit_file", { path: "a.js" }))
    ).toBeNull();
    expect(
      checkToolUse("coder", call("write_file", { path: "a.js" }))
    ).toBeNull();
    expect(
      checkToolUse("coder", call("run_command", { command: "npm test" }))
    ).toBeNull();
    expect(checkToolUse("coder", call("delegate"))).toContain("orchestrator");
  });

  it("lets the tester change test files only, and never move or delete", () => {
    expect(
      checkToolUse("tester", call("write_file", { path: "/p/test_add.py" }))
    ).toBeNull();
    expect(
      checkToolUse("tester", call("edit_file", { path: "/p/tests/a.js" }))
    ).toBeNull();
    expect(
      checkToolUse("tester", call("edit_file", { path: "/p/add.py" }))
    ).toContain("not one");
    expect(
      checkToolUse("tester", call("write_file", { path: "/p/latest.js" }))
    ).toContain("not one");
    expect(
      checkToolUse(
        "tester",
        call("move_file", { source: "/p/test.sh", destination: "/p/x" })
      )
    ).toContain("only create or change test files");
    expect(
      checkToolUse("tester", call("delete_file", { path: "/p/test.sh" }))
    ).toContain("only create or change test files");
    expect(
      checkToolUse("tester", call("read_text_file", { path: "/p/add.py" }))
    ).toBeNull();
    expect(
      checkToolUse("tester", call("run_command", { command: "pytest -q" }))
    ).toBeNull();
  });

  it("lets the reviewer read, and run only commands that read", () => {
    expect(
      checkToolUse("reviewer", call("read_text_file", { path: "/p/a.js" }))
    ).toBeNull();
    expect(
      checkToolUse(
        "reviewer",
        call("search_files", { path: "/p", pattern: "x" })
      )
    ).toBeNull();
    expect(
      checkToolUse("reviewer", call("run_command", { command: "git diff" }))
    ).toBeNull();
    expect(
      checkToolUse("reviewer", call("run_command", { command: "npm test" }))
    ).toContain("only run commands that read");
    expect(
      checkToolUse("reviewer", call("write_file", { path: "/p/a.js" }))
    ).toContain("cannot change anything");
    expect(
      checkToolUse("reviewer", call("edit_file", { path: "/p/a.js" }))
    ).toContain("cannot change anything");
  });

  it("treats an unknown tool as a change, as the permission modes do", () => {
    expect(checkToolUse("reviewer", call("mystery_tool"))).toContain(
      "cannot change anything"
    );
    expect(
      checkToolUse("tester", call("mystery_tool", { path: "test.sh" }))
    ).toContain("only create or change test files");
  });

  it("always lets agents leave team notes", () => {
    for (const role of ["coder", "tester", "reviewer"] as const) {
      expect(
        checkToolUse(role, call("add_team_note", { text: "x" }))
      ).toBeNull();
    }
  });
});

describe("roles", () => {
  it("names the role, the checkpoint and the hand-off format in every agent prompt", () => {
    for (const role of ["coder", "tester", "reviewer"] as const) {
      const spec = roleSpec(role);
      expect(spec.prompt).toContain(`the ${role} of a small team`);
      expect(spec.prompt).toContain("[Context: 42% used]");
      expect(spec.prompt).toContain("STATUS: DONE | PARTIAL | BLOCKED");
      expect(spec.maxRounds).toBeGreaterThan(0);
    }
    expect(roleSpec("tester").maxCommands).toBeLessThanOrEqual(
      roleSpec("coder").maxCommands
    );
  });

  // The user (2026-10-22): "the agent replying that it cannot do code or
  // edit files is misleading. it should just work and spawn agents if needed"
  it("keeps the orchestrator from telling the user it cannot touch files", () => {
    expect(ORCHESTRATOR_PROMPT).toContain(
      "never say that you cannot read, edit or run something"
    );
    expect(ORCHESTRATOR_PROMPT).toContain("never mention delegating");
    expect(ORCHESTRATOR_PROMPT).toContain('Say "I"');
  });

  // The 27B sent a coder to a read-only question (2026-10-22); a question
  // goes to the reviewer, which has to be able to answer one
  it("sends questions about the files to the reviewer, who answers them", () => {
    expect(ORCHESTRATOR_PROMPT).toContain(
      "goes to the reviewer, never the coder"
    );
    expect(roleSpec("reviewer").prompt).toContain(
      "If the task is a question about the project"
    );
    expect(DELEGATE_TOOL.description).toContain("answers questions");
  });

  it("tells the orchestrator to delegate only what the request needs", () => {
    expect(ORCHESTRATOR_PROMPT).toContain("never for the sake of it");
    expect(ORCHESTRATOR_PROMPT).toContain("needs no agent: answer it yourself");
    expect(ORCHESTRATOR_PROMPT).toContain("the user's own words");
  });

  it("tells the orchestrator to work through the team, and how to continue a PARTIAL", () => {
    expect(ORCHESTRATOR_PROMPT).toContain("you do not touch files yourself");
    expect(ORCHESTRATOR_PROMPT).toContain("continue_from");
    expect(ORCHESTRATOR_PROMPT).toContain("Checked by SHIELD");
    expect(ORCHESTRATOR_PROMPT).toContain(
      "Never say what a reviewer or tester found"
    );
  });
});
