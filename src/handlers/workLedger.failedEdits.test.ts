import { describe, expect, it } from "vitest";
import {
  containsLines,
  failedEdits,
  isApplied,
  ledgerEntries,
  readFailedEditFiles,
  recordNoteFor,
} from "./workLedger";
import {
  WORKSPACE,
  assistant,
  call,
  guid,
  result,
  user,
} from "./workLedger.fixtures";

describe("checking failed edits against the file", () => {
  // set-radio.ps1 as it is: the GUID code the failed edit meant to replace
  const now = [
    "function FreeData($p) {",
    "    try { ... }",
    "}",
    "# --- 2. Enum interfaces (correct signature: pReserved, out list ptr) ---",
    "$list = 0",
  ].join("\r\n");
  const guidFix = {
    oldText: guid.oldText,
    newText: "# --- 2. Enum interfaces ---\n$list = 1",
  };
  const withFix = [
    user("fix the GUID"),
    assistant(call("edit_file", { path: "set-radio.ps1", edits: [guidFix] })),
    result(
      "edit_file",
      { success: false, error: "Could not find exact match for edit:" },
      "set-radio.ps1"
    ),
  ];

  it("finds each failed edit once", () => {
    expect(failedEdits([...withFix, ...withFix])).toEqual([
      {
        path: "set-radio.ps1",
        oldTexts: [guidFix.oldText],
        newTexts: [guidFix.newText],
      },
    ]);
  });

  it("matches lines the way the server does, ignoring indentation", () => {
    expect(containsLines("a\r\n    b\n\n c", "b\nc")).toBe(true);
    expect(containsLines("a\nb\nc", "a\nc")).toBe(false);
  });

  // 2026-09-28: asked "Is the GUID fix applied?", Qwen3-Coder read the file,
  // saw the old GUID code and answered "properly applied"
  it("says a failed change is still not in the file", async () => {
    const files = await readFailedEditFiles(withFix, async () => now);
    expect(isApplied(failedEdits(withFix)[0]!, files)).toBe(false);
    expect(ledgerEntries(withFix, WORKSPACE, files)[0]).toContain(
      "Checked just now: the file still does not have the new text, so this change is NOT in the file"
    );
  });

  it("says when a later call made the change after all", async () => {
    const files = await readFailedEditFiles(
      withFix,
      async () => `${now}\n# --- 2. Enum interfaces ---\n  $list = 1`
    );
    expect(ledgerEntries(withFix, WORKSPACE, files)[0]).toContain(
      "FAILED at first (Could not find exact match for edit:)"
    );
    expect(ledgerEntries(withFix, WORKSPACE, files)[0]).toContain(
      "but the file now has its new text"
    );
  });

  it("says nothing about the file when it could not be read", async () => {
    const files = await readFailedEditFiles(withFix, async () => null);
    expect(ledgerEntries(withFix, WORKSPACE, files)[0]).not.toContain(
      "Checked"
    );
  });

  describe("recordNoteFor", () => {
    const files = new Map([["set-radio.ps1", now]]);

    it("notes a reply that calls the missing change applied", () => {
      const note = recordNoteFor(
        "I can confirm that **the GUID fix has been properly applied** to `set-radio.ps1`.",
        withFix,
        files
      );
      expect(note).toBe(
        `SHIELD's record: This edit failed, and the file still does not have the change, whatever the reply says.\n- set-radio.ps1: replacing "${guid.oldText.split("\n")[0]!.slice(0, 57)}..."`
      );
    });

    it("says nothing when the reply names no such file or claims nothing", () => {
      expect(recordNoteFor("The GUID fix is applied.", withFix, files)).toBe(
        ""
      );
      expect(
        recordNoteFor(
          "set-radio.ps1 still has the old GUID code.",
          withFix,
          files
        )
      ).toBe("");
    });

    it("says nothing once the change is in the file", () => {
      const fixed = new Map([["set-radio.ps1", `${now}\n${guidFix.newText}`]]);
      expect(recordNoteFor("Fixed set-radio.ps1.", withFix, fixed)).toBe("");
    });
  });
});
