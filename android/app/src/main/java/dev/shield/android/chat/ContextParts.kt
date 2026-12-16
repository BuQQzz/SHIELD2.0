package dev.shield.android.chat

import dev.shield.android.local.ContextUse
import dev.shield.android.local.PhoneEngine
import dev.shield.android.protocol.Role
import kotlin.math.roundToInt

/** What fills a phone chat's context, in tokens; the three add up to [ContextUse.used] */
data class ContextParts(val instructions: Int, val yours: Int, val replies: Int)

/**
 * Splits the runtime's count, which is only a total: the instructions are
 * a fixed size, and the rest goes to your messages and the replies by their
 * estimated share. Only the messages still in the model's view count.
 */
fun contextParts(context: ContextUse, messages: List<UiMessage>): ContextParts {
    if (context.used <= 0) return ContextParts(0, 0, 0)
    val seen = messages.filter { it.text.isNotBlank() }.drop(context.dropped)
    val instructions = minOf(context.fixed.takeIf { it > 0 } ?: PhoneEngine.INSTRUCTION_TOKENS, context.used)
    val rest = context.used - instructions
    val yours = seen.filter { it.role == Role.User }.sumOf { PhoneEngine.estimate(it.text) }
    val replies = seen.filter { it.role != Role.User }.sumOf { PhoneEngine.estimate(it.text) }
    if (yours + replies == 0) return ContextParts(instructions, rest, 0)
    val y = (rest * yours.toDouble() / (yours + replies)).roundToInt()
    return ContextParts(instructions, y, rest - y)
}

/**
 * While a reply is written: the last count, plus the question and each
 * piece so far (about a token each). The runtime's count replaces it at
 * the end.
 */
fun liveContext(before: ContextUse?, question: String, pieces: Int, window: Int = PhoneEngine.MAX_TOKENS): ContextUse {
    val start = before?.used ?: PhoneEngine.INSTRUCTION_TOKENS
    val used = (start + question.length / 4 + 6 + pieces).coerceAtMost(window)
    return ContextUse(used, window, before?.dropped ?: 0, before?.fixed ?: 0)
}

/** One line on what the fill means, for the context sheet */
fun contextAdvice(context: ContextUse): String = when {
    context.dropped > 0 ->
        "It no longer sees the first " +
            (if (context.dropped == 1) "message" else "${context.dropped} messages") +
            " of this chat, to make room. A new chat starts fresh."
    context.percent >= 85 -> "Nearly full. Next, its first messages drop out of view. A new chat starts fresh."
    context.percent >= 60 -> "Over half full. When it fills, its first messages drop out of view so it can keep going."
    else -> "Plenty of room. When it fills, its first messages drop out of view so it can keep going."
}

/** 412, 7.2K, 11.5K, 16K: in 1,024s, so a full window reads "16K of 16K" */
fun tokensShort(n: Int): String {
    if (n < 1024) return n.toString()
    val k = n / 1024.0
    if (k >= 99.95) return "${k.roundToInt()}K"
    val tenths = (k * 10).roundToInt()
    return if (tenths % 10 == 0) "${tenths / 10}K" else "${tenths / 10}.${tenths % 10}K"
}
