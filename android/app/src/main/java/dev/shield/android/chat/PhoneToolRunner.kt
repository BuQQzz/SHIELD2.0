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

    suspend fun ask(turnId: String, approvalId: String): Boolean {
        val answer = CompletableDeferred<Boolean>()
        waiting[approvalId] = turnId to answer
        return try {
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
        if (kind != null && !allowed(request, id, kind)) {
            step(ToolState.Denied, "You said no")
            return "The user said no to this. Don't try it again; ask what they'd like instead."
        }
        return try {
            val result = withContext(Dispatchers.IO) { tools.run(request, chatId) }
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
        apply(
            TurnApproval(
                turnId, approvalId, toolCallId, kind,
                title = if (kind == ApprovalKind.Edit) "Change $path?" else "Write $path?",
                detail = "In SHIELD's projects folder on this phone",
                preview = preview(request, kind),
            ),
        )
        val yes = approvals.ask(turnId, approvalId)
        apply(TurnApprovalClosed(approvalId, if (yes) ClosedDecision.AllowOnce else ClosedDecision.Deny, ClosedBy.Phone))
        return yes
    }

    companion object {
        private const val MAX_OUTPUT = 2_000
        private const val MAX_PREVIEW = 1_500

        fun preview(request: ToolRequest, kind: ApprovalKind): String = when (kind) {
            ApprovalKind.Edit -> "- " + request.text("old_text").replace("\n", "\n- ") + "\n+ " + request.text("new_text").replace("\n", "\n+ ")
            else -> request.text("content")
        }.let { if (it.length > MAX_PREVIEW) it.take(MAX_PREVIEW) + "\n…" else it }
    }
}
