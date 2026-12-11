package dev.shield.android.chat

import android.app.NotificationManager
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Buttons on SHIELD's notifications: reply to a finished reply, or allow or
 * deny a tool, without opening the app. They go through the running app's
 * connection ([handler], set while ShieldViewModel lives). With none, or
 * when it can't be done from there, a notification says so and opens the
 * chat (Android doesn't let a notification button open the app itself).
 */
class NotificationActions : BroadcastReceiver() {
    interface Handler {
        /** False if it can't go from here (another chat open, a reply running) */
        fun reply(chatId: String, text: String): Boolean
        fun approve(approvalId: String, allow: Boolean): Boolean
    }

    override fun onReceive(context: Context, intent: Intent) {
        val chatId = intent.getStringExtra(TurnNotifier.EXTRA_CHAT_ID)
        val manager = context.getSystemService(NotificationManager::class.java)
        val done = when (intent.action) {
            ACTION_REPLY -> {
                val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim()
                if (text.isNullOrEmpty() || chatId == null) false else handler?.reply(chatId, text) == true
            }
            ACTION_ALLOW, ACTION_DENY -> {
                val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
                approvalId != null && handler?.approve(approvalId, intent.action == ACTION_ALLOW) == true
            }
            else -> return
        }
        // A sent reply stays in its conversation (the app reposts it with
        // the reply); anything else has done its job
        if (!(done && intent.action == ACTION_REPLY)) manager.cancel(intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0))
        if (!done) TurnNotifier.couldNotSend(context, chatId, intent.action == ACTION_REPLY)
    }

    companion object {
        const val ACTION_REPLY = "dev.shield.android.REPLY"
        const val ACTION_ALLOW = "dev.shield.android.ALLOW"
        const val ACTION_DENY = "dev.shield.android.DENY"
        const val KEY_TEXT = "text"
        const val EXTRA_APPROVAL_ID = "approvalId"
        const val EXTRA_NOTIFICATION_ID = "notificationId"

        @Volatile
        var handler: Handler? = null
    }
}
