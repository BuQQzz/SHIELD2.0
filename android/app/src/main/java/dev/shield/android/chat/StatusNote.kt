package dev.shield.android.chat

import dev.shield.android.data.ConnState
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
) {
    enum class Action { Retry, ChooseModel }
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
