package dev.shield.android.local

import dev.shield.android.protocol.Stats
import kotlinx.serialization.Serializable

/** Which part of the phone runs the model */
enum class Chip { Gpu, Cpu }

/** Where a model runs, and whether it drafts ahead (see [startEngine]) */
data class Started(val chip: Chip, val drafts: Boolean)

/** One message of a chat, as the model is given it */
data class Said(val user: Boolean, val text: String)

/**
 * How full a chat is: [used] of the [limit] tokens the model holds at
 * once. [dropped]: its first messages, out of the model's view to make room.
 */
@Serializable
data class ContextUse(
    val used: Int,
    val limit: Int,
    val dropped: Int = 0,
    /** The instructions and tools, which every message carries; 0 in chats from before tools */
    val fixed: Int = 0,
) {
    val percent: Int get() = if (used <= 0) 0 else (used * 100 / limit).coerceIn(1, 100)
}

/** A reply's end: its stats and the chat's fill, both null when it was stopped */
data class Reply(val stats: Stats?, val context: ContextUse?, val stopped: Boolean)
