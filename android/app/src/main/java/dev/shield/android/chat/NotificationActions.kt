package dev.shield.android.chat

import android.app.NotificationManager
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Buttons on SHIELD's notifications: reply to a finished reply, or allow or
 * deny a tool, without opening the app. They go through the running app's
 * connection ([handler], set while ShieldViewModel lives). With none, or
 * when it can't be done from there, a notification says so and opens the
 * chat (Android doesn't let a notification button open the app itself).
 */
class NotificationActions : BroadcastReceiver() {
    interface Handler {
        /**
         * Reconnects if Android dropped the connection while SHIELD sat in
         * the background, then sends. False if it couldn't (another chat
         * open, or the PC didn't answer in time).
         */
        suspend fun reply(chatId: String, text: String): Boolean
        suspend fun approve(approvalId: String, allow: Boolean): Boolean
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != ACTION_REPLY && action != ACTION_ALLOW && action != ACTION_DENY) return
        val chatId = intent.getStringExtra(TurnNotifier.EXTRA_CHAT_ID)
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim()
        val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
        val manager = context.getSystemService(NotificationManager::class.java)
        val app = context.applicationContext
        // Reconnecting can take a few seconds: keep the broadcast open meanwhile
        val pending = goAsync()
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).launch {
            try {
                val h = handler
                val done = runCatching {
                    when (action) {
                        ACTION_REPLY -> !text.isNullOrEmpty() && chatId != null && h?.reply(chatId, text) == true
                        else -> approvalId != null && h?.approve(approvalId, action == ACTION_ALLOW) == true
                    }
                }.getOrDefault(false)
                // A sent reply stays in its conversation (the app reposts it
                // with the reply); anything else has done its job
                if (!(done && action == ACTION_REPLY)) manager.cancel(intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0))
                if (!done) TurnNotifier.couldNotSend(app, chatId, action == ACTION_REPLY)
            } finally {
                pending.finish()
            }
        }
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
