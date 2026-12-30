import { readFailedEditFiles, recordNoteFor } from "../workLedger";
import { readProjectFile } from "../projectFile";
import { checkPlan } from "../sessionPlan";
import { unbackedClaimsNote } from "../unbackedClaims";
import { useConversationStore } from "@/stores/conversation-store";
import { useTeamStore } from "@/stores/team-store";
import { unbackedRoleNote } from "../../agents/teamClaims";

/**
 * After a turn in a code session: when the final reply talks about a change
 * whose edit failed and is still not in the file, put SHIELD's record under
 * the reply, for the user; and check the plan's completed steps the same way.
 * With them, reviews and figures on a page that nobody gave the model.
 */
export async function noteUnappliedEdits(): Promise<void> {
  const conversation = useConversationStore.getState().currentConversation;
  const answer = conversation?.messages.at(-1);
  if (!conversation || answer?.role !== "assistant") return;
  const files = await readFailedEditFiles(
    conversation.messages,
    readProjectFile
  );
  checkPlan(conversation.messages, files);
  const note = recordNoteFor(answer.content, conversation.messages, files);
  // An agent team's answer that credits a role which never ran
  const team = useTeamStore.getState();
  const teamNote = (conversation as { team?: boolean }).team
    ? unbackedRoleNote(
        answer.content,
        (team.runsByConversation[conversation.id] ?? []).slice(
          team.turnStart[conversation.id] ?? 0
        )
      )
    : "";
  const claims = await unbackedClaimsNote(
    conversation.messages,
    readProjectFile
  );
  const combined = [[note, teamNote].filter(Boolean).join(" "), claims]
    .filter(Boolean)
    .join("\n");
  if (!combined) return;
  useConversationStore.getState().updateConversation({
    messages: conversation.messages.map((message) =>
      message.id === answer.id ? { ...message, recordNote: combined } : message
    ),
  });
}
