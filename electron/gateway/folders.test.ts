import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { browseFolders, shownFolder, type FolderStart } from "./folders";

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "shield-folders-"));
  for (const d of ["site", "Api", ".git", "node_modules", "$Recycle.Bin"])
    fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, "secret.txt"), "not for the phone");
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const noStart = async (): Promise<FolderStart> => ({
  home: root,
  drives: [],
  known: [],
});

describe("browseFolders", () => {
  it("lists folders only, sorted, without hidden or system ones", async () => {
    const frame = await browseFolders(
      { type: "folders.browse", requestId: "r1", path: root },
      noStart
    );
    expect(frame).toEqual({
      type: "folders",
      requestId: "r1",
      path: path.resolve(root),
      parent: path.dirname(path.resolve(root)),
      items: [
        { name: "Api", path: path.join(path.resolve(root), "Api") },
        { name: "site", path: path.join(path.resolve(root), "site") },
      ],
    });
  });

  it("refuses a relative path and a folder that isn't there", async () => {
    const relative = await browseFolders(
      { type: "folders.browse", requestId: "r2", path: "site" },
      noStart
    );
    expect(relative).toMatchObject({
      type: "error",
      requestId: "r2",
      code: "not_found",
    });
    const missing = await browseFolders(
      {
        type: "folders.browse",
        requestId: "r3",
        path: path.join(root, "gone"),
      },
      noStart
    );
    expect(missing).toMatchObject({ type: "error", code: "not_found" });
  });

  it("starts at home, the drives and known folders, once each and only those that exist", async () => {
    const site = path.join(root, "site");
    const frame = await browseFolders(
      { type: "folders.browse", requestId: "r4" },
      async () => ({
        home: root,
        drives: [],
        known: [
          { name: "site", path: site },
          { name: "site again", path: site },
          { name: "gone", path: path.join(root, "gone") },
        ],
      })
    );
    expect(frame).toEqual({
      type: "folders",
      requestId: "r4",
      items: [
        { name: "Home", path: root },
        { name: "site", path: site },
      ],
    });
  });

  it("names drives without their trailing backslash", async () => {
    const frame = await browseFolders(
      { type: "folders.browse", requestId: "r5" },
      async () => ({ home: root, drives: ["C:\\"], known: [] })
    );
    expect(frame).toMatchObject({
      items: [
        { name: "Home", path: root },
        { name: "C:", path: "C:\\" },
      ],
    });
  });
});

describe("shownFolder", () => {
  it("hides dot, dollar and system folders", () => {
    expect(shownFolder("src")).toBe(true);
    expect(shownFolder(".git")).toBe(false);
    expect(shownFolder("$WinREAgent")).toBe(false);
    expect(shownFolder("AppData")).toBe(false);
    expect(shownFolder("System Volume Information")).toBe(false);
  });
});
