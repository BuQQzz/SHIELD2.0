package dev.shield.android.chat

import dev.shield.android.data.Pairing
import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.ClosedBy
import dev.shield.android.protocol.ClosedDecision
import dev.shield.android.protocol.ErrorCode
import dev.shield.android.protocol.ErrorFrame
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.Stats
import dev.shield.android.protocol.ToolState
import dev.shield.android.protocol.ToolSummary
import dev.shield.android.protocol.TurnApproval
import dev.shield.android.protocol.TurnApprovalClosed
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.TurnOutcome
import dev.shield.android.protocol.TurnStarted
import dev.shield.android.protocol.TurnToken
import dev.shield.android.protocol.TurnTool
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatStateTest {
    private fun started(): ChatState = ChatState()
        .sent("r1", "u1", "What's big on D?")
        .apply(TurnStarted("r1", "c1", "t1", "t1-user", "t1-reply"))

    @Test
    fun aChatReadJustBeforeASendKeepsTheNewQuestionAndItsReply() {
        val summary = ChatSummary("c1", "Wi-Fi", "2026-12-11T19:20:00Z", ChatOrigin.Phone)
        val before = listOf(
            Message("m1", Role.User, "Tips for Wi-Fi?", "2026-12-11T19:20:00Z"),
            Message("m2", Role.Assistant, "Move the router.", "2026-12-11T19:20:05Z"),
        )
        // Reconnecting rereads the chat; the send goes out right after, and
        // the PC's answer to the reread lands once the send is under way
        var s = ChatState(chatId = "c1").apply(Chat("g1", summary, before))
            .sent("r2", "u2", "Make it one sentence")
            .apply(Chat("g2", summary, before))
        assertEquals(listOf("Tips for Wi-Fi?", "Move the router.", "Make it one sentence", ""), s.messages.map { it.text })
        s = s.apply(TurnStarted("r2", "c1", "t2", "t2-user", "t2-reply"))
            .apply(TurnToken("t2", 0, "Place it high."))
            .apply(TurnEnded("t2", TurnOutcome.Done))
        assertFalse(s.busy)
        assertEquals(listOf("Tips for Wi-Fi?", "Move the router.", "Make it one sentence", "Place it high."), s.messages.map { it.text })

        // A reread mid-turn that already has the question, under the PC's id
        val mid = ChatState(chatId = "c1").apply(Chat("g1", summary, before))
            .sent("r3", "u3", "Shorter")
            .apply(TurnStarted("r3", "c1", "t3", "t3-user", "t3-reply"))
            .apply(TurnToken("t3", 0, "Hi"))
            .apply(Chat("g3", summary, before + Message("t3-user", Role.User, "Shorter", "2026-12-11T19:22:00Z")))
        assertEquals(listOf("Tips for Wi-Fi?", "Move the router.", "Shorter", "Hi"), mid.messages.map { it.text })

        // Not busy: the PC's copy as it is
        val idle = ChatState(chatId = "c1").apply(Chat("g4", summary, before))
        assertEquals(2, idle.messages.size)
    }

    @Test
    fun newChatWaitsForTheRunningReplyAndSaysSo() {
        val running = started()
        val pressed = running.startNew()
        assertEquals("c1", pressed.chatId)
        assertTrue(pressed.busy)
        assertEquals(ChatState.NEW_CHAT_WHILE_BUSY, pressed.notice)

        val done = running.apply(TurnEnded("t1", TurnOutcome.Done)).startNew()
        assertNull(done.chatId)
        assertTrue(done.messages.isEmpty())
        assertNull(done.notice)
    }

    @Test
    fun streamsTextToolsAndEnds() {
        var s = started()
        assertTrue(s.busy)
        assertEquals("c1", s.chatId)
        s = s.apply(TurnToken("t1", 0, "Check"))
            .apply(TurnToken("t1", 1, "ing <tool"))
            .apply(TurnToken("t1", 2, "Checking.", reset = true))
            .apply(TurnTool("t1", ToolSummary("a", "list_directory", "Listing D:\\", ToolState.Running)))
            .apply(TurnTool("t1", ToolSummary("a", "list_directory", "List D:\\", ToolState.Done)))
            .apply(TurnToken("t2", 0, "someone else's turn"))
            .apply(TurnEnded("t1", TurnOutcome.Done, stats = Stats(120, 41.2), title = "Big files"))
        val reply = s.messages.last()
        assertEquals("t1-reply", reply.id)
        assertEquals("Checking.", reply.text)
        assertEquals(listOf("List D:\\"), reply.tools.map { it.label })
        assertFalse(reply.live)
        assertEquals(120, reply.stats?.tokens)
        assertEquals("Big files", s.title)
        assertFalse(s.busy)
    }

    @Test
    fun approvalOpensAndCloses() {
        var s = started().apply(
            TurnApproval("t1", "ap1", "x", ApprovalKind.Command, "Run this command?", "Remove-Item x", warnings = listOf("Can't be undone")),
        )
        assertEquals("Remove-Item x", s.approval?.detail)
        s = s.apply(TurnApprovalClosed("ap1", ClosedDecision.AllowOnce, ClosedBy.Desktop))
        assertNull(s.approval)
    }

    @Test
    fun aRefusedSendKeepsTheMessageAndSaysWhy() {
        val s = ChatState().sent("r1", "u1", "hi").apply(ErrorFrame("r1", ErrorCode.Busy, "SHIELD is working on another reply."))
        assertEquals(listOf(Role.User), s.messages.map { it.role })
        assertEquals("SHIELD is working on another reply.", s.notice)
        assertFalse(s.busy)
    }

    @Test
    fun aFailedTurnSaysSo() {
        val s = started().apply(TurnEnded("t1", TurnOutcome.Failed, error = "Model crashed"))
        assertEquals("Model crashed", s.messages.last().failed)
    }

    @Test
    fun readsThePairingLink() {
        val p = Pairing.parse("shield://pair?host=192.168.1.20&port=8765&token=abcdefghijklmnopqrstu&name=DESKTOP-1&alt=100.90.1.2")!!
        assertEquals(listOf("192.168.1.20", "100.90.1.2"), p.hosts)
        assertEquals("DESKTOP-1", p.pcName)
        assertNull(Pairing.parse("https://example.com/?host=x"))
        assertNull(Pairing.parse("shield://pair?host=x&port=8765&token=short"))
    }

    @Test
    fun aTurnThatEndedWhileAwayIsClosedOnReconnect() {
        val s = started().apply(TurnToken("t1", 0, "Let")).reconnected(activeTurn = null)
        assertFalse(s.busy)
        assertFalse(s.messages.any { it.live })
        assertFalse(s.stale)
    }

    @Test
    fun aTurnStillRunningOnReconnectIsMarkedStale() {
        val before = started().apply(TurnToken("t1", 0, "Let"))
        val s = before.reconnected(activeTurn = "t1")
        assertTrue(s.busy)
        assertTrue(s.stale)
        assertEquals(before.page, s.page) // same view: no page turn
    }
    @Test
    fun savesOnlyFinishedMessages() {
        val running = started().apply(TurnToken("t1", 0, "Half a"))
        // The reply still being written isn't saved
        assertEquals(listOf("u1"), running.saved("now").map { it.id })
        val done = running.apply(TurnToken("t1", 1, " reply")).apply(TurnEnded("t1", TurnOutcome.Done))
        assertEquals(listOf("What's big on D?", "Half a reply"), done.saved("now").map { it.text })
        // A stopped reply with nothing in it isn't either
        val stopped = started().apply(TurnEnded("t1", TurnOutcome.Stopped))
        assertEquals(listOf("u1"), stopped.saved("now").map { it.id })
    }
}
