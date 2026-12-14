import { beforeEach, describe, expect, it } from "vitest";
import {
  forgetLedgerSent,
  ledgerEntries,
  ledgerNote,
  MAX_LEDGER_ENTRIES,
  modelWrittenFiles,
  takeLedgerNote,
} from "./workLedger";
import {
  WORKSPACE,
  assistant,
  call,
  result,
  session,
  text,
  user,
} from "./workLedger.fixtures";

describe("ledgerEntries", () => {
  it("records each change and command as it turned out", () => {
    expect(ledgerEntries(session, WORKSPACE)).toEqual([
      "edited set-radio.ps1",
      'edit of set-radio.ps1 FAILED - nothing changed (Could not find exact match for edit:); it tried to replace text starting "# --- 2. Enum interfaces (correct signature: pReserved, o..."',
      "wrote FIXES.md",
      "ran `powershell -File set-radio.ps1` - exit 1",
      "ran `powershell -File diag.ps1` - exit 0, but 3 lines looked like failures",
    ]);
  });

  it("leaves out reads, web searches and calls bounced before running", () => {
    const messages = [
      assistant(call("read_text_file", { path: "a.ps1" })),
      result("read_text_file", text("contents"), "a.ps1"),
      assistant(call("run_command", { command: "npm test" }, "terminal")),
      result("run_command", {
        success: false,
        error:
          'Not run: a command that needs the user\'s approval must include "reason"',
      }),
    ];
    expect(ledgerEntries(messages)).toEqual([]);
  });

  it("says what the user declined and what a mode kept from happening", () => {
    const messages = [
      assistant(
        call("delete_file", { path: "old.ps1" }),
        call("write_file", { path: "plan.md", content: "x" })
      ),
      result(
        "delete_file",
        { success: false, error: "User denied permission" },
        "old.ps1"
      ),
      result(
        "write_file",
        {
          success: false,
          blocked: true,
          error:
            "Plan mode: 'write_file' was NOT executed and has been recorded as a step in your plan.",
        },
        "plan.md"
      ),
      assistant(
        call("run_command", { command: "npm run dev", reason: "x" }, "terminal")
      ),
      result("run_command", {
        success: false,
        error: "Stopped after 120 s: the command did not finish.",
      }),
    ];
    expect(ledgerEntries(messages)).toEqual([
      "delete of old.ps1 - declined by the user, not done",
      "write of plan.md - planned only, not done",
      "`npm run dev` - did not finish: Stopped after 120 s: the command did not finish.",
    ]);
  });

  it("counts a change repeated in a row instead of listing it again", () => {
    const write = () => [
      assistant(call("write_file", { path: "a.md", content: "x" })),
      result("write_file", text("ok"), "a.md"),
    ];
    expect(ledgerEntries([...write(), ...write(), ...write()])).toEqual([
      "wrote a.md (3 times)",
    ]);
  });
});

describe("ledgerNote", () => {
  it("is empty without entries", () => {
    expect(ledgerNote([])).toBe("");
  });

  it("puts the record above the model's own replies", () => {
    const note = ledgerNote(["edited a.ps1"]);
    expect(note).toMatch(/^\[SHIELD's record of the changes and commands/);
    expect(note).toContain("not from your replies");
    expect(note).toContain("this record is right");
    expect(note).toMatch(/\n- edited a\.ps1\]$/);
  });

  it("keeps the latest entries and counts the rest", () => {
    const entries = Array.from(
      { length: MAX_LEDGER_ENTRIES + 3 },
      (_, i) => `wrote f${i}.md`
    );
    const note = ledgerNote(entries);
    expect(note).toContain("- (3 earlier entries not listed)");
    expect(note).not.toContain("wrote f2.md\n");
    expect(note).toContain(`wrote f${MAX_LEDGER_ENTRIES + 2}.md`);
  });
});

describe("takeLedgerNote", () => {
  beforeEach(() => forgetLedgerSent());

  it("sends the record once, and again only when it changes", () => {
    const first = takeLedgerNote("c1", session, WORKSPACE);
    expect(first).toContain("edit of set-radio.ps1 FAILED");
    expect(takeLedgerNote("c1", session, WORKSPACE)).toBe("");

    const more = [
      ...session,
      assistant(call("write_file", { path: "b.md", content: "x" })),
      result("write_file", text("ok"), "b.md"),
    ];
    expect(takeLedgerNote("c1", more, WORKSPACE)).toContain("wrote b.md");
  });

  it("sends it again after the model's history is rebuilt", () => {
    takeLedgerNote("c1", session, WORKSPACE);
    forgetLedgerSent("c1");
    expect(takeLedgerNote("c1", session, WORKSPACE)).not.toBe("");
  });

  it("sends nothing for a conversation without changes or commands", () => {
    expect(takeLedgerNote("c2", [user("hi")], WORKSPACE)).toBe("");
  });
});

describe("modelWrittenFiles", () => {
  it("lists what the model wrote or edited, not what failed or repeated", () => {
    expect(modelWrittenFiles(session)).toEqual([
      "set-radio.ps1",
      `${WORKSPACE}\\FIXES.md`,
    ]);
  });
});
