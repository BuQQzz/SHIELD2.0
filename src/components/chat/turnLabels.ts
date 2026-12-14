/** The labels of tool steps and work groups: "Read 3 files", "Ran npm test" */

import type { Message } from "@/types/conversation";
import { trashName } from "@/utils/platform";
import { splitConnectorTool } from "@/config/connectors";

import type { WorkItem } from "./turns";

/** Last segment of a Windows or POSIX path; "." stays as is */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || trimmed || path;
}

interface Verb {
  done: string;
  running: string;
  /** For a group of this tool: "Read 3 files" */
  noun?: [singular: string, plural: string];
  /** How the target reads in the label; default: the file's name */
  target?: (value: string) => string;
}

/** "example.com/docs/intro" - enough to recognise the page */
export function shortUrl(value: string): string {
  try {
    const url = new URL(value);
    const path = url.pathname.replace(/\/+$/, "");
    const short = `${url.hostname.replace(/^www\./, "")}${path}`;
    return short.length > 60 ? `${short.slice(0, 57)}...` : short;
  } catch {
    return value;
  }
}

/** A command's first line, cut to fit a label */
export function shortCommand(value: string): string {
  const lines = value.trim().split("\n");
  const first = lines[0]!;
  if (first.length > 48) return `${first.slice(0, 45)}...`;
  return lines.length > 1 ? `${first} ...` : first;
}

const VERBS: Record<string, Verb> = {
  read_file: { done: "Read", running: "Reading", noun: ["file", "files"] },
  read_text_file: { done: "Read", running: "Reading", noun: ["file", "files"] },
  read_media_file: {
    done: "Read",
    running: "Reading",
    noun: ["file", "files"],
  },
  read_multiple_files: { done: "Read", running: "Reading" },
  write_file: { done: "Wrote", running: "Writing", noun: ["file", "files"] },
  edit_file: { done: "Edited", running: "Editing", noun: ["file", "files"] },
  append_file: {
    done: "Added to",
    running: "Adding to",
    noun: ["file", "files"],
  },
  create_directory: {
    done: "Created folder",
    running: "Creating folder",
    noun: ["folder", "folders"],
  },
  list_directory: {
    done: "Listed",
    running: "Listing",
    noun: ["folder", "folders"],
  },
  list_directory_with_sizes: {
    done: "Listed",
    running: "Listing",
    noun: ["folder", "folders"],
  },
  directory_tree: { done: "Mapped", running: "Mapping" },
  move_file: { done: "Moved", running: "Moving", noun: ["file", "files"] },
  search_files: { done: "Searched", running: "Searching" },
  get_file_info: { done: "Checked", running: "Checking" },
  delete_file: {
    done: `Moved to ${trashName()}`,
    running: `Moving to ${trashName()}`,
    noun: ["item", "items"],
  },
  list_allowed_directories: {
    done: "Listed allowed folders",
    running: "Listing allowed folders",
  },
  web_search: {
    done: "Searched the web for",
    running: "Searching the web for",
    noun: ["search", "searches"],
    target: (query) => `"${query}"`,
  },
  fetch_page: {
    done: "Read",
    running: "Reading",
    noun: ["page", "pages"],
    target: shortUrl,
  },
  run_command: {
    done: "Ran",
    running: "Running",
    noun: ["command", "commands"],
    target: shortCommand,
  },
  search_memory: {
    done: "Searched memory for",
    running: "Searching memory for",
    noun: ["memory search", "memory searches"],
    target: (query) => `"${query}"`,
  },
  open_memory: {
    done: "Opened a memory",
    running: "Opening a memory",
    noun: ["memory", "memories"],
  },
  remember: {
    done: "Remembered",
    running: "Remembering",
    noun: ["note", "notes"],
    target: (note) => `"${note}"`,
  },
  update_plan: {
    done: "Updated the plan",
    running: "Updating the plan",
    noun: ["plan update", "plan updates"],
  },
  delegate: {
    done: "Delegated to",
    running: "Delegating to",
    noun: ["delegation", "delegations"],
    target: (role) => role,
  },
};

/** Group headings use a noun where the one-step verb names the thing */
const GROUP_VERB: Record<string, string> = {
  create_directory: "Created",
  delete_file: `Moved to ${trashName()}:`,
  web_search: "Ran",
  delegate: "Made",
};

/**
 * "Wrote index.html", "Reading app.js", or "filesystem.fetch" for a tool
 * SHIELD has no wording for.
 */
export function stepLabel(
  tool: string,
  serverName: string,
  target: string | undefined,
  state: "done" | "running"
): string {
  const verb = VERBS[tool];
  // A connector's tool: "context7 · resolve-library-id"
  const connector = splitConnectorTool(tool);
  if (connector) return `${connector.id} · ${connector.tool}`;
  if (!verb) return `${serverName}.${tool}`;
  const word = state === "running" ? verb.running : verb.done;
  if (!target) return word;
  return `${word} ${verb.target ? verb.target(target) : baseName(target)}`;
}

const lowerFirst = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1);

/** "Read diag3.ps1", "Read 12 files": one tool's steps in a stretch */
function toolPhrase(messages: Message[]): string {
  const result = messages[0]!.toolResult!;
  if (messages.length === 1) {
    return stepLabel(result.tool, result.serverName, result.target, "done");
  }
  return groupLabel(messages);
}

/**
 * "Read 12 files, listed wifi · summarised 3 times": what a stretch of work
 * did, for its collapsed header
 */
export function workLabel(items: WorkItem[]): string {
  const byTool = new Map<string, Message[]>();
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const tool = item.message.toolResult!.tool;
    byTool.set(tool, [...(byTool.get(tool) ?? []), item.message]);
  }
  const phrases = [...byTool.values()].map(toolPhrase);
  let label = phrases
    .slice(0, 2)
    .map((phrase, i) => (i === 0 ? phrase : lowerFirst(phrase)))
    .join(", ");
  const moreSteps = [...byTool.values()]
    .slice(2)
    .reduce((n, group) => n + group.length, 0);
  if (moreSteps > 0) {
    label += ` and ${moreSteps} more step${moreSteps === 1 ? "" : "s"}`;
  }

  const summaries = items.filter((item) => item.kind === "summary").length;
  if (summaries > 0) {
    const times = summaries === 1 ? "" : ` ${summaries} times`;
    label = label
      ? `${label} · summarised${times}`
      : `Summarised earlier turns${times}`;
  }
  return label || "Worked on it";
}

/** "Created 2 folders", "Read 3 files", else "Used 4 tools" */
export function groupLabel(messages: Message[]): string {
  const tools = new Set(messages.map((m) => m.toolResult?.tool));
  const count = messages.length;
  if (tools.size === 1) {
    const tool = [...tools][0]!;
    const verb = VERBS[tool];
    if (verb?.noun) {
      const noun = count === 1 ? verb.noun[0] : verb.noun[1];
      return `${GROUP_VERB[tool] ?? verb.done} ${count} ${noun}`;
    }
  }
  return `Used ${count} tools`;
}
