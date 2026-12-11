/**
 * Follows a phone turn as it runs in the desktop chat and turns what
 * changes into turn frames: reply text (appended, or replaced when the
 * desktop rewrote it), tool steps, and approval prompts. Pure: the bridge
 * (usePhoneBridge) feeds it snapshots and decides when to flush text.
 */
import type {
  PcFrame,
  Stats,
  ToolSummary,
  TurnApproval,
  TurnApprovalClosed,
} from "../../electron/gateway/protocol";
import {
  toolLabel,
  toolStepFromResult,
  toPhoneStats,
  type SavedMessage,
} from "./chatView";
import {
  streamingToolCallPreview,
  stripToolCallMarkup,
} from "../handlers/toolCallParsing";

/** The parts of the desktop's pending approval the phone shows */
export interface PendingApproval {
  toolName: string;
  targetPath?: string;
  webTarget?: string;
  command?: string;
  commandReason?: string;
  proposed?: string;
  warnings?: { text: string }[];
}

export interface TurnSnapshot {
  /** Messages added to the chat since the turn began, the user's own included */
  messages: SavedMessage[];
  streaming: string;
  runningTool: { tool: string; target?: string } | null;
  pending: PendingApproval | null;
}

export function approvalKind(toolName: string): TurnApproval["kind"] {
  if (toolName === "run_command") return "command";
  if (toolName === "write_file" || toolName === "create_directory")
    return "write";
  if (toolName === "edit_file" || toolName === "move_file") return "edit";
  if (/delete|trash|remove/.test(toolName)) return "delete";
  return "other";
}

function approvalTitle(kind: TurnApproval["kind"]): string {
  switch (kind) {
    case "command":
      return "Run this command?";
    case "write":
      return "Write this file?";
    case "edit":
      return "Change this file?";
    case "delete":
      return "Delete this?";
    default:
      return "Allow this?";
  }
}

const PREVIEW_MAX = 4000;

export class TurnTracker {
  private seq = 0;
  private sentText = "";
  private textDirty = false;
  private latestText = "";
  /** Tool results already reported, by message id */
  private reportedResults = new Set<string>();
  /** The running step shown on the phone, until its result arrives */
  private running: { id: string; key: string } | null = null;
  private runningCount = 0;
  private approval: {
    id: string;
    key: string;
    decision?: TurnApprovalClosed["decision"];
    by?: TurnApprovalClosed["by"];
  } | null = null;
  private approvalCount = 0;

  constructor(
    readonly turnId: string,
    private readonly emit: (frame: PcFrame) => void
  ) {}

  get approvalId(): string | null {
    return this.approval?.id ?? null;
  }

  /** The reply as the phone should show it so far */
  static replyText(
    snapshot: Pick<TurnSnapshot, "messages" | "streaming">
  ): string {
    // Call markup becomes tool steps, as on the desktop. While streaming,
    // an unfinished call is held back so the phone never shows `<tool_ca…`.
    const parts = snapshot.messages
      .filter((m) => m.role === "assistant" && !m.toolResult)
      .map((m) => stripToolCallMarkup(m.content))
      .filter((t) => t.trim() !== "");
    const streaming = streamingToolCallPreview(snapshot.streaming).text;
    if (streaming.trim() !== "") parts.push(streaming);
    return parts.join("\n\n");
  }

  update(snapshot: TurnSnapshot): void {
    const text = TurnTracker.replyText(snapshot);
    if (text !== this.latestText) {
      this.latestText = text;
      this.textDirty = true;
    }
    this.updateTools(snapshot);
    this.updateApproval(snapshot.pending);
  }

  /** Sends text gathered since the last flush (called about every 50 ms) */
  flushText(): void {
    if (!this.textDirty) return;
    this.textDirty = false;
    const text = this.latestText;
    if (text === this.sentText) return;
    if (text.startsWith(this.sentText)) {
      this.emit({
        type: "turn.token",
        turnId: this.turnId,
        seq: this.seq++,
        text: text.slice(this.sentText.length),
      });
    } else {
      this.emit({
        type: "turn.token",
        turnId: this.turnId,
        seq: this.seq++,
        text,
        reset: true,
      });
    }
    this.sentText = text;
  }

  private emitTool(tool: ToolSummary): void {
    this.flushText(); // keep text and steps in the order they happened
    this.emit({ type: "turn.tool", turnId: this.turnId, tool });
  }

  private updateTools(snapshot: TurnSnapshot): void {
    for (const m of snapshot.messages) {
      if (!m.toolResult || this.reportedResults.has(m.id)) continue;
      this.reportedResults.add(m.id);
      // The step already on the phone as running gets its result
      const id = this.running?.id ?? m.id;
      this.running = null;
      this.emitTool(toolStepFromResult(m, id));
    }
    const r = snapshot.runningTool;
    const key = r ? `${r.tool}|${r.target ?? ""}` : null;
    if (key && key !== this.running?.key) {
      const id = `${this.turnId}-tool${++this.runningCount}`;
      this.running = { id, key };
      this.emitTool({
        toolCallId: id,
        name: r!.tool,
        label: toolLabel(r!.tool, r!.target, true),
        state: "running",
      });
    }
  }

  private updateApproval(pending: PendingApproval | null): void {
    const key = pending
      ? `${pending.toolName}|${pending.command ?? pending.targetPath ?? pending.webTarget ?? ""}`
      : null;
    if (this.approval && this.approval.key !== key) this.closeApproval();
    if (!pending || !key || this.approval) return;
    const id = `${this.turnId}-approval${++this.approvalCount}`;
    this.approval = { id, key };
    const kind = approvalKind(pending.toolName);
    const detail =
      pending.command ??
      pending.targetPath ??
      pending.webTarget ??
      pending.toolName;
    const warnings = (pending.warnings ?? [])
      .map((w) => w.text)
      .filter(Boolean);
    this.flushText();
    this.emit({
      type: "turn.approval",
      turnId: this.turnId,
      approvalId: id,
      toolCallId: `${this.turnId}-asks${this.approvalCount}`,
      kind,
      title: approvalTitle(kind),
      detail,
      ...(pending.commandReason ? { reason: pending.commandReason } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(pending.proposed
        ? { preview: pending.proposed.slice(0, PREVIEW_MAX) }
        : {}),
    });
  }

  /** Who answered the open prompt, recorded before the desktop clears it */
  noteDecision(decision: "allow_once" | "deny", by: "phone" | "desktop"): void {
    if (this.approval && !this.approval.decision) {
      this.approval.decision = decision;
      this.approval.by = by;
    }
  }

  private closeApproval(): void {
    if (!this.approval) return;
    const a = this.approval;
    this.approval = null;
    this.emit({
      type: "turn.approval.closed",
      approvalId: a.id,
      decision: a.decision ?? "expired",
      by: a.by ?? "system",
    });
  }

  /** The turn is over: last text, open prompt closed, then turn.ended */
  end(
    snapshot: TurnSnapshot,
    outcome: "done" | "stopped" | "failed",
    extra: { error?: string; title?: string } = {}
  ): void {
    const text = TurnTracker.replyText(snapshot);
    if (text !== this.latestText) {
      this.latestText = text;
      this.textDirty = true;
    }
    this.updateTools({ ...snapshot, runningTool: null });
    this.flushText();
    this.closeApproval();
    if (this.running) {
      const r = this.running;
      this.running = null;
      const [tool = "tool", target] = r.key.split("|");
      this.emit({
        type: "turn.tool",
        turnId: this.turnId,
        tool: {
          toolCallId: r.id,
          name: tool,
          label: toolLabel(tool, target || undefined, false),
          state: outcome === "done" ? "done" : "failed",
        },
      });
    }
    const lastReply = [...snapshot.messages]
      .reverse()
      .find((m) => m.role === "assistant" && !m.toolResult);
    const stats: Stats | undefined = toPhoneStats(lastReply?.stats);
    this.emit({
      type: "turn.ended",
      turnId: this.turnId,
      outcome,
      ...(extra.error ? { error: extra.error } : {}),
      ...(stats ? { stats } : {}),
      ...(extra.title ? { title: extra.title } : {}),
    });
  }
}
