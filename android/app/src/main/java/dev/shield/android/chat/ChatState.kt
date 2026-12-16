package dev.shield.android.chat

import dev.shield.android.local.ContextUse
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatKind
import dev.shield.android.protocol.Plan
import dev.shield.android.protocol.ErrorCode
import dev.shield.android.protocol.ErrorFrame
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.Stats
import dev.shield.android.protocol.ToolSummary
import dev.shield.android.protocol.TurnApproval
import dev.shield.android.protocol.TurnApprovalClosed
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.TurnOutcome
import dev.shield.android.protocol.TurnStarted
import dev.shield.android.protocol.TurnStats
import dev.shield.android.protocol.TurnToken
import dev.shield.android.protocol.TurnTool

data class UiMessage(
    val id: String,
    val role: Role,
    val text: String,
    val tools: List<ToolSummary> = emptyList(),
    val stats: Stats? = null,
    /** The reply still being written */
    val live: Boolean = false,
    val failed: String? = null,
)

data class PendingApproval(
    val approvalId: String,
    val kind: ApprovalKind,
    val title: String,
    val detail: String,
    val reason: String?,
    val warnings: List<String>,
    val preview: String?,
)

/** One chat on screen: its messages and the turn running in it, if any. Pure: frames in, state out. */
data class ChatState(
    val chatId: String? = null,
    val title: String? = null,
    val messages: List<UiMessage> = emptyList(),
    /** The send waiting for turn.started, by requestId */
    val pendingSend: String? = null,
    val turnId: String? = null,
    val approval: PendingApproval? = null,
    val loading: Boolean = false,
    /** A request that failed before any turn began; shown once */
    val notice: String? = null,
    /** Frames of the running turn were missed (the connection dropped): reread the chat when it ends */
    val stale: Boolean = false,
    /**
     * This chat's tool approval mode; null: the default for new chats (a
     * new chat not yet changed, or one from before per-chat modes)
     */
    val mode: PermissionMode? = null,
    /** Null is a chat */
    val kind: ChatKind? = null,
    /** A code session's folder on the PC; a new one's is where its first message starts it */
    val folder: String? = null,
    val projectId: String? = null,
    /** A code session's checklist, from the PC */
    val plan: Plan? = null,
    /** How full the phone's model is with this chat, after its last reply; phone chats only */
    val context: ContextUse? = null,
    /** Which chat view this is: new for a new or opened chat, kept by everything else */
    val page: Long = nextPage(),
) {
    val busy: Boolean get() = pendingSend != null || turnId != null
    val isCode: Boolean get() = kind == ChatKind.Code

    /** The user sent [text]: shown at once, with a reply placeholder */
    fun sent(requestId: String, localId: String, text: String): ChatState = copy(
        messages = messages + UiMessage(localId, Role.User, text) + UiMessage(PLACEHOLDER, Role.Assistant, "", live = true),
        pendingSend = requestId,
        notice = null,
    )

    fun loadingChat(): ChatState = copy(loading = true)

    /**
     * New chat was pressed. While a reply is still coming it says why
     * nothing changed: a silent no-op let the next message go into this
     * chat once the reply ended (2026-12-11).
     */
    fun startNew(): ChatState = if (busy) copy(notice = NEW_CHAT_WHILE_BUSY) else ChatState()

    /** A new code session in [folder] (or the project's folder), started by its first message */
    fun startSession(folder: String?, projectId: String?): ChatState =
        if (busy) copy(notice = NEW_CHAT_WHILE_BUSY)
        else ChatState(kind = ChatKind.Code, folder = folder, projectId = projectId)

    /**
     * Back online after a drop. [activeTurn] is the turn the PC is still
     * running, if any. A turn of ours that ended meanwhile is closed here
     * (the chat is reread for its final text); one still running is marked
     * so the chat is reread once it ends, since some of its text was missed.
     */
    fun reconnected(activeTurn: String?): ChatState = when {
        turnId == null -> this
        activeTurn == turnId -> copy(stale = true)
        else -> copy(
            turnId = null,
            approval = null,
            stale = false,
            messages = messages.map { if (it.live) it.copy(live = false) else it },
        )
    }

    fun apply(frame: Frame): ChatState = when (frame) {
        is Chat -> if (frame.chat.id == chatId || chatId == null) copy(
            chatId = frame.chat.id,
            title = frame.chat.title,
            messages = withRunningTurn(frame.messages.map { it.toUi() }),
            mode = frame.chat.permissionMode ?: mode,
            kind = frame.chat.kind,
            folder = frame.chat.folder ?: folder,
            projectId = frame.chat.projectId ?: projectId,
            // A saved copy from the phone has no plan: keep the one shown
            plan = frame.plan ?: plan.takeIf { frame.requestId.isEmpty() },
            loading = false,
        ) else this
        is TurnStarted -> if (frame.requestId == pendingSend) copy(
            chatId = frame.chatId,
            turnId = frame.turnId,
            pendingSend = null,
            messages = messages.map { if (it.id == PLACEHOLDER) it.copy(id = frame.assistantMessageId) else it },
        ) else this
        is TurnToken -> mine(frame.turnId) { live ->
            live.copy(text = if (frame.reset == true) frame.text else live.text + frame.text)
        }
        is TurnTool -> mine(frame.turnId) { live ->
            val i = live.tools.indexOfFirst { it.toolCallId == frame.tool.toolCallId }
            live.copy(tools = if (i >= 0) live.tools.toMutableList().also { it[i] = frame.tool } else live.tools + frame.tool)
        }
        is TurnStats -> mine(frame.turnId) { it.copy(stats = frame.stats) }
        is TurnApproval -> if (frame.turnId == turnId) copy(
            approval = PendingApproval(
                frame.approvalId, frame.kind, frame.title, frame.detail, frame.reason, frame.warnings.orEmpty(), frame.preview,
            ),
        ) else this
        is TurnApprovalClosed -> if (approval?.approvalId == frame.approvalId) copy(approval = null) else this
        is TurnEnded -> if (frame.turnId == turnId) {
            val ended = mine(frame.turnId) { live ->
                live.copy(
                    live = false,
                    stats = frame.stats ?: live.stats,
                    failed = when (frame.outcome) {
                        TurnOutcome.Failed -> frame.error ?: "The reply failed on the desktop."
                        TurnOutcome.Stopped -> if (live.text.isBlank() && live.tools.isEmpty()) "Stopped" else null
                        TurnOutcome.Done -> null
                    },
                )
            }
            ended.copy(turnId = null, approval = null, title = frame.title ?: title)
        } else this
        is ErrorFrame -> if (frame.requestId != null && frame.requestId == pendingSend) copy(
            pendingSend = null,
            // The message didn't go through: drop the empty reply, keep what the user wrote
            messages = messages.filterNot { it.id == PLACEHOLDER },
            notice = frame.message,
        ) else this
        else -> this
    }

    /**
     * The finished messages, as the phone saves them: no reply still being
     * written, and no empty reply that failed or was stopped. Saved
     * messages have no times of their own; [now] stands in.
     */
    fun saved(now: String): List<Message> = messages
        .filterNot { it.live || it.id == PLACEHOLDER || (it.role == Role.Assistant && it.text.isBlank() && it.tools.isEmpty()) }
        .map { Message(it.id, it.role, it.text, now, it.tools.ifEmpty { null }, it.stats) }

    /**
     * The PC's copy of the chat, keeping what this phone has of a send or
     * reply still under way: the copy can be read just before the send
     * reached the PC. Taken as is, it dropped the new message and its reply,
     * and the reply's text then went onto the previous answer (2026-12-12,
     * a reply from the notification right after reconnecting).
     */
    private fun withRunningTurn(saved: List<UiMessage>): List<UiMessage> {
        if (!busy) return saved
        val from = messages.indexOfLast { it.role == Role.User }
        if (from < 0) return saved
        val mine = messages.drop(from)
        val ids = mine.map { it.id }.toSet()
        val asked = mine.first().text
        // The PC may already have them, under its own ids for the question
        val theirs = saved.filterNot { it.id in ids }
        val cut = theirs.indexOfLast { it.role == Role.User && it.text == asked }
        val before = if (cut >= 0 && theirs.drop(cut + 1).all { it.role == Role.Assistant }) theirs.take(cut) else theirs
        return before + mine
    }

    /** Changes the live reply of [turn], if that's the turn running here */
    private fun mine(turn: String, change: (UiMessage) -> UiMessage): ChatState {
        if (turn != turnId) return this
        val i = messages.indexOfLast { it.role == Role.Assistant }
        if (i < 0) return this
        return copy(messages = messages.toMutableList().also { it[i] = change(it[i]) })
    }

    companion object {
        const val PLACEHOLDER = "pending-reply"
        const val NEW_CHAT_WHILE_BUSY = "A reply is still coming. Stop it or let it finish, then start a new chat."

        private val pages = java.util.concurrent.atomic.AtomicLong()
        private fun nextPage() = pages.incrementAndGet()

        /** Errors the user can do something about, in words */
        fun isRetryable(code: ErrorCode) = code == ErrorCode.Busy || code == ErrorCode.DesktopWindowClosed
    }
}

private fun Message.toUi() = UiMessage(id, role, text, tools.orEmpty(), stats)
