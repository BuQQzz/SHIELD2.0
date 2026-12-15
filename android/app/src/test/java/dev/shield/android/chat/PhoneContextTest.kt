package dev.shield.android.chat

import dev.shield.android.local.ContextUse
import dev.shield.android.local.PhoneEngine
import dev.shield.android.local.Said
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
}
