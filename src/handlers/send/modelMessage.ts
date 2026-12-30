/** The user's message as the model gets it, with SHIELD's notes after it */

import { unrunToolCallsNote } from "../mcpMessageHandler";
import { readFailedEditFiles, takeLedgerNote } from "../workLedger";
import { readProjectFile } from "../projectFile";
import { userEditsNote } from "../userEdits";
import { recallFor } from "../memoryRecall";
import { forgetPlanSeen, planRemarks, takePlanNote } from "../sessionPlan";
import { isCarryOn, resumeNote } from "../resumeNote";
import { buildMCPRetryPrompt, isLikelyMCPToolIntent } from "../mcpRetryPolicy";
import { useConversationStore } from "@/stores/conversation-store";
import { useMemoryNotesStore } from "@/stores/memory-notes-store";
import {
  CHANGE_NOTE,
  isChangeRequest,
  isProjectQuestion,
  QUESTION_NOTE,
} from "../../agents/teamRouting";
import type { MessageHandlerProps, SendSettings } from "./handlerProps";

const FILE_WORDS =
  /\b(?:folders?|director(?:y|ies)|dirs?|workspace|files?|paths?|projects?|repos?|repositor(?:y|ies)|codebase|readme)\b|\bin here\b/i;
/** main.ts, notes.txt, package.json */
const FILE_NAME =
  /\b[\w-]+\.(?:[cm]?[jt]sx?|json|md|txt|py|html?|css|scss|ya?ml|toml|xml|csv|log|ini|cfg|env|ps1|bat|cmd|sh|cs|java|go|rs|c|cpp|h|hpp|rb|php|sql)\b/i;
/** Library names, not files: "the newest Node.js release" */
const LIBRARY_NAMES = /\b(?:node|vue|next|nuxt|react|express|three|d3)\.js\b/gi;

/** C:\Users\..., ./src, ../docs */
const PATH = /\b[a-z]:[\\/]|(?:^|[\s"'`(])\.{1,2}[\\/]/i;

/**
 * Whether a message is about the user's files - "what's in this folder?",
 * "read notes.txt", "how is this project laid out?" - rather than a
 * question the model answers from what it knows.
 */
export function refersToFiles(content: string): boolean {
  return (
    FILE_WORDS.test(content) ||
    FILE_NAME.test(content.replace(LIBRARY_NAMES, "")) ||
    PATH.test(content)
  );
}

/**
 * The message sent to the model: the user's text with the folder, SHIELD's
 * record of the work, the plan, the team's routing note, what memory
 * recalls and how the last turn ended. Only the model sees these; the
 * stored message is the user's text.
 */
export async function modelMessage(
  content: string,
  modelNote: string | undefined,
  {
    currentConversation,
    settings,
    fileTools,
    teamMode,
    isMCPReady,
  }: {
    currentConversation: MessageHandlerProps["currentConversation"];
    settings: SendSettings;
    fileTools: boolean;
    teamMode: boolean;
    isMCPReady: boolean;
  }
): Promise<string> {
  let messageWithContext = content;
  const allowedTools = settings.mcp.allowedTools ?? [];
  const shouldForceMCPFirstAttempt =
    fileTools &&
    !teamMode &&
    isMCPReady &&
    allowedTools.length > 0 &&
    isLikelyMCPToolIntent(content);

  if (shouldForceMCPFirstAttempt) {
    messageWithContext = buildMCPRetryPrompt(content, allowedTools);
  }

  // The system prompt names the folder, yet Qwen3-Coder still guessed
  // Documents and then its own project path for "what's in this folder?".
  // Restated next to the request, where recency makes it hard to miss -
  // for requests about files only: next to every message it sent the
  // model listing and reading files for questions like "explain MCP"
  // (2026-09-25). Only the model sees this; the stored message is the
  // user's text.
  const workspace = settings.mcp.workspaceFolder;
  if (
    fileTools &&
    workspace &&
    settings.mcp.enabled &&
    isMCPReady &&
    (refersToFiles(content) || isLikelyMCPToolIntent(content))
  ) {
    messageWithContext += `\n\n[Current folder: ${workspace}]`;
  }

  // The last turn ended at the tool-round limit with calls still pending
  const unrun = currentConversation?.messages.at(-1)?.unrunToolCalls;
  if (unrun?.length) {
    messageWithContext += `\n\n${unrunToolCallsNote(unrun)}`;
  }

  // What the model changed and ran, from the tools' results - sent after
  // new work, so its own earlier claims are not its only record. Then the
  // session's plan while steps are open: it lives on the conversation,
  // so clearing the model's history never loses it
  if (fileTools && currentConversation) {
    const edits = await userEditsNote(currentConversation.id, readProjectFile);
    if (edits) messageWithContext += `\n\n${edits}`;
    const files = await readFailedEditFiles(
      currentConversation.messages,
      readProjectFile
    );
    const record = takeLedgerNote(
      currentConversation.id,
      currentConversation.messages,
      workspace,
      files
    );
    if (record) messageWithContext += `\n\n${record}`;
    // The orchestrator has no update_plan: its plan is built from its
    // delegations (agents/teamPlan.ts), so the note that says "keep it
    // current with update_plan" is not sent
    const plan = useConversationStore.getState().currentConversation?.plan;
    // Picking the task back up: the plan goes along whether or not the
    // model was sent this version a moment ago
    if (isCarryOn(content)) forgetPlanSeen(currentConversation.id);
    const planText = teamMode
      ? ""
      : takePlanNote(
          currentConversation.id,
          currentConversation.messages,
          plan,
          planRemarks(plan?.steps ?? [], currentConversation.messages, files)
        );
    if (planText) messageWithContext += `\n\n${planText}`;
    // A question goes to the reviewer, a change straight to the coder
    if (teamMode && isProjectQuestion(content)) {
      messageWithContext += `\n\n${QUESTION_NOTE}`;
    } else if (teamMode && isChangeRequest(content)) {
      messageWithContext += `\n\n${CHANGE_NOTE}`;
    }
  }

  // Earlier conversations that may bear on this message, found by
  // SHIELD rather than left for the model to think of searching
  // Not to a hosted model that may keep it (sharesMemory)
  if (currentConversation && useMemoryNotesStore.getState().shared) {
    const recall = await recallFor(content, currentConversation.id);
    if (recall) messageWithContext += `\n\n${recall}`;
  }

  // How the last turn ended, when it did not end properly or the user
  // asks for the work to go on (resumeNote.ts). Last, nearest the reply
  if (currentConversation) {
    const resume = resumeNote(
      currentConversation.messages,
      content,
      teamMode
        ? undefined
        : useConversationStore.getState().currentConversation?.plan
    );
    if (resume) messageWithContext += `\n\n${resume}`;
  }

  if (modelNote) messageWithContext += `\n\n${modelNote}`;
  return messageWithContext;
}
