/**
 * How a desktop chat looks to the phone: saved messages become protocol
 * messages, with tool results folded into the reply they belong to.
 * Pure; used by the gateway in main (chat.get) and the bridge in the
 * renderer (live turns), so both label tools the same way.
 */
import type {
  ChatsList,
  ChatSummary,
  PermissionMode,
  PhonePlan,
  Message as PhoneMessage,
  Stats,
  ToolSummary,
} from "../../electron/gateway/protocol";
import { stripToolCallMarkup } from "../handlers/toolCallParsing";

/** The parts of a saved desktop message the phone needs */
export interface SavedMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date | string;
  stats?: { outputTokens: number; tokensPerSecond?: number } | null;
  toolResult?: {
    tool: string;
    success: boolean;
    target?: string;
    blocked?: boolean;
  };
}

export interface SavedChatMeta {
  id: string;
  title: string;
  preview?: string;
  updatedAt: Date | string;
  origin?: "phone";
  permissionMode?: PermissionMode;
  kind?: "chat" | "code";
  projectId?: string;
  folder?: string;
}

const VERBS: Record<string, [running: string, done: string]> = {
  list_directory: ["Listing", "List"],
  list_allowed_directories: ["Checking folders", "Check folders"],
  directory_tree: ["Mapping", "Map"],
  read_file: ["Reading", "Read"],
  read_text_file: ["Reading", "Read"],
  read_multiple_files: ["Reading", "Read"],
  read_lines: ["Reading", "Read"],
  write_file: ["Writing", "Write"],
  edit_file: ["Editing", "Edit"],
  create_directory: ["Creating", "Create"],
  move_file: ["Moving", "Move"],
  move_to_trash: ["Deleting", "Delete"],
  delete_file: ["Deleting", "Delete"],
  search_files: ["Searching", "Search"],
  get_file_info: ["Checking", "Check"],
  measure_folder: ["Measuring", "Measure"],
  run_command: ["Running", "Run"],
  web_search: ["Searching the web for", "Search the web for"],
  fetch_page: ["Reading", "Read"],
  memory_search: ["Recalling", "Recall"],
  update_plan: ["Updating the plan", "Update the plan"],
};

/** Plain words for a tool step: "Reading C:\notes.txt" while it runs, "Read C:\notes.txt" after */
export function toolLabel(
  tool: string,
  target: string | undefined,
  running: boolean
): string {
  const verbs = VERBS[tool];
  const verb = verbs
    ? verbs[running ? 0 : 1]
    : tool
        .replace(/^.*__/, "")
        .replace(/_/g, " ")
        .replace(/^\w/, (c) => c.toUpperCase());
  const t = target?.trim();
  if (!t) return verb;
  return `${verb} ${t.length > 120 ? `${t.slice(0, 117)}…` : t}`;
}

export function toPhoneStats(stats: SavedMessage["stats"]): Stats | undefined {
  if (!stats || !Number.isFinite(stats.outputTokens)) return undefined;
  return {
    tokens: Math.max(0, Math.round(stats.outputTokens)),
    ...(stats.tokensPerSecond && Number.isFinite(stats.tokensPerSecond)
      ? { tokensPerSecond: Math.round(stats.tokensPerSecond * 10) / 10 }
      : {}),
  };
}

function iso(t: Date | string): string {
  const d = t instanceof Date ? t : new Date(t);
  return Number.isNaN(d.getTime())
    ? new Date(0).toISOString()
    : d.toISOString();
}

export function toolStepFromResult(
  m: SavedMessage,
  toolCallId: string
): ToolSummary {
  const r = m.toolResult!;
  return {
    toolCallId,
    name: r.tool,
    label: toolLabel(r.tool, r.target, false),
    state: r.blocked ? "denied" : r.success ? "done" : "failed",
  };
}

/**
 * The chat as the phone shows it: what the user typed and the replies.
 * Tool results sit in the reply that follows them; tool steps with no reply
 * after them (a stopped turn) get an empty reply of their own.
 */
export function toPhoneMessages(messages: SavedMessage[]): PhoneMessage[] {
  const out: PhoneMessage[] = [];
  let tools: ToolSummary[] = [];
  let lastTool: SavedMessage | undefined;
  const flushTools = () => {
    if (tools.length === 0) return;
    const prev = out[out.length - 1];
    if (prev?.role === "assistant") {
      prev.tools = [...(prev.tools ?? []), ...tools];
    } else if (lastTool) {
      out.push({
        id: `${lastTool.id}-steps`,
        role: "assistant",
        text: "",
        createdAt: iso(lastTool.timestamp),
        tools,
      });
    }
    tools = [];
  };
  for (const m of messages) {
    if (m.toolResult) {
      tools.push(toolStepFromResult(m, m.id));
      lastTool = m;
      continue;
    }
    if (m.role === "user") {
      flushTools();
      out.push({
        id: m.id,
        role: "user",
        text: m.content,
        createdAt: iso(m.timestamp),
      });
      continue;
    }
    // Everything between two things the user typed is one reply: text,
    // tool steps, more text. The model's call markup is shown as tool
    // steps, never as text, the same as on the desktop.
    const stats = toPhoneStats(m.stats);
    const text = stripToolCallMarkup(m.content);
    const prev = out[out.length - 1];
    if (prev?.role === "assistant") {
      flushTools();
      prev.text = [prev.text, text].filter((t) => t !== "").join("\n\n");
      if (stats) prev.stats = stats;
    } else {
      out.push({
        id: m.id,
        role: "assistant",
        text,
        createdAt: iso(m.timestamp),
        ...(tools.length > 0 ? { tools } : {}),
        ...(stats ? { stats } : {}),
      });
      tools = [];
    }
  }
  flushTools();
  return out;
}

export function toChatSummary(c: SavedChatMeta): ChatSummary {
  const preview = c.preview?.trim();
  return {
    id: c.id,
    title: c.title || "New chat",
    updatedAt: iso(c.updatedAt),
    origin: c.origin === "phone" ? "phone" : "desktop",
    ...(c.permissionMode ? { permissionMode: c.permissionMode } : {}),
    // Chats stay as phones before Code saw them: no kind
    ...(c.kind === "code" ? { kind: "code" as const } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
    ...(c.kind === "code" && c.folder ? { folder: c.folder } : {}),
    ...(preview && preview !== "No messages"
      ? { preview: preview.slice(0, 200) }
      : {}),
  };
}

/** Whether a saved conversation is in a chats.list's answer; no kind is what phones before Code got */
export function listedFor(
  req: Pick<ChatsList, "kind" | "projectId">,
  c: { kind?: string; projectId?: string }
): boolean {
  const chat = !c.kind || c.kind === "chat";
  if (!req.kind) return chat && !c.projectId;
  if (req.kind === "code" ? c.kind !== "code" : !chat) return false;
  return !req.projectId || c.projectId === req.projectId;
}

const PLAN_STATUSES = new Set(["pending", "in_progress", "completed"]);

/** A saved code session's plan as the phone shows it; undefined when there is none */
export function toPhonePlan(plan: unknown): PhonePlan | undefined {
  if (!plan || typeof plan !== "object") return undefined;
  const { steps, note } = plan as { steps?: unknown; note?: unknown };
  if (!Array.isArray(steps)) return undefined;
  const kept = steps.flatMap((s: unknown) => {
    const { step, status } = (s ?? {}) as { step?: unknown; status?: unknown };
    return typeof step === "string" &&
      typeof status === "string" &&
      PLAN_STATUSES.has(status)
      ? [{ step, status: status as PhonePlan["steps"][number]["status"] }]
      : [];
  });
  if (kept.length === 0) return undefined;
  return {
    steps: kept,
    ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}),
  };
}
