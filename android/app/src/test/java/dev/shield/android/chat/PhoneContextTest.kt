package dev.shield.android.chat

import dev.shield.android.local.ContextUse
import dev.shield.android.local.PhoneEngine
import dev.shield.android.local.Said
import dev.shield.android.protocol.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneContextTest {
    private val limit = PhoneEngine.MAX_TOKENS

    /** A question and its answer, each about [tokens] long by the estimate */
    private fun round(tokens: Int) = listOf(Said(true, "q".repeat(tokens * 3)), Said(false, "a".repeat(tokens * 3)))

    @Test
    fun aChatThatFitsKeepsEverything() {
        val history = (1..5).flatMap { round(200) }
        assertEquals(0, PhoneEngine.keepFrom(history, "next"))
    }

    @Test
    fun aLongChatKeepsItsNewestHalfFromAQuestion() {
        val history = (1..20).flatMap { round(500) } // ~20K tokens: past the window
        val from = PhoneEngine.keepFrom(history, "next")
        assertTrue(from > 0)
        assertTrue("starts at a question", history[from].user)
        val kept = history.drop(from).sumOf { PhoneEngine.estimate(it.text) }
        assertTrue("about half the window: $kept", kept <= limit / 2)
        assertTrue("not much less: $kept", kept > limit / 4)
    }

    @Test
    fun oneHugeMessageLeavesOnlyTheQuestion() {
        val history = listOf(Said(true, "x".repeat(limit * 3)), Said(false, "ok"))
        assertEquals(history.size, PhoneEngine.keepFrom(history, "next"))
    }

    @Test
    fun theStatsShareRoundsUpFromNothing() {
        assertEquals(0, ContextUse(0, limit).percent)
        assertEquals(1, ContextUse(20, limit).percent)
        assertEquals(50, ContextUse(limit / 2, limit).percent)
    }

    @Test
    fun theCardComesPastEightyPercentAndCanBePutOff() {
        assertNull(contextNote("phone-a", ContextUse(limit / 2, limit), emptySet()))
        val full = contextNote("phone-a", ContextUse(limit * 85 / 100, limit), emptySet())
        assertEquals("This chat is nearly full", full?.title)
        assertTrue(full!!.body.contains("16K"))
        assertEquals(StatusNote.Action.NewChat, full.action)
        assertNull(contextNote("phone-a", ContextUse(limit * 85 / 100, limit), setOf(full.dismissKey!!)))
    }

    @Test
    fun onceTrimmedItSaysTheStartIsOutOfView() {
        val note = contextNote("phone-a", ContextUse(limit / 2, limit, dropped = 6), setOf("phone-a:full"))
        assertEquals("The start of this chat is out of view", note?.title)
        assertTrue(note!!.body.contains("first 6 messages"))
        assertNull(contextNote(null, ContextUse(limit, limit), emptySet()))
    }

    private fun msg(role: Role, text: String) = UiMessage(text.take(8) + role, role, text)

    @Test
    fun thePartsAddUpToTheRuntimesCount() {
        val messages = listOf(msg(Role.User, "q".repeat(600)), msg(Role.Assistant, "a".repeat(1500)))
        val parts = contextParts(ContextUse(2000, limit), messages)
        assertEquals(2000, parts.instructions + parts.yours + parts.replies)
        assertEquals("the instructions keep their size", PhoneEngine.INSTRUCTION_TOKENS, parts.instructions)
        assertTrue("replies are the biggest: $parts", parts.replies > parts.yours && parts.yours > parts.instructions)
    }

    @Test
    fun messagesOutOfViewDontCount() {
        val messages = listOf(msg(Role.User, "old ".repeat(500)), msg(Role.Assistant, "old answer"), msg(Role.User, "new"), msg(Role.Assistant, "reply"))
        val all = contextParts(ContextUse(400, limit), messages)
        val trimmed = contextParts(ContextUse(400, limit, dropped = 2), messages)
        assertTrue(trimmed.yours < all.yours)
        assertEquals(ContextParts(0, 0, 0), contextParts(ContextUse(0, limit), messages))
    }

    @Test
    fun theRingFollowsTheReplyAndStopsAtTheLimit() {
        val before = ContextUse(1000, limit, dropped = 4)
        val live = liveContext(before, "a question", 20)
        assertTrue(live.used > 1020)
        assertEquals(4, live.dropped)
        assertEquals(limit, liveContext(ContextUse(limit - 5, limit), "q", 50).used)
        assertTrue(liveContext(null, "hi", 1).used > PhoneEngine.INSTRUCTION_TOKENS)
    }

    @Test
    fun tokenCountsReadShort() {
        assertEquals("412", tokensShort(412))
        assertEquals("1K", tokensShort(1024))
        assertEquals("7.2K", tokensShort(7400))
        assertEquals("16K", tokensShort(limit))
        assertEquals("13.6K", tokensShort(13950))
        assertEquals("11.5K", tokensShort(11800))
    }

    @Test
    fun theSheetSaysWhatTheFillMeans() {
        assertTrue(contextAdvice(ContextUse(100, limit)).startsWith("Plenty of room"))
        assertTrue(contextAdvice(ContextUse(limit * 7 / 10, limit)).startsWith("Over half full"))
        assertTrue(contextAdvice(ContextUse(limit * 9 / 10, limit)).startsWith("Nearly full"))
        assertTrue(contextAdvice(ContextUse(limit / 2, limit, dropped = 1)).contains("first message of"))
    }

    @Test
    fun aSmallerDeviceGetsASmallerWindow() {
        assertEquals(PhoneEngine.MAX_TOKENS, PhoneEngine.windowFor(16))
        assertEquals(PhoneEngine.MAX_TOKENS, PhoneEngine.windowFor(12))
        assertEquals(PhoneEngine.SMALL_WINDOW, PhoneEngine.windowFor(8))
        val history = (1..10).flatMap { round(500) } // ~10K: fits 16K, not 8K
        assertEquals(0, PhoneEngine.keepFrom(history, "next", PhoneEngine.MAX_TOKENS))
        assertTrue(PhoneEngine.keepFrom(history, "next", PhoneEngine.SMALL_WINDOW) > 0)
        assertEquals(PhoneEngine.SMALL_WINDOW, liveContext(null, "q", 1, PhoneEngine.SMALL_WINDOW).limit)
    }
}
