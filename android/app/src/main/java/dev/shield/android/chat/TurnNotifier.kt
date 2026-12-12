package dev.shield.android.chat

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.app.RemoteInput
import android.content.Intent
import android.graphics.drawable.Icon
import dev.shield.android.MainActivity
import dev.shield.android.R
import dev.shield.android.protocol.Role
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * Notifications for a reply written while SHIELD isn't on screen:
 * - while a turn runs, an ongoing one from [TurnService] (which keeps the
 *   connection alive in the background), saying whether it waits on approval
 * - when the turn ends with SHIELD in the background, the start of the reply
 * - when a tool asks for approval with SHIELD in the background, a prompt
 * Each opens the chat it's about. The finished reply takes a typed reply and
 * the approval has Allow once and Deny ([NotificationActions]). Coming back
 * to SHIELD clears them.
 */
class TurnNotifier(
    private val context: Context,
    scope: CoroutineScope,
    private val chat: StateFlow<ChatState>,
) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val foreground = MutableStateFlow(true)
    private var running = false

    init {
        manager.createNotificationChannels(
            listOf(
                NotificationChannel(CH_ONGOING, "Reply in progress", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while SHIELD writes a reply, so it keeps going when you leave the app"
                    setShowBadge(false)
                },
                NotificationChannel(CH_DONE, "Finished replies", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "A reply that finished while SHIELD was in the background"
                },
                NotificationChannel(CH_APPROVAL, "Approvals", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "A tool waiting for your OK while SHIELD is in the background"
                },
            ),
        )
        scope.launch {
            var prev = chat.value
            combine(chat, foreground) { c, f -> c to f }.collect { (now, fg) ->
                onChange(prev, now, fg)
                prev = now
            }
        }
    }

    @Volatile private var holding = false

    /**
     * Keeps SHIELD running while a notification button reconnects and
     * sends ([on]), so Android doesn't freeze it halfway. Let go, it stops
     * unless a reply is now running.
     */
    fun hold(on: Boolean) {
        holding = on
        if (on && !running) {
            running = TurnService.start(
                context,
                Notification.Builder(context, CH_ONGOING)
                    .setSmallIcon(R.drawable.ic_launcher_monochrome)
                    .setContentTitle("SHIELD")
                    .setContentText("Sending…")
                    .setOngoing(true)
                    .setCategory(Notification.CATEGORY_PROGRESS)
                    .build(),
            )
        } else if (!on && running && !chat.value.busy) {
            running = false
            TurnService.stop(context)
        }
    }

    /** From the activity: true between onStart and onStop */
    fun setForeground(on: Boolean) {
        foreground.value = on
        if (on) {
            manager.cancel(DONE_ID)
            manager.cancel(APPROVAL_ID)
            manager.cancel(NOT_SENT_ID)
        }
    }

    private fun onChange(prev: ChatState, now: ChatState, fg: Boolean) {
        if (now.busy && !running) {
            running = TurnService.start(context, ongoing(now))
        } else if (now.busy && running && (!prev.busy || (prev.approval == null) != (now.approval == null))) {
            // Also when a send from the notification starts: "Sending…" gives way
            manager.notify(ONGOING_ID, ongoing(now).also { TurnService.current = it })
        }
        if (!now.busy && running && !holding) {
            running = false
            TurnService.stop(context)
        }
        if (prev.busy && !now.busy && !fg) done(now)
        if (now.approval != null && prev.approval?.approvalId != now.approval.approvalId && !fg) approval(now)
        if (now.approval == null && prev.approval != null) manager.cancel(APPROVAL_ID)
    }

    private fun ongoing(c: ChatState): Notification =
        Notification.Builder(context, CH_ONGOING)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(c.title ?: "SHIELD")
            .setContentText(if (c.approval != null) "Waiting for your approval" else "Writing a reply…")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setContentIntent(open(c.chatId))
            .build()

    /**
     * The chat as a conversation, like a messaging app's: the last few
     * messages from you and SHIELD, with a reply box. [quiet] reposts it
     * without a sound, after you replied from it.
     */
    private fun done(c: ChatState, quiet: Boolean = false) {
        val me = Person.Builder().setName("You").setKey("me").build()
        val shield = Person.Builder()
            .setName("SHIELD")
            .setKey("shield")
            .setIcon(Icon.createWithResource(context, R.mipmap.ic_launcher))
            .build()
        val style = Notification.MessagingStyle(me).setConversationTitle(c.title)
        // A reply still being written isn't shown: it lands in the next post
        val recent = c.messages.filter { !it.live && (it.text.isNotBlank() || it.failed != null || it.role == Role.User) }.takeLast(RECENT)
        val start = System.currentTimeMillis() - recent.size
        recent.forEachIndexed { i, m ->
            val text = when {
                m.failed != null -> "The reply didn't finish: ${m.failed}"
                m.text.isBlank() -> "…"
                else -> plain(m.text)
            }
            style.addMessage(Notification.MessagingStyle.Message(text, start + i, if (m.role == Role.User) null else shield))
        }
        if (recent.isEmpty()) style.addMessage(Notification.MessagingStyle.Message("The reply is ready.", start, shield))
        manager.notify(
            DONE_ID,
            Notification.Builder(context, CH_DONE)
                .setSmallIcon(R.drawable.ic_launcher_monochrome)
                .setStyle(style)
                .setOnlyAlertOnce(quiet)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setContentIntent(open(c.chatId))
                .apply { if (c.chatId != null) addAction(replyAction(c.chatId)) }
                .build(),
        )
    }

    /** After a reply typed in the notification: show it in the conversation, quietly */
    fun repliedFromNotification(c: ChatState) = done(c, quiet = true)

    private fun approval(c: ChatState) {
        val a = c.approval ?: return
        manager.notify(
            APPROVAL_ID,
            Notification.Builder(context, CH_APPROVAL)
                .setSmallIcon(R.drawable.ic_launcher_monochrome)
                .setContentTitle("Approve: ${a.title}")
                .setContentText(a.detail.ifBlank { c.title ?: "A tool is waiting for your OK" })
                .setStyle(Notification.BigTextStyle().bigText(a.detail))
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setContentIntent(open(c.chatId))
                .addAction(approvalAction(a.approvalId, c.chatId, allow = false))
                .addAction(approvalAction(a.approvalId, c.chatId, allow = true))
                .build(),
        )
    }

    /** Type a reply right in the notification */
    private fun replyAction(chatId: String): Notification.Action {
        val input = RemoteInput.Builder(NotificationActions.KEY_TEXT).setLabel("Reply to SHIELD").build()
        val intent = Intent(context, NotificationActions::class.java)
            .setAction(NotificationActions.ACTION_REPLY)
            .putExtra(EXTRA_CHAT_ID, chatId)
            .putExtra(NotificationActions.EXTRA_NOTIFICATION_ID, DONE_ID)
        // Mutable: the system adds the typed text to it
        val pending = PendingIntent.getBroadcast(context, chatId.hashCode(), intent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_launcher_monochrome), "Reply", pending)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(false)
            .setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY)
            .build()
    }

    private fun approvalAction(approvalId: String, chatId: String?, allow: Boolean): Notification.Action {
        val intent = Intent(context, NotificationActions::class.java)
            .setAction(if (allow) NotificationActions.ACTION_ALLOW else NotificationActions.ACTION_DENY)
            .putExtra(NotificationActions.EXTRA_APPROVAL_ID, approvalId)
            .putExtra(EXTRA_CHAT_ID, chatId)
            .putExtra(NotificationActions.EXTRA_NOTIFICATION_ID, APPROVAL_ID)
        val pending = PendingIntent.getBroadcast(
            context,
            approvalId.hashCode() * 2 + if (allow) 1 else 0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Action.Builder(
            Icon.createWithResource(context, R.drawable.ic_launcher_monochrome),
            if (allow) "Allow once" else "Deny",
            pending,
        ).build()
    }

    private fun open(chatId: String?): PendingIntent = openIntent(context, chatId)

    companion object {
        const val ACTION_OPEN_CHAT = "dev.shield.android.OPEN_CHAT"
        const val EXTRA_CHAT_ID = "chatId"
        const val ONGOING_ID = 1
        private const val DONE_ID = 2
        private const val APPROVAL_ID = 3
        private const val NOT_SENT_ID = 4
        /** Messages shown in the conversation notification */
        private const val RECENT = 6
        private const val CH_ONGOING = "turn"
        private const val CH_DONE = "reply"
        private const val CH_APPROVAL = "approval"

        private fun openIntent(context: Context, chatId: String?): PendingIntent {
            val intent = Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_CHAT)
                .putExtra(EXTRA_CHAT_ID, chatId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            return PendingIntent.getActivity(
                context,
                chatId?.hashCode() ?: 0,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }

        /**
         * A notification button that couldn't go through the app (it was
         * closed, or busy with another chat): tapping this opens the chat.
         */
        fun couldNotSend(context: Context, chatId: String?, reply: Boolean) {
            context.getSystemService(NotificationManager::class.java).notify(
                NOT_SENT_ID,
                Notification.Builder(context, CH_DONE)
                    .setSmallIcon(R.drawable.ic_launcher_monochrome)
                    .setContentTitle(if (reply) "Reply not sent" else "Not answered")
                    .setContentText(if (reply) "Open SHIELD to send it from the chat." else "Open SHIELD to answer the approval.")
                    .setAutoCancel(true)
                    .setContentIntent(openIntent(context, chatId))
                    .build(),
            )
        }

        /** Markdown reduced to what a notification can show */
        internal fun plain(markdown: String): String = markdown
            .replace(Regex("```[\\s\\S]*?```"), " [code] ")
            .replace(Regex("!?\\[([^\\]]*)]\\([^)]*\\)"), "$1")
            .replace(Regex("(?m)^\\s{0,3}(#{1,6}|>|[-*+]|\\d+\\.)\\s+"), "")
            .replace(Regex("[*_`~]"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
            .let { if (it.length > 400) it.take(399).trimEnd() + "…" else it }
    }
}
