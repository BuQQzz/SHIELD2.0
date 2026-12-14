/**
 * SHIELD's part of a filesystem tool call: paths made absolute and checked,
 * and its own tools (append, delete) and edit repair
 */

import path from "path";
import os from "os";
import { shell } from "electron";
import fsPromises from "fs/promises";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  resolveToolPaths,
  validateFilesystemPath,
  type MCPServerConfig,
  type MCPToolResult,
} from "../MCPServerConfig.js";
import { DELETE_TOOL_NAME, moveToRecycleBin } from "../recycleBin.js";
import { APPEND_TOOL_NAME, appendToFile } from "../appendFile.js";
import { makeParentFolders } from "../parentFolders.js";
import { DECODED_EDIT_NOTE, decodeEditArguments } from "../editEntities.js";

/**
 * Expand tilde (~) in paths to actual home directory
 */
function expandTildePath(filepath: string): string {
  if (filepath.startsWith("~/") || filepath.startsWith("~\\")) {
    return path.join(os.homedir(), filepath.slice(2));
  }
  return filepath;
}

/** A filesystem call's arguments, ~ expanded and paths made absolute against `base` */
export function filesystemArgs(
  args: Record<string, unknown> | undefined,
  base: string
): Record<string, unknown> {
  const expandedArgs: Record<string, unknown> = { ...args };
  for (const key of ["path", "source", "destination"]) {
    if (typeof expandedArgs[key] === "string") {
      expandedArgs[key] = expandTildePath(expandedArgs[key] as string);
    }
  }
  return resolveToolPaths(expandedArgs, base);
}

/**
 * The path checks, then SHIELD's own append and delete tools: the call's
 * result when it ends here, or null when it goes on to the server
 */
export async function beforeFilesystemCall(
  tool: string,
  expandedArgs: Record<string, unknown>,
  config: MCPServerConfig
): Promise<MCPToolResult | null> {
  const validated = validateFilesystemPath(expandedArgs, config);
  if (!validated.success) {
    return validated;
  }

  await makeParentFolders(tool, expandedArgs.path, fsPromises.mkdir);

  // SHIELD's own, as delete: the server cannot add to a file's end
  if (tool === APPEND_TOOL_NAME) {
    return appendToFile(expandedArgs.path, expandedArgs.content, {
      read: (target) =>
        fsPromises.readFile(target, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
          }
          throw error;
        }),
      append: (target, text) => fsPromises.appendFile(target, text, "utf8"),
    });
  }

  // SHIELD's own tool - the server has no delete. Runs only after the
  // same path checks as every server tool.
  if (tool === DELETE_TOOL_NAME) {
    return moveToRecycleBin(expandedArgs.path, config.allowedPaths, {
      exists: (target) =>
        fsPromises.stat(target).then(
          () => true,
          () => false
        ),
      trash: (target) => shell.trashItem(target),
    });
  }
  return null;
}

/**
 * edit_file again with XML codes (&quot;) decoded, after it missed: the
 * result when that matched, else null
 */
export async function retryDecodedEdit(
  client: Client,
  tool: string,
  expandedArgs: Record<string, unknown>
): Promise<MCPToolResult | null> {
  const decoded = decodeEditArguments(expandedArgs);
  const retry = decoded
    ? await client.callTool({ name: tool, arguments: decoded })
    : null;
  if (retry && !retry.isError && Array.isArray(retry.content)) {
    console.log("[MCPService] edit_file matched once XML codes were decoded");
    return {
      success: true,
      data: {
        ...retry,
        content: [...retry.content, { type: "text", text: DECODED_EDIT_NOTE }],
      },
    };
  }
  return null;
}
