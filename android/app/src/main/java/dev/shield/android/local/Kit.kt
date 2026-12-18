package dev.shield.android.local

import dev.shield.android.local.tools.ToolRequest

/**
 * What a chat's model is given besides its messages: [instructions], and
 * [tools] as OpenAPI declarations (JSON), which [call] runs. No tools: a
 * plain chat.
 */
class Kit(
    val instructions: String,
    val tools: List<String> = emptyList(),
    val call: suspend (ToolRequest) -> String = { "" },
    /** SHIELD's record of the chat's file work, sent with the question to a conversation that hasn't seen it */
    val record: String = "",
    /** The record changed since the conversation last saw it: send it even to a held one */
    val recordEveryTime: Boolean = false,
    /** After a reply: what to tell the model when its words and its tools don't agree, else null */
    val check: (String) -> String? = { null },
    /** Under a reply whose words still don't agree with its tools */
    val unbacked: String = "",
) {
    /**
     * Changes when the tools change, so a held conversation is started
     * again. Not the instructions: they're read when a conversation starts,
     * and a held one already saw what changed them (a new project, a note)
     * in its tool results. Starting again for those threw that away.
     */
    val key: String get() = tools.joinToString()

    /** About how many tokens it adds to every message */
    val tokens: Int get() = PhoneEngine.estimate(instructions) + tools.sumOf { PhoneEngine.estimate(it) }
}
