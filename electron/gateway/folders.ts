/**
 * Folder browsing for the phone: picking where a new code session works.
 * Folder names only, never files or their contents. Hidden and system
 * folders are left out; they are never where a project lives.
 */
import fs from "fs/promises";
import path from "path";
import type { FoldersBrowse, PcFrame } from "./protocol";

/** More than a phone screen needs; the rest is reported as truncated */
const MAX_ITEMS = 500;
/** A slow or disconnected drive answers with an error, not a hang */
const TIMEOUT_MS = 2000;

const SKIP = new Set(
  [
    "$recycle.bin",
    "system volume information",
    "appdata",
    "node_modules",
    "recovery",
    "config.msi",
    "msocache",
    "perflogs",
  ].map((n) => n.toLowerCase())
);

export function shownFolder(name: string): boolean {
  return (
    !name.startsWith(".") &&
    !name.startsWith("$") &&
    !SKIP.has(name.toLowerCase())
  );
}

export interface FolderStart {
  /** The user's home folder */
  home: string;
  /** Drive roots, e.g. C:\ (Windows only) */
  drives: string[];
  /** Folders of projects and code sessions, most recent first */
  known: { name: string; path: string }[];
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

const isFolder = (p: string) =>
  withTimeout(fs.stat(p)).then(
    (s) => s.isDirectory(),
    () => false
  );

/** Drive roots that exist, C:\ to Z:\, checked together */
export async function windowsDrives(): Promise<string[]> {
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `${l}:\\`);
  const found = await Promise.all(letters.map((d) => isFolder(d)));
  return letters.filter((_, i) => found[i]);
}

/** Answers folders.browse */
export async function browseFolders(
  req: FoldersBrowse,
  start: () => Promise<FolderStart>
): Promise<PcFrame> {
  const notFound = (message: string): PcFrame => ({
    type: "error",
    requestId: req.requestId,
    code: "not_found",
    message,
  });

  if (!req.path) {
    const s = await start();
    const items: { name: string; path: string }[] = [];
    const seen = new Set<string>();
    const add = (name: string, p: string) => {
      const key = path.resolve(p).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ name, path: p });
    };
    add("Home", s.home);
    for (const d of s.drives) add(d.replace(/\\$/, ""), d);
    const known = await Promise.all(s.known.map((k) => isFolder(k.path)));
    s.known.forEach((k, i) => known[i] && add(k.name, k.path));
    return { type: "folders", requestId: req.requestId, items };
  }

  if (!path.isAbsolute(req.path))
    return notFound("Pick a folder from the list.");
  const folder = path.resolve(req.path);
  let entries: import("fs").Dirent[];
  try {
    entries = await withTimeout(fs.readdir(folder, { withFileTypes: true }));
  } catch {
    return notFound("SHIELD on the PC can't open that folder.");
  }
  const names = entries
    .filter((e) => e.isDirectory() && shownFolder(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const parent = path.dirname(folder);
  return {
    type: "folders",
    requestId: req.requestId,
    path: folder,
    ...(parent !== folder ? { parent } : {}),
    items: names
      .slice(0, MAX_ITEMS)
      .map((name) => ({ name, path: path.join(folder, name) })),
    ...(names.length > MAX_ITEMS ? { truncated: true } : {}),
  };
}
