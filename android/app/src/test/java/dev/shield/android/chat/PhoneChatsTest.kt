package dev.shield.android.chat

import dev.shield.android.local.Chip
import dev.shield.android.local.FileState
import dev.shield.android.local.PhoneModels
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.Stats
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.TurnOutcome
import dev.shield.android.protocol.TurnStarted
import dev.shield.android.protocol.TurnToken
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneChatsTest {
    private val e2b = PhoneModels.all.first()

    @Test
    fun aNewChatIsTitledByTheStartOfItsFirstLine() {
        assertEquals("What's a heat pump?", PhoneChats.titleOf("What's a heat pump?\nAnd how much does one cost?"))
        assertEquals(
            "Write a short, friendly note to say I'm…",
            PhoneChats.titleOf("Write a short, friendly note to say I'm running late for dinner"),
        )
    }

    @Test
    fun onlyPhoneChatsArePhoneChats() {
        assertTrue(PhoneChats.owns("phone-1234"))
        assertFalse(PhoneChats.owns("c0ffee"))
        assertFalse(PhoneChats.owns(null))
    }

    @Test
    fun aPhoneTurnPlaysLikeAPcTurn() {
        // The frames the phone writes for a reply, as ChatState takes the PC's
        var s = ChatState().sent("r1", "local-1", "Hi")
        s = s.apply(TurnStarted("r1", "phone-a", "t1", "local-1", "m1"))
        s = s.apply(TurnToken("t1", 0, "Hel"))
        s = s.apply(TurnToken("t1", 1, "lo"))
        assertTrue(s.busy)
        s = s.apply(TurnEnded("t1", TurnOutcome.Done, stats = Stats(2, 40.0), title = "Hi"))
        assertFalse(s.busy)
        assertEquals("phone-a", s.chatId)
        assertEquals("Hi", s.title)
        val reply = s.messages.last()
        assertEquals(Role.Assistant, reply.role)
        assertEquals("Hello", reply.text)
        assertEquals(40.0, reply.stats?.tokensPerSecond)
    }

    @Test
    fun withNoPcAndNoModelItAsksForOne() {
        val note = phoneNote(PhonePanel(phoneOnly = true), busy = false)
        assertEquals("Choose a model for this phone", note?.title)
        assertEquals(StatusNote.Action.ChooseModel, note?.action)
        // On a paired phone with chats on the PC, the PC's note is the one shown
        assertNull(phoneNote(PhonePanel(), busy = false))
    }

    @Test
    fun aPickedModelSaysWhatItStillNeeds() {
        val picked = PhonePanel(active = e2b.id)
        assertEquals("Download ${e2b.name} to chat", phoneNote(picked, false)?.title)
        val half = picked.copy(files = mapOf(e2b.id to FileState.Downloading(e2b.sizeBytes / 2, e2b.sizeBytes)))
        assertTrue(phoneNote(half, false)!!.body.startsWith("50%"))
        val ready = picked.copy(files = mapOf(e2b.id to FileState.Ready), engine = EngineState.Ready(Chip.Gpu))
        assertNull(phoneNote(ready, false))
        val failed = ready.copy(engine = EngineState.Failed("Out of memory"))
        assertEquals("Out of memory", phoneNote(failed, false)?.body)
    }

    @Test
    fun percentStaysInRange() {
        assertEquals(0, percent(0, 0))
        assertEquals(100, percent(12, 10))
        assertEquals(33, percent(1, 3))
    }
}
