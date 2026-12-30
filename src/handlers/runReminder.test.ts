import { describe, expect, it } from "vitest";
import {
  changedCodeFile,
  filesRun,
  runReminder,
  saidNotToRun,
} from "./runReminder";

describe("run reminder (g28 step 17)", () => {
  it("notes successful writes and edits of code files only", () => {
    expect(changedCodeFile("edit_file", { path: "/p/spend.py" }, true)).toBe(
      "spend.py"
    );
    expect(changedCodeFile("write_file", { path: "/p/app.js" }, true)).toBe(
      "app.js"
    );
    expect(
      changedCodeFile("edit_file", { path: "/p/spend.py" }, false)
    ).toBeNull();
    expect(
      changedCodeFile("edit_file", { path: "/p/README.md" }, true)
    ).toBeNull();
    expect(
      changedCodeFile("read_text_file", { path: "/p/spend.py" }, true)
    ).toBeNull();
  });

  it("counts a run of the file, an import of it, or a test runner", () => {
    const changed = ["spend.py"];
    expect(filesRun("cd /p && python3 spend.py list", changed)).toEqual([
      "spend.py",
    ]);
    expect(
      filesRun(`cd /tmp/t && python3 -c "import spend; spend.main()"`, changed)
    ).toEqual(["spend.py"]);
    expect(filesRun("cd /p && python3 -m pytest -q", changed)).toEqual([
      "spend.py",
    ]);
    expect(filesRun("node --test", ["ranges.mjs"])).toEqual(["ranges.mjs"]);
    expect(
      filesRun("node --test tests/intervals.test.mjs", ["ranges.mjs"])
    ).toEqual(["ranges.mjs"]);
    expect(
      filesRun(
        "cd /p && python3 -m py_compile spend.py && python3 spend.py summary",
        changed
      )
    ).toEqual(["spend.py"]);
  });

  it("does not count reading, searching or a syntax check", () => {
    const changed = ["spend.py"];
    expect(
      filesRun("cd /p && python3 -m py_compile spend.py && echo OK", changed)
    ).toEqual([]);
    expect(filesRun("cd /p && grep -n 'def export' spend.py", changed)).toEqual(
      []
    );
    expect(filesRun("sed -n '1,40p' /p/spend.py", changed)).toEqual([]);
    expect(filesRun("node --check app.js", ["app.js"])).toEqual([]);
    expect(filesRun("node --test-reporter spec other.js", ["app.js"])).toEqual(
      []
    );
    expect(filesRun("python3 other.py", changed)).toEqual([]);
  });

  it("names the files and leaves room for a user who said not to run it", () => {
    const text = runReminder(["spend.py"]);
    expect(text).toContain("you changed spend.py");
    expect(text).toContain("throwaway data");
    expect(text).toContain("If the user asked you not to run it");
  });
});

describe("a user who said not to run it (2026-12-30)", () => {
  it("is recognised by their words", () => {
    for (const text of [
      "Find and fix the bugs. Do not run it.",
      "fix it but dont run anything",
      "Clean it up without running it",
      "Don’t execute the script",
    ])
      expect(saidNotToRun(text)).toBe(true);
    for (const text of [
      "it does not run, can you fix it?",
      "the script won't run",
      "run it when you are done",
      "why doesn't it run?",
    ])
      expect(saidNotToRun(text)).toBe(false);
  });
});

describe("filesRun with the test inside the command (2026-12-30)", () => {
  it("counts a file a heredoc or -e script loads", () => {
    const heredoc =
      "cat > /tmp/t.js <<'EOF'\nconst p = '/p/js/main.js';\nrequire(p);\nEOF\nnode /tmp/t.js; rm /tmp/t.js";
    expect(filesRun(heredoc, ["main.js", "other.js"])).toEqual(["main.js"]);
    expect(
      filesRun("node -e '\nrequire(\"/p/js/main.js\");\n'", ["main.js"])
    ).toEqual(["main.js"]);
  });

  it("does not count one that is only written", () => {
    expect(
      filesRun("cat > /p/main.js <<'EOF'\nlet a = 1;\nEOF", ["main.js"])
    ).toEqual([]);
    expect(
      filesRun(
        "cat > /p/main.js <<'EOF'\nlet a;\nEOF\nnode --check /p/main.js",
        ["main.js"]
      )
    ).toEqual([]);
  });
});
