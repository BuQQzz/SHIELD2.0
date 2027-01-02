import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({ BrowserWindow: vi.fn(), session: {} }));

import { stylesheetsNear } from "./page-check/pageParts";

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "shield-page-"));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it("finds stylesheets next to a page and one folder down", () => {
  for (const file of [
    "index.html",
    "styles.css",
    "css/extra.css",
    "css/deep/no.css",
    "node_modules/pkg.css",
    ".cache/x.css",
  ]) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), "");
  }
  expect(stylesheetsNear(path.join(folder, "index.html")).sort()).toEqual([
    "css/extra.css",
    "styles.css",
  ]);
  expect(stylesheetsNear(path.join(folder, "gone", "index.html"))).toEqual([]);
});
