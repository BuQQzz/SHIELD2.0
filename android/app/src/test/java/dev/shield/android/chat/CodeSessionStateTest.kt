package dev.shield.android.chat

import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatKind
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Plan
import dev.shield.android.protocol.PlanStatus
import dev.shield.android.protocol.TurnStarted
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CodeSessionStateTest {
    private val session = ChatSummary(
        "s1", "Fix the build", "2026-12-13T20:00:00Z", ChatOrigin.Desktop,
        kind = ChatKind.Code, projectId = "p1", folder = "C:\\site",
    )
    private val plan = Plan(listOf(Plan.Step("Read the log", PlanStatus.Completed), Plan.Step("Fix", PlanStatus.InProgress)))

    @Test
    fun aNewSessionKeepsItsFolderUntilTheFirstMessageStartsIt() {
        val s = ChatState().startSession("C:\\site", null)
        assertTrue(s.isCode)
        assertEquals("C:\\site", s.folder)
        assertNull(s.chatId)
        val sent = s.sent("r1", "u1", "Why does it fail?").apply(TurnStarted("r1", "s9", "t1", "u", "a"))
        assertEquals("s9", sent.chatId)
        assertTrue(sent.isCode)
        assertEquals("C:\\site", sent.folder)
    }

    @Test
    fun aNewSessionWaitsForAReplyStillComing() {
        val busy = ChatState().sent("r1", "u1", "hi")
        val s = busy.startSession("C:\\site", null)
        assertFalse(s.isCode)
        assertEquals(ChatState.NEW_CHAT_WHILE_BUSY, s.notice)
    }

    @Test
    fun anOpenedSessionShowsItsFolderAndPlan() {
        val s = ChatState(chatId = "s1").loadingChat().apply(Chat("g1", session, emptyList(), plan))
        assertTrue(s.isCode)
        assertEquals("C:\\site", s.folder)
        assertEquals("p1", s.projectId)
        assertEquals(plan, s.plan)
    }

    @Test
    fun theSavedCopyKeepsThePlanThePcsAnswerReplacesIt() {
        val open = ChatState(chatId = "s1").apply(Chat("g1", session, emptyList(), plan))
        // The phone's own copy has no plan: what's shown stays
        assertEquals(plan, open.apply(Chat("", session, emptyList())).plan)
        // The PC's answer without one: the plan was cleared there
        assertNull(open.apply(Chat("g2", session, emptyList())).plan)
    }

    @Test
    fun aChatIsNotASession() {
        val chat = session.copy(kind = null, folder = null, projectId = null)
        val s = ChatState(chatId = "s1").apply(Chat("g1", chat, emptyList()))
        assertFalse(s.isCode)
        assertNull(s.folder)
    }
}
