package dev.shield.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import kotlin.math.max
import kotlin.math.min

/**
 * Text arrives in bursts (the desktop flushes every 50 ms, the network
 * bunches them further). Revealing it at a steady pace per frame reads as
 * writing instead of pasting.
 */
object TypewriterPace {
    /** Slowest pace, characters per second, so short backlogs still move */
    const val MIN_CPS = 45f

    /** How far behind the arrived text the reveal aims to stay, seconds */
    const val TARGET_LAG_S = 0.35f

    /** Once the reply is done, finish the rest within about this long */
    const val FINISH_S = 0.6f

    /** Characters per second for a backlog of [backlog] characters */
    fun cps(backlog: Int, live: Boolean): Float {
        val lag = if (live) TARGET_LAG_S else FINISH_S
        return max(MIN_CPS, backlog / lag)
    }

    /** [index] moved off the middle of a surrogate pair */
    fun safeEnd(text: String, index: Int): Int {
        val i = index.coerceIn(0, text.length)
        return if (i in 1 until text.length && Character.isHighSurrogate(text[i - 1])) i + 1 else i
    }

    /**
     * Where to type from after the text changed from [old] to [new], having
     * shown [shown] characters: unchanged when only text was added, else
     * back to where the two differ, so a replaced reply types out its new part
     */
    fun afterChange(old: String, new: String, shown: Int): Int {
        val kept = min(shown, old.length)
        if (new.regionMatches(0, old, 0, kept)) return min(kept, new.length)
        var same = 0
        val limit = min(kept, new.length)
        while (same < limit && old[same] == new[same]) same++
        if (same > 0 && Character.isHighSurrogate(new[same - 1])) same--
        return same
    }
}

/**
 * How many characters of [text] to show now. A reply first seen already
 * finished (history, reopening a chat) shows whole at once.
 */
@Composable
fun rememberRevealedLength(key: String, text: String, live: Boolean): Int {
    val startWhole = remember(key) { !live }
    var shown by remember(key) { mutableIntStateOf(if (startWhole) text.length else 0) }
    var carry by remember(key) { mutableFloatStateOf(0f) }
    val target by rememberUpdatedState(text)
    val isLive by rememberUpdatedState(live)

    // A reset that replaced or shortened the text
    var seen by remember(key) { mutableStateOf(text) }
    if (text !== seen) {
        shown = TypewriterPace.afterChange(seen, text, shown)
        seen = text
    }

    LaunchedEffect(key, text.length > shown) {
        var last = 0L
        while (shown < target.length) {
            withFrameNanos { now ->
                if (last != 0L) {
                    val dt = (now - last) / 1_000_000_000f
                    val backlog = target.length - shown
                    carry += TypewriterPace.cps(backlog, isLive) * min(dt, 0.1f)
                    val step = carry.toInt()
                    if (step > 0) {
                        carry -= step
                        shown = TypewriterPace.safeEnd(target, min(target.length, shown + step))
                    }
                }
                last = now
            }
        }
        carry = 0f
    }
    return min(shown, text.length)
}
