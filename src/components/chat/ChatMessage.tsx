import { cn } from "@/lib/utils";
import {
  Copy,
  Check,
  ArrowRight,
  Edit2,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { motion } from "framer-motion";
import { LazyMessageContent } from "../lazy";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { useState, useMemo, memo, Suspense } from "react";
import { Button } from "@/components/ui/button";
import type { GenerationStats, SearchResult } from "@/types/electron";
import { extractToolCalls } from "@/handlers/mcpToolHandler";
import { stepLabel } from "./turns";
import { displayContent } from "./message/displayContent";
import { MessageEditor } from "./message/MessageEditor";
import { MessageSources } from "./message/MessageSources";
import { RecordNote } from "./message/RecordNote";
import { ReplyStats } from "./message/ReplyStats";
import { UnparseableOutput } from "./message/UnparseableOutput";

interface MessageProps {
  role: "user" | "assistant";
  content: string;
  isStreaming?: boolean;
  sources?: SearchResult[];
  thinking?: string; // Chain-of-thought analysis from models
  isThinking?: boolean; // True while streaming thinking content
  /** Tokens and speed of this reply */
  stats?: GenerationStats;
  /** SHIELD's record, when this reply claims a change that was never made */
  recordNote?: string;
  onContinue?: () => void;
  onEdit?: (newContent: string) => void;
  onRegenerate?: () => void;
  /**
   * "part": one step of an assistant reply, drawn inside AssistantTurn,
   * which supplies the avatar, name, actions and stats once for the reply.
   */
  variant?: "message" | "part";
}

export const ChatMessage = memo(function ChatMessage({
  role,
  content: rawContent,
  isStreaming,
  sources,
  thinking,
  isThinking,
  stats,
  recordNote,
  onContinue,
  onEdit,
  onRegenerate,
  variant = "message",
}: MessageProps) {
  // Tool call markup is plumbing between the model and the MCP layer, not
  // something the user should read. The raw text is still what gets parsed
  // and what is stored - this only affects what is shown.
  // While streaming, a call that is still being written is held back too,
  // and a "preparing" line stands in for it until the tool row appears.
  // Memoised: the list re-renders on every streamed token, and finished
  // messages should not be re-parsed each time.
  const { content, pendingTool, pendingTarget } = useMemo(
    () => displayContent(role, rawContent, isStreaming),
    [role, rawContent, isStreaming]
  );

  // A reply that was nothing but a tool call has nothing left to show once
  // the markup is stripped. Hiding it is right ONLY when the call actually
  // parsed, because then the tool row below reports what happened. If it did
  // not parse, hiding the message leaves a blank screen and the user has no
  // idea the model replied at all - so show the raw text instead.
  const strippedToNothing =
    role === "assistant" &&
    !isStreaming &&
    content.trim() === "" &&
    !thinking &&
    rawContent.trim() !== "";

  const producedAToolCall = useMemo(
    () => strippedToNothing && extractToolCalls(rawContent).length > 0,
    [strippedToNothing, rawContent]
  );

  const unparseableOutput = strippedToNothing && !producedAToolCall;

  const isUser = role === "user";
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] = useState(content);

  if (producedAToolCall) return null;

  if (unparseableOutput) {
    return <UnparseableOutput rawContent={rawContent} />;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const handleStartEdit = () => {
    setIsEditing(true);
    setEditedContent(content);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditedContent(content);
  };

  const handleSaveEdit = () => {
    if (editedContent.trim() && onEdit) {
      onEdit(editedContent.trim());
      setIsEditing(false);
    }
  };

  // The text of the message, and what follows it (Continue, sources).
  // Shared by both variants.
  const body = (
    <>
      {isEditing ? (
        <MessageEditor
          value={editedContent}
          onChange={setEditedContent}
          onSave={handleSaveEdit}
          onCancel={handleCancelEdit}
        />
      ) : (
        <div className="space-y-2">
          {/* Show thinking indicator for assistant messages with chain-of-thought */}
          {!isUser && (thinking || isThinking) && (
            <ThinkingIndicator
              thinking={thinking || ""}
              isStreaming={isThinking}
              defaultExpanded={false}
            />
          )}

          {/* The answer reads in full white; thinking and tool work stay grey */}
          <div
            className={cn(
              "text-sm prose prose-sm max-w-none dark:prose-invert",
              isUser ? "text-muted-foreground" : "text-foreground"
            )}
          >
            <Suspense
              fallback={<div className="animate-pulse">Loading...</div>}
            >
              <LazyMessageContent content={content} />
            </Suspense>
            {pendingTool !== null && (
              <div className="not-prose mt-1 flex items-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>
                  {pendingTool
                    ? `${stepLabel(pendingTool, "filesystem", pendingTarget, "running")}…`
                    : "Preparing a tool call…"}
                </span>
              </div>
            )}
            {isStreaming && pendingTool === null && (
              <motion.span
                animate={{ opacity: [1, 0] }}
                transition={{
                  duration: 0.8,
                  repeat: Infinity,
                  repeatType: "reverse",
                }}
                className="inline-block w-2 h-4 ml-1 bg-primary"
              />
            )}
          </div>
        </div>
      )}
    </>
  );

  const extras = (
    <>
      {recordNote && !isStreaming && <RecordNote note={recordNote} />}
      {onContinue && !isStreaming && (
        <Button
          onClick={onContinue}
          variant="outline"
          size="sm"
          className="mt-2"
        >
          <ArrowRight className="h-4 w-4 mr-1" />
          Continue
        </Button>
      )}
      {sources && sources.length > 0 && !isStreaming && (
        <MessageSources sources={sources} />
      )}
    </>
  );

  if (variant === "part") {
    return (
      <div className="space-y-2">
        {body}
        {extras}
      </div>
    );
  }

  const actionClass =
    "rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-foreground/5 focus-visible:opacity-100 group-hover:opacity-100";
  const copyButton = (
    <button
      onClick={handleCopy}
      className={actionClass}
      aria-label="Copy message"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-signal" />
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
    </button>
  );

  // Your message: a soft bubble on the right, no avatar or name
  if (isUser) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="group flex flex-col items-end"
      >
        <div
          className={cn(
            "rounded-2xl bg-soft px-4 py-2.5 [&_.prose]:text-foreground",
            isEditing ? "w-full" : "max-w-[80%]"
          )}
        >
          {body}
        </div>
        {!isEditing && (
          <div className="flex gap-0.5 pt-1">
            {onEdit && (
              <button
                onClick={handleStartEdit}
                className={actionClass}
                aria-label="Edit message"
              >
                <Edit2 className="h-3.5 w-3.5" />
              </button>
            )}
            {copyButton}
          </div>
        )}
        {extras}
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="group space-y-2 overflow-hidden"
    >
      {body}
      <div className="flex items-center gap-0.5 text-[11px] text-muted-foreground/70">
        {copyButton}
        {!isStreaming && onRegenerate && (
          <button
            onClick={onRegenerate}
            className={actionClass}
            aria-label="Regenerate response"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
        {stats && !isStreaming && stats.outputTokens > 0 && (
          <ReplyStats stats={stats} />
        )}
      </div>
      {extras}
    </motion.div>
  );
});
