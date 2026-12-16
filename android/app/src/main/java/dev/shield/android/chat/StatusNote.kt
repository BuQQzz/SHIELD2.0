package dev.shield.android.chat

import dev.shield.android.data.ConnState
import dev.shield.android.local.ContextUse
import dev.shield.android.local.FileState
import dev.shield.android.protocol.ModelLoadState

/**
 * A card above the composer when chatting can't work right now, saying why
 * in plain words and offering the one thing that helps.
 */
data class StatusNote(
    val title: String,
    val body: String,
    val action: Action?,
    /** Off while a try is already under way; kept so the card doesn't jump */
    val actionEnabled: Boolean = true,
    /** Offers "Not now", which hides it under this key */
    val dismissKey: String? = null,
) {
    enum class Action { Retry, ChooseModel, NewChat }
}

/**
 * The note to show, if any. [lastOffline]: the last wait before a retry,
 * since connecting last worked. While a retry is under way (which can take
 * ten seconds against a sleeping PC) its reason stays up instead of the
 * note blinking off and on. A quick switch to the other address (no wait)
 * isn't worth a note on its own.
 */
fun statusNote(conn: ConnState, lastOffline: ConnState.Offline?, model: ModelPanel, pcName: String?, busy: Boolean): StatusNote? {
    val pc = pcName ?: "your PC"
    return when (conn) {
        is ConnState.Offline -> when {
            conn.retryInSeconds > 0 -> offline(pc, conn, trying = false)
            else -> lastOffline?.let { offline(pc, it, trying = true) }
        }
        is ConnState.Connecting -> lastOffline?.let { offline(pc, it, trying = true) }
        is ConnState.Connected -> when {
            busy -> null
            model.state == ModelLoadState.Failed -> StatusNote(
                "The model didn't load on $pc",
                model.error ?: "Try it again, or choose another.",
                StatusNote.Action.ChooseModel,
            )
            model.state != ModelLoadState.None -> null
            else -> StatusNote(
                "No model loaded on $pc",
                "Load one to chat. It runs on the PC's GPU.",
                StatusNote.Action.ChooseModel,
            )
        }
        is ConnState.Refused, ConnState.Unpaired -> null
    }
}

private fun sentences(a: String, b: String) = when {
    b.isEmpty() -> a
    a.isEmpty() -> b
    a.last() in ".!?" -> "$a $b"
    else -> "$a. $b"
}

private fun offline(pc: String, conn: ConnState.Offline, trying: Boolean): StatusNote {
    val body = if (conn.unreachable) {
        "It may be asleep or off, on another network, or its phone access may be turned off in SHIELD."
    } else conn.reason
    val retry = if (trying) "Trying again now…" else "Trying again in ${conn.retryInSeconds} s."
    return StatusNote("Can't reach $pc", sentences(body, retry), StatusNote.Action.Retry, actionEnabled = !trying)
}

/**
 * The note while chats run on the phone, or before a phone-only user has
 * picked a model: what's missing before a chat can start.
 */
fun phoneNote(phone: PhonePanel, busy: Boolean): StatusNote? {
    if (busy) return null
    val m = phone.model ?: return if (phone.phoneOnly) {
        StatusNote(
            "Choose a model for this phone",
            "It downloads once. Then chats run here, with no PC and no internet.",
            StatusNote.Action.ChooseModel,
        )
    } else null
    if (!phone.fits(m)) return StatusNote("${m.name} needs more memory", PhoneChats.tooBig(m, phone.memoryGb), StatusNote.Action.ChooseModel)
    return when (val f = phone.file(m)) {
        FileState.Ready -> (phone.engine as? EngineState.Failed)?.let {
            StatusNote("${m.name} didn't start on this phone", it.reason, StatusNote.Action.ChooseModel)
        }
        is FileState.Downloading -> StatusNote(
            "Downloading ${m.name}",
            if (f.waiting) "Waiting for a network. It carries on by itself."
            else "${percent(f.done, f.total)}% of ${gigabytes(f.total)}. You can leave SHIELD; it carries on.",
            null,
        )
        is FileState.Failed -> StatusNote("${m.name} didn't download", f.reason, StatusNote.Action.ChooseModel)
        FileState.Missing -> StatusNote(
            "Download ${m.name} to chat",
            "${gigabytes(m.sizeBytes)}, once. Then it runs on this phone.",
            StatusNote.Action.ChooseModel,
        )
    }
}

fun gigabytes(bytes: Long): String = "%.1f GB".format(bytes / 1e9)

fun percent(done: Long, total: Long): Int = if (total <= 0) 0 else (done * 100 / total).toInt().coerceIn(0, 100)

/**
 * A phone chat near the end of what its model holds at once: past 80%, and
 * again once its first messages are out of view. Each can be put off.
 */
fun contextNote(chatId: String?, context: ContextUse?, seen: Set<String>): StatusNote? {
    if (chatId == null || context == null) return null
    val window = "${context.limit / 1024}K"
    val note = when {
        context.dropped > 0 -> StatusNote(
            "The start of this chat is out of view",
            "The phone's model holds $window tokens at once, so it no longer sees the first " +
                (if (context.dropped == 1) "message" else "${context.dropped} messages") + ". A new chat starts fresh.",
            StatusNote.Action.NewChat,
            dismissKey = "$chatId:dropped",
        )
        context.percent >= 80 -> StatusNote(
            "This chat is nearly full",
            "It's using ${context.percent}% of the $window tokens the phone's model holds at once. " +
                "After that, its first messages drop out of view.",
            StatusNote.Action.NewChat,
            dismissKey = "$chatId:full",
        )
        else -> null
    }
    return note?.takeUnless { it.dismissKey in seen }
}
