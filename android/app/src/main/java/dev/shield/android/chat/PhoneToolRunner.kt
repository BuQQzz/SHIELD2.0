package dev.shield.android.chat

import dev.shield.android.local.tools.PhoneTools
import dev.shield.android.local.tools.ToolError
import dev.shield.android.local.tools.ToolRequest
import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.ClosedBy
import dev.shield.android.protocol.ClosedDecision
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.ToolState
import dev.shield.android.protocol.ToolSummary
import dev.shield.android.protocol.TurnApproval
import dev.shield.android.protocol.TurnApprovalClosed
import dev.shield.android.protocol.TurnTool
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The phone's questions before a write, waiting for the user's answer.
 * One per PhoneChats; a stopped turn's questions are answered no.
 */
class PhoneApprovals {
    private val waiting = ConcurrentHashMap<String, Pair<String, CompletableDeferred<Boolean>>>()

    /** Shows the question with [show] once its answer is awaited, so even an instant answer counts */
    suspend fun ask(turnId: String, approvalId: String, show: () -> Unit): Boolean {
        val answer = CompletableDeferred<Boolean>()
        waiting[approvalId] = turnId to answer
        return try {
            show()
            answer.await()
        } finally {
            waiting.remove(approvalId)
        }
    }

    /** The user's answer; false when nothing waits on [approvalId] */
    fun answer(approvalId: String, allow: Boolean): Boolean = waiting[approvalId]?.second?.complete(allow) ?: false

    fun denyAll(turnId: String) = waiting.values.filter { it.first == turnId }.forEach { it.second.complete(false) }
}

/**
 * Runs one turn's tool calls: each shows as a step while it runs, and a
 * write in ask mode waits for the user's yes, as a PC turn's would. The
 * text returned is what the model reads next.
 */
class PhoneToolRunner(
    private val tools: PhoneTools,
    private val approvals: PhoneApprovals,
    private val turnId: String,
    private val chatId: String,
    private val mode: PermissionMode?,
    private val apply: (Frame) -> Unit,
) {
    /** What the user said no to in this turn: a tool and its file, never asked about again */
    private val refused = mutableSetOf<String>()

    /** Files changed in this turn, by tools that worked */
    private var changed = 0

    /**
     * After a reply: what the model is told when [text] says a file was
     * changed and no tool changed one; null when the words and the tools
     * agree. Only where it could have written.
     */
    fun check(text: String): String? =
        if (changed == 0 && tools.offered(mode).any { it.asks != null } && claimsChange(text)) NO_CHANGE else null

    suspend fun call(request: ToolRequest): String {
        val id = UUID.randomUUID().toString()
        val label = PhoneTools.label(request)
        val started = System.currentTimeMillis()
        fun step(state: ToolState, summary: String? = null, output: String? = null) = apply(
            TurnTool(
                turnId,
                ToolSummary(
                    id, request.name, label, state, summary,
                    durationMs = if (state == ToolState.Running) null else System.currentTimeMillis() - started,
                    output = output?.take(MAX_OUTPUT),
                    outputTruncated = output?.let { it.length > MAX_OUTPUT },
                ),
            ),
        )
        step(ToolState.Running)
        val kind = tools.asks(request, mode)
        val target = request.name + ":" + request.text("path").trim('/')
        return try {
            if (kind != null) {
                if (target in refused) {
                    step(ToolState.Denied, "You said no already")
                    return refusal(request, again = true)
                }
                withContext(Dispatchers.IO) { tools.check(request) }
                if (!allowed(request, id, kind)) {
                    refused += target
                    step(ToolState.Denied, "You said no")
                    return refusal(request, again = false)
                }
            }
            val result = withContext(Dispatchers.IO) { tools.run(request, chatId) }
            if (request.name in CHANGING) changed++
            step(ToolState.Done, result.lineSequence().first().take(120), result)
            result
        } catch (e: ToolError) {
            step(ToolState.Failed, e.message, e.message)
            "Error: ${e.message}"
        } catch (e: Exception) {
            step(ToolState.Failed, "Failed", e.message)
            "Error: ${e.message ?: "the tool failed"}"
        }
    }

    private suspend fun allowed(request: ToolRequest, toolCallId: String, kind: ApprovalKind): Boolean {
        val approvalId = UUID.randomUUID().toString()
        val path = request.text("path")
        val replaces = withContext(Dispatchers.IO) { tools.replaces(request) }
        val question = TurnApproval(
            turnId, approvalId, toolCallId, kind,
            title = when {
                kind == ApprovalKind.Edit -> "Change $path?"
                replaces -> "Replace $path?"
                else -> "Write $path?"
            },
            detail = "In SHIELD's projects folder on this phone",
            preview = preview(request, kind),
        )
        val yes = approvals.ask(turnId, approvalId) { apply(question) }
        apply(TurnApprovalClosed(approvalId, if (yes) ClosedDecision.AllowOnce else ClosedDecision.Deny, ClosedBy.Phone))
        return yes
    }

    companion object {
        private const val MAX_OUTPUT = 2_000

        private val CHANGING = setOf(PhoneTools.WRITE, PhoneTools.EDIT, PhoneTools.CREATE_FOLDER, PhoneTools.CREATE_PROJECT)

        /** "I added sunscreen to the packing list", "The file has been saved" */
        private val CLAIM = Regex(
            "\\bI(?:['\u2019]ve| have)?(?: just| now)?\\s+(?:added|created|updated|saved|written|wrote|changed|edited|made|put|removed|deleted|appended|inserted|included)\\b" +
                "|\\b(?:has|have) been (?:added|created|updated|saved|written|changed|edited|removed|deleted)\\b",
            RegexOption.IGNORE_CASE,
        )
        private val FILE_WORDS = Regex("\\b(?:file|list|project|folder|note|notes|document)s?\\b|\\.[a-z]{1,4}\\b", RegexOption.IGNORE_CASE)

        fun claimsChange(text: String): Boolean = CLAIM.containsMatchIn(text) && FILE_WORDS.containsMatchIn(text)

        /** Sent to the model when its words say a file changed and none did */
        const val NO_CHANGE =
            "SHIELD's check: your reply says a file was changed, but no file was changed in it: no tool ran. " +
                "If the user asked for a change to a file, make it now with the tools (read the file first). " +
                "Otherwise answer again without saying a file was changed."

        /** Under a reply that still says so after [NO_CHANGE], for the user */
        const val NO_CHANGE_NOTE = "*SHIELD's record: no file was changed in this reply.*"

        /**
         * What the model reads after a no. Small models took a no as a
         * hiccup: they asked again, then told the user it was done.
         */
        fun refusal(request: ToolRequest, again: Boolean): String {
            val what = request.text("path").ifBlank { "it" }
            return (if (again) "The user already said no to this in this reply. " else "The user said no. ") +
                "Nothing was written to $what. Don't try again. Tell the user it wasn't done, and ask what they'd like instead."
        }
        private const val MAX_PREVIEW = 1_500

        fun preview(request: ToolRequest, kind: ApprovalKind): String = when (kind) {
            ApprovalKind.Edit -> "- " + request.text("old_text").replace("\n", "\n- ") + "\n+ " + request.text("new_text").replace("\n", "\n+ ")
            else -> request.text("content")
        }.let { if (it.length > MAX_PREVIEW) it.take(MAX_PREVIEW) + "\n…" else it }
    }
}
