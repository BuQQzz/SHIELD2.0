package dev.shield.android.chat

import dev.shield.android.data.ConnState
import dev.shield.android.protocol.ModelInfo
import dev.shield.android.protocol.ModelLoadState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StatusNoteTest {
    private val loaded = ModelPanel(state = ModelLoadState.Loaded, current = ModelInfo("q", "Qwen"))
    private val none = ModelPanel(state = ModelLoadState.None)

    private val asleep = ConnState.Offline("Can't reach 192.168.1.20: failed to connect", 8, unreachable = true)

    @Test
    fun aPcThatDoesNotAnswerSaysWhyInPlainWordsAndOffersARetry() {
        val n = statusNote(asleep, null, loaded, "DESK", false)!!
        assertEquals("Can't reach DESK", n.title)
        assertTrue(n.body.startsWith("It may be asleep or off"))
        assertTrue(n.body.endsWith("Trying again in 8 s."))
        assertEquals(StatusNote.Action.Retry, n.action)
    }

    @Test
    fun aPcThatAnsweredAndClosedGivesItsOwnReason() {
        val n = statusNote(ConnState.Offline("SHIELD gateway turned off", 4), null, loaded, "DESK", false)!!
        assertEquals("SHIELD gateway turned off. Trying again in 4 s.", n.body)
    }

    @Test
    fun aQuickTryAtTheOtherAddressShowsNothingUnlessAlreadyOffline() {
        val quick = ConnState.Offline("Not answering at home; trying Tailscale", 0)
        assertNull(statusNote(quick, null, loaded, "DESK", false))
        assertTrue(statusNote(quick, asleep, loaded, "DESK", false)!!.body.startsWith("It may be asleep"))
    }

    @Test
    fun aRetryUnderWayKeepsTheReasonUpWithItsButtonOff() {
        val n = statusNote(ConnState.Connecting("100.1.2.3"), asleep, loaded, "DESK", false)!!
        assertEquals("Can't reach DESK", n.title)
        assertTrue(n.body.startsWith("It may be asleep"))
        assertTrue(n.body.endsWith("Trying again now…"))
        assertEquals(StatusNote.Action.Retry, n.action)
        assertFalse(n.actionEnabled)
        // The first try after starting the app says nothing yet
        assertNull(statusNote(ConnState.Connecting("100.1.2.3"), null, loaded, "DESK", false))
    }

    @Test
    fun connectedWithNoModelOffersToChooseOne() {
        val welcome = dev.shield.android.protocol.ProtocolJson.decodeFromString(
            dev.shield.android.protocol.Frame.serializer(),
            """{"type":"welcome","protocol":0,"pc":{"name":"DESK","appVersion":"0.5.2"},"model":{"state":"none"},"settings":{}}""",
        ) as dev.shield.android.protocol.Welcome
        val connected = ConnState.Connected(welcome, "192.168.1.20")
        val n = statusNote(connected, null, none, "DESK", false)!!
        assertEquals("No model loaded on DESK", n.title)
        assertEquals(StatusNote.Action.ChooseModel, n.action)
        // Loading, loaded, or a reply running: nothing to say
        assertNull(statusNote(connected, null, none.copy(state = ModelLoadState.Loading), "DESK", false))
        assertNull(statusNote(connected, null, loaded, "DESK", false))
        assertNull(statusNote(connected, null, none, "DESK", busy = true))
        // A load that failed says so, with the PC's words
        val failed = statusNote(connected, null, none.copy(state = ModelLoadState.Failed, error = "Out of memory"), "DESK", false)!!
        assertEquals("The model didn't load on DESK", failed.title)
        assertEquals("Out of memory", failed.body)
    }

    @Test
    fun refusedAndUnpairedLeaveItToThePairScreen() {
        assertNull(statusNote(ConnState.Refused("This phone was unpaired on the desktop."), asleep, none, "DESK", false))
        assertNull(statusNote(ConnState.Unpaired, null, none, "DESK", false))
    }
}
