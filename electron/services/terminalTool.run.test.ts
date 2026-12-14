// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import {
  runCommand,
  runCommandTool,
  stopRunningCommands,
} from "./terminalTool";

const text = (result: Awaited<ReturnType<typeof runCommand>>) =>
  result.success
    ? (result.data as { content: { text: string }[] }).content[0]!.text
    : (result.error ?? "");

// Real PowerShell runs: slow-ish (a second or so to start each), Windows only
describe.runIf(process.platform === "win32")("runCommand on Windows", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "shield-run-"));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("runs in the project folder and returns the output", async () => {
    const result = await runCommand(
      { command: "(Get-Location).Path; Write-Output 'héllo ✓'" },
      dir
    );
    expect(result.success).toBe(true);
    const out = text(result);
    expect(out).toMatch(/^Exit code 0 · /);
    expect(out.toLowerCase()).toContain(path.basename(dir).toLowerCase());
    expect(out).toContain("héllo ✓");
  }, 30_000);

  it("reports a program's own exit code", async () => {
    const result = await runCommand({ command: "cmd /c exit 5" }, dir);
    expect(text(result)).toMatch(/^Exit code 5 · /);
  }, 30_000);

  it("reports a failed PowerShell command as exit code 1, with the error", async () => {
    const result = await runCommand(
      { command: "Get-Content no-such-file.txt" },
      dir
    );
    expect(result.success).toBe(true);
    expect(text(result)).toMatch(/^Exit code 1 · /);
    expect(text(result)).toMatch(/no-such-file\.txt/);
  }, 30_000);

  it("fails at once instead of waiting for input", async () => {
    const started = Date.now();
    const result = await runCommand({ command: "Read-Host 'Name'" }, dir);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(text(result)).not.toMatch(/^Exit code 0 /);
  }, 30_000);

  it("stops a command at its timeout", async () => {
    const result = await runCommand(
      { command: "Start-Sleep -Seconds 30", timeout_seconds: 2 },
      dir
    );
    expect(result.success).toBe(false);
    expect(text(result)).toContain("Stopped after 2 s");
  }, 30_000);

  it("stops a command when the user presses Stop", async () => {
    const running = runCommand(
      { command: "Write-Output started; Start-Sleep -Seconds 30" },
      dir
    );
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(stopRunningCommands()).toBe(1);
    const result = await running;
    expect(result.success).toBe(false);
    expect(text(result)).toContain("Stopped by the user");
  }, 30_000);
});

// Real runs in sh/bash: Linux and macOS
describe.runIf(process.platform !== "win32")(
  "runCommand on Linux and macOS",
  () => {
    let dir = "";
    beforeAll(async () => {
      dir = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), "shield-run-"))
      );
    });
    afterAll(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it("runs in the project folder and returns the output", async () => {
      const result = await runCommand(
        { command: "pwd && echo 'héllo ✓'" },
        dir
      );
      expect(result.success).toBe(true);
      const out = text(result);
      expect(out).toMatch(/^Exit code 0 · /);
      expect(out).toContain(dir);
      expect(out).toContain("héllo ✓");
    });

    it("runs bash syntax when bash is installed", async () => {
      const result = await runCommand(
        { command: 'if [[ "abc" == a* ]]; then echo glob-ok; fi' },
        dir
      );
      expect(text(result)).toMatch(/^Exit code 0 · /);
      expect(text(result)).toContain("glob-ok");
    });

    it("reports a program's own exit code", async () => {
      const result = await runCommand({ command: "exit 5" }, dir);
      expect(result.success).toBe(true);
      expect(text(result)).toMatch(/^Exit code 5 · /);
    });

    it("reports a failed command with its error", async () => {
      const result = await runCommand({ command: "cat no-such-file.txt" }, dir);
      expect(result.success).toBe(true);
      expect(text(result)).toMatch(/^Exit code 1 · /);
      expect(text(result)).toContain("no-such-file.txt");
    });

    it("lists failure lines when a command exits 0 over them", async () => {
      const result = await runCommand(
        { command: "echo '✗ Failed to load config'; echo '3 failed'" },
        dir
      );
      expect(text(result)).toMatch(/^Exit code 0 · /);
      expect(text(result)).toContain("look like failures");
    });

    it("gives a command no input: reading stdin ends at once", async () => {
      const started = Date.now();
      const result = await runCommand(
        { command: "read name; echo got=$name" },
        dir
      );
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(text(result)).toContain("got=");
    });

    it("runs test runners once and without a pager or colour", async () => {
      const result = await runCommand(
        { command: 'echo "CI=$CI PAGER=$PAGER NO_COLOR=$NO_COLOR"' },
        dir
      );
      expect(text(result)).toContain("CI=1 PAGER=cat NO_COLOR=1");
    });

    it("stops a command at its timeout, and what it started", async () => {
      const marker = path.join(dir, "grandchild.pid");
      const result = await runCommand(
        {
          command: `sh -c 'echo $$ > ${marker}; sleep 30' & wait`,
          timeout_seconds: 2,
        },
        dir
      );
      expect(result.success).toBe(false);
      expect(text(result)).toContain("Stopped after 2 s");
      await expectProcessGone(marker);
    }, 20_000);

    it("stops a command, and what it started, when the user presses Stop", async () => {
      const marker = path.join(dir, "stop.pid");
      const running = runCommand(
        { command: `sh -c 'echo $$ > ${marker}; sleep 30' & wait` },
        dir
      );
      await waitForFile(marker);
      expect(stopRunningCommands()).toBe(1);
      const result = await running;
      expect(result.success).toBe(false);
      expect(text(result)).toContain("Stopped by the user");
      await expectProcessGone(marker);
    }, 20_000);

    async function waitForFile(file: string) {
      for (let i = 0; i < 50; i++) {
        if (
          await fs.stat(file).then(
            () => true,
            () => false
          )
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`${file} never appeared`);
    }

    async function expectProcessGone(pidFile: string) {
      const pid = Number((await fs.readFile(pidFile, "utf8")).trim());
      for (let i = 0; i < 30; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      process.kill(pid, "SIGKILL"); // do not leave it running after the test
      throw new Error(`process ${pid} started by the command is still running`);
    }
  }
);

describe("runCommandTool description", () => {
  // Persistent on Linux and macOS since 2026-11-24; fresh on Windows
  it("says whether the shell keeps its state between calls", () => {
    expect(runCommandTool().description).toContain(
      process.platform === "win32"
        ? "Each call starts a new shell in the project folder"
        : "The shell keeps its state between calls"
    );
    expect(runCommandTool().description).toContain(
      "except one that deletes files"
    );
  });
});

describe.skipIf(process.platform === "win32")("the persistent shell", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "shield-shell-test-"));
    await fs.mkdir(path.join(dir, "sub"));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("keeps a cd and an export for the chat's next command", async () => {
    const first = await runCommand(
      { command: "cd sub && export GREETING=hello", shell_session: "chat-a" },
      dir
    );
    expect(text(first)).toContain(
      `[The shell is now in ${path.join(dir, "sub")}.]`
    );
    const second = await runCommand(
      { command: 'pwd; echo "$GREETING"', shell_session: "chat-a" },
      dir
    );
    expect(text(second)).toContain(path.join(dir, "sub"));
    expect(text(second)).toContain("hello");
  }, 30_000);

  it("gives another chat its own shell", async () => {
    const other = await runCommand(
      { command: 'pwd; echo "[$GREETING]"', shell_session: "chat-b" },
      dir
    );
    expect(text(other)).not.toContain(path.join(dir, "sub"));
    expect(text(other)).toContain("[]");
  }, 30_000);

  it("keeps quotes and exit codes as the command wrote them", async () => {
    const run = await runCommand(
      {
        command: "printf '[%s]' \"two  spaces\" 'it''s'; exit 3",
        shell_session: "chat-c",
      },
      dir
    );
    expect(text(run)).toMatch(/^Exit code 3 · /);
    expect(text(run)).toContain("[two  spaces][its]");
  }, 30_000);
});
