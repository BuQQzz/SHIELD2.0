/** A call's name and arguments, read and put in the form the tools expect */

import {
  connectorServerName,
  splitConnectorTool,
} from "../../config/connectors";
import { parseJson } from "./jsonRepair";
import { isRecord } from "./types";

export function parseArguments(
  value: unknown,
  finished = false
): {
  args: Record<string, unknown>;
  error?: string;
} {
  if (value === undefined || value === null) {
    return { args: {} };
  }

  if (isRecord(value) && !Array.isArray(value)) {
    return { args: value };
  }

  if (typeof value === "string") {
    if (value.trim() === "") {
      return { args: {} };
    }
    const parsed = parseJson(value, finished);
    if (isRecord(parsed) && !Array.isArray(parsed)) {
      return { args: parsed };
    }
    return {
      args: {},
      error: "The tool call arguments were not valid JSON.",
    };
  }

  return {
    args: {},
    error: "The tool call arguments must be a JSON object.",
  };
}

export function normalizeToolNameAndServer(name: string): {
  serverName: string;
  tool: string;
} {
  const trimmedName = name.trim();
  if (!trimmedName) {
    return { serverName: "filesystem", tool: "" };
  }

  // A connector's tool (src/config/connectors): the full name stays the
  // tool's, as the model was offered it and the policy knows it
  const connector = splitConnectorTool(trimmedName);
  if (connector) {
    return {
      serverName: connectorServerName(connector.id),
      tool: trimmedName,
    };
  }

  const dotIndex = trimmedName.indexOf(".");
  if (dotIndex > 0 && dotIndex < trimmedName.length - 1) {
    return {
      serverName: trimmedName.slice(0, dotIndex),
      tool: trimmedName.slice(dotIndex + 1),
    };
  }

  return {
    serverName: "filesystem",
    tool: trimmedName,
  };
}

function normalizeFilesystemPath(pathValue: string): string {
  const normalized = pathValue.replace(/\//g, "\\");

  const publicDesktopMatch = normalized.match(
    /^C:\\Users\\Public\\Desktop(\\.*)?$/i
  );
  if (publicDesktopMatch) {
    return `~\\Desktop${publicDesktopMatch[1] ?? ""}`;
  }

  const publicDocumentsMatch = normalized.match(
    /^C:\\Users\\Public\\Documents(\\.*)?$/i
  );
  if (publicDocumentsMatch) {
    return `~\\Documents${publicDocumentsMatch[1] ?? ""}`;
  }

  return pathValue;
}

/** Key pairs models use for an edit, as [text to find, replacement] */
const EDIT_KEY_ALIASES: Array<[string, string]> = [
  ["replace", "with"],
  ["search", "replace"],
  ["find", "replace"],
  ["old", "new"],
  ["old_text", "new_text"],
  ["oldString", "newString"],
  ["old_string", "new_string"],
];

/**
 * Map an edit written with made-up keys onto edit_file's oldText/newText.
 *
 * Qwen3-Coder wrote {"replace": old, "with": new} every time; the server
 * rejected it, and the model fell back to rewriting the whole file with
 * write_file (index.html and styles.css, 2026-09-24). An edit that already
 * has oldText or newText, or matches no known pair, is left as it is.
 */
function normalizeEdit(edit: unknown): unknown {
  if (!isRecord(edit) || "oldText" in edit || "newText" in edit) return edit;
  for (const [from, to] of EDIT_KEY_ALIASES) {
    if (typeof edit[from] === "string" && typeof edit[to] === "string") {
      const { [from]: oldText, [to]: newText, ...rest } = edit;
      return { ...rest, oldText, newText };
    }
  }
  return edit;
}

/**
 * One edit with its oldText or newText outside it, beside `edits`: Bonsai
 * 27B wrote `"edits":[{"oldText":"## Resources"}],"newText":"..."` and the
 * tool refused it (2026-10-28). The text goes back into the edit.
 */
function hoistedEditText(args: Record<string, unknown>): void {
  const edits = args.edits as unknown[];
  const [only] = edits;
  if (edits.length !== 1 || !isRecord(only)) return;
  for (const key of ["oldText", "newText"]) {
    if (typeof args[key] === "string" && only[key] === undefined) {
      only[key] = args[key];
      delete args[key];
    }
  }
}

export function normalizeFilesystemArguments(
  serverName: string,
  args: Record<string, unknown>,
  tool?: string
): Record<string, unknown> {
  if (serverName !== "filesystem") {
    return args;
  }

  const normalizedArgs = { ...args };
  if (typeof normalizedArgs.path === "string") {
    normalizedArgs.path = normalizeFilesystemPath(normalizedArgs.path);
  }
  if (tool === "edit_file" && Array.isArray(normalizedArgs.edits)) {
    normalizedArgs.edits = normalizedArgs.edits.map(normalizeEdit);
    hoistedEditText(normalizedArgs);
  }

  return normalizedArgs;
}
