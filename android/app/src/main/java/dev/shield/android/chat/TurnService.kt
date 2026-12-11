package dev.shield.android.chat

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

/**
 * Runs while a reply is being written, so leaving SHIELD or locking the
 * phone doesn't cost the connection or the reply. It holds nothing itself:
 * the connection lives in ShieldViewModel, and this only keeps the process in
 * the foreground with an ongoing notification ([TurnNotifier] writes it).
 */
class TurnService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = current ?: run {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(TurnNotifier.ONGOING_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        // Not restarted if the system kills it: the turn's connection went with it
        return START_NOT_STICKY
    }

    companion object {
        /** The notification to show; set before starting */
        @Volatile
        var current: Notification? = null

        /** False when Android refuses (the app is already in the background) */
        fun start(context: Context, notification: Notification): Boolean {
            current = notification
            return runCatching { context.startForegroundService(Intent(context, TurnService::class.java)) }.isSuccess
        }

        fun stop(context: Context) {
            current = null
            context.stopService(Intent(context, TurnService::class.java))
        }
    }
}
