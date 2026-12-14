/**
 * Tool Permission Bar
 *
 * A thin strip that sits directly above the composer when a tool call is
 * waiting on the user. It replaces the centered modal dialogs, which stole
 * focus and hid the conversation behind an overlay for what is usually a
 * one-word decision.
 */

import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowRight,
  FileText,
  FolderOpen,
  Globe,
  Pencil,
  Shield,
  SquareTerminal,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingToolRequest } from "@/hooks/useMCPDialogs";
import { trashName } from "@/utils/platform";
import {
  ChangeView,
  ModelScript,
  PathText,
  ProposedText,
} from "./permission/ProposedChange";

interface ToolPermissionBarProps {
  request: PendingToolRequest | null;
  onApprove: (remember: boolean) => void;
  onDeny: () => void;
}

function toolIcon(request: PendingToolRequest) {
  if (request.isDestructive) return Trash2;
  if (request.command !== undefined) return SquareTerminal;
  if (request.webTarget !== undefined) return Globe;
  if (request.previewContent !== undefined) return Pencil;
  if (request.isMutating) return FileText;
  if (
    request.toolName.startsWith("list") ||
    request.toolName.includes("directory")
  )
    return FolderOpen;
  return Shield;
}

export function ToolPermissionBar({
  request,
  onApprove,
  onDeny,
}: ToolPermissionBarProps) {
  const Icon = request ? toolIcon(request) : Shield;
  // Deletes, commands and AGENTS.md changes are confirmed one at a time
  // (useMCPDialogs)
  const oneAtATime =
    request?.isDestructive ||
    request?.command !== undefined ||
    request?.instructionsFile;

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.15 }}
          className="mx-auto mb-2 w-full max-w-3xl px-4"
        >
          <div
            className={`flex gap-3 rounded-xl bg-background px-3 py-2 text-sm shadow-card backdrop-blur ${
              request.command !== undefined || request.instructionsFile
                ? "items-start"
                : "items-center"
            }`}
          >
            <Icon
              className={`h-4 w-4 shrink-0 ${
                request.isDestructive
                  ? "text-red-500"
                  : request.isMutating
                    ? "text-amber-500"
                    : "text-muted-foreground"
              }`}
            />

            <div className="min-w-0 flex-1">
              {/* A flex row so a long path shortens with an ellipsis; as
                  inline text it ran under the Deny button */}
              <div className="flex min-w-0 items-baseline">
                {request.agent && (
                  <span className="mr-1.5 shrink-0 rounded bg-background/70 px-1.5 py-0.5 text-[11px] font-medium capitalize text-muted-foreground">
                    {request.agent}
                  </span>
                )}
                <span className="shrink-0 font-medium">
                  {request.isDestructive
                    ? `Move to ${trashName()}`
                    : request.command !== undefined
                      ? request.arguments?.background === true
                        ? "Run this in the background?"
                        : "Run this command?"
                      : request.instructionsFile
                        ? request.toolName === "write_file"
                          ? "Write AGENTS.md?"
                          : "Change AGENTS.md?"
                        : request.toolName}
                </span>
                {request.targetPath && (
                  <PathText path={request.targetPath} className="ml-2" />
                )}
                {request.webTarget && (
                  <span
                    className="ml-2 min-w-0 truncate text-xs text-muted-foreground"
                    title={request.webTarget}
                  >
                    {request.webTarget}
                  </span>
                )}
                {request.destinationPath && (
                  <>
                    <ArrowRight className="ml-1 h-3 w-3 shrink-0 self-center text-muted-foreground" />
                    <PathText path={request.destinationPath} className="ml-1" />
                  </>
                )}
                {request.previewContent !== undefined && (
                  <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                    · {request.previewContent.length} chars
                  </span>
                )}
              </div>
              {request.change && !request.instructionsFile && (
                <ChangeView change={request.change} />
              )}
              {request.instructionsFile && request.proposed !== undefined && (
                <ProposedText text={request.proposed} />
              )}
              {request.warnings?.map((warning) => (
                <p
                  key={warning.text}
                  data-warning={warning.level}
                  className={`mt-0.5 flex items-center gap-1 text-xs font-medium ${
                    warning.level === "danger"
                      ? "text-red-600 dark:text-red-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  <TriangleAlert className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 break-all">{warning.text}</span>
                </p>
              ))}
              {request.commandReason && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {request.commandReason}
                </p>
              )}
              {request.command !== undefined && (
                <code className="mt-1 block max-h-24 overflow-y-auto whitespace-pre-wrap break-all rounded bg-background/70 px-2 py-1 font-mono text-xs">
                  {request.command}
                </code>
              )}
              {request.modelScripts?.map((script) => (
                <ModelScript key={script.path} script={script} />
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={onDeny}
              >
                Deny
              </Button>
              {!oneAtATime && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => onApprove(true)}
                  title="Don't ask again for this tool until SHIELD is closed"
                >
                  Allow for session
                </Button>
              )}
              <Button
                size="sm"
                className="h-7 px-3 text-xs"
                onClick={() => onApprove(false)}
              >
                {request.isDestructive
                  ? `Move to ${trashName()}`
                  : request.command !== undefined
                    ? "Run"
                    : "Allow"}
              </Button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
