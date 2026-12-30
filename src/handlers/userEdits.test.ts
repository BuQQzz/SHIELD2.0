import { describe, expect, it } from "vitest";
import type { Message } from "../hooks/useLlama";
import { keepFiles, lineChanges, userEditsNote } from "./userEdits";

const used = (tool: string, target: string, success = true): Message => ({
  id: target + tool,
  role: "user",
  content: "",
  timestamp: new Date(),
  toolResult: { tool, serverName: "filesystem", success, target },
});

const page = [
  "<head>",
  '  <link rel="stylesheet" href="styles.css">',
  "</head>",
  "<p>(555) 123-4567</p>",
  "<p>Open daily</p>",
  "<p>(555) 123-4567</p>",
].join("\n");

describe("userEditsNote", () => {
  it("names what the user changed between two messages", async () => {
    const disk = new Map([["/p/index.html", page]]);
    const read = async (path: string) => disk.get(path) ?? null;
    await keepFiles("a", [used("write_file", "/p/index.html")], read);
    expect(await userEditsNote("a", read)).toBe("");
    disk.set(
      "/p/index.html",
      page
        .replace('  <link rel="stylesheet" href="styles.css">\n', "")
        .replace("123-4567", "867-0142")
    );
    const note = await userEditsNote("a", read);
    expect(note).toContain("most likely by the user:\n/p/index.html:");
    expect(note).toContain(
      '- line 2: removed `<link rel="stylesheet" href="styles.css">`'
    );
    expect(note).toContain(
      "- line 3: `<p>(555) 123-4567</p>` is now `<p>(555) 867-0142</p>`"
    );
    expect(note).not.toContain("Open daily");
    // Another conversation has nothing to compare with
    expect(await userEditsNote("b", read)).toBe("");
  });

  it("leaves out failed calls, other tools, and files that are gone", async () => {
    const reads: string[] = [];
    const read = async (path: string) => {
      reads.push(path);
      return "x";
    };
    await keepFiles(
      "c",
      [
        used("write_file", "/p/failed.js", false),
        used("list_directory", "/p"),
        used("read_text_file", "/p/a.js"),
        used("edit_file", "/p/a.js"),
      ],
      read
    );
    expect(reads).toEqual(["/p/a.js"]);
    expect(await userEditsNote("c", async () => null)).toBe("");
  });
});

describe("lineChanges", () => {
  it("finds added lines and ignores changes in spacing", () => {
    expect(lineChanges("a\nb\nc", "a\nb\nnew\nc")).toEqual([
      "line 3: added `new`",
    ]);
    expect(lineChanges("a\n  b\nc", "a\n    b\nc")).toEqual([]);
  });

  it("only says where, when the whole of a big file changed", () => {
    const big = (mark: string) =>
      Array.from({ length: 2500 }, (_, i) => `${mark}${i}`).join("\n");
    expect(lineChanges(big("a"), big("b"))).toEqual(["lines 1 to 2500 differ"]);
  });
});
