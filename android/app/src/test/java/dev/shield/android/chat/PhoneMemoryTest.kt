package dev.shield.android.chat

import dev.shield.android.local.FileState
import dev.shield.android.local.PhoneModels
import dev.shield.android.ui.home.deleteText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneMemoryTest {
    private val e2b = PhoneModels.byId("gemma-4-e2b")!!
    private val e4b = PhoneModels.byId("gemma-4-e4b")!!

    @Test
    fun anEightGigabyteTabletRunsE2bButNotE4b() {
        assertTrue(e2b.fits(8))
        assertFalse(e4b.fits(8))
        assertTrue(e4b.fits(12))
        assertTrue(e4b.fits(16))
    }

    @Test
    fun aModelThatDoesntFitSaysWhatDoes() {
        assertEquals(
            "Gemma 4 E4B needs 12 GB of memory, and this device has 8 GB. Choose Gemma 4 E2B instead.",
            PhoneChats.tooBig(e4b, 8),
        )
        assertTrue(PhoneChats.tooBig(e2b, 6).endsWith("No model here fits it."))
    }

    @Test
    fun theCardExplainsInsteadOfStartingIt() {
        val tablet = PhonePanel(files = mapOf(e4b.id to FileState.Ready), active = e4b.id, memoryGb = 8)
        val note = phoneNote(tablet, busy = false)
        assertEquals("Gemma 4 E4B needs more memory", note?.title)
        assertEquals(StatusNote.Action.ChooseModel, note?.action)
        // With the memory, a downloaded model that's starting has nothing to say
        assertEquals(null, phoneNote(tablet.copy(memoryGb = 16), busy = false))
    }

    @Test
    fun deletingSaysWhatHappensNext() {
        val tablet = PhonePanel(files = mapOf(e4b.id to FileState.Ready, e2b.id to FileState.Ready), active = e2b.id, memoryGb = 8)
        assertTrue(deleteText(e4b, tablet, paired = true).endsWith("so it can't run here anyway."))
        assertTrue(deleteText(e2b, tablet, paired = true).endsWith("Chats go back to your PC until you pick another model."))
        assertTrue(deleteText(e2b, tablet, paired = false).endsWith("download it again or another."))
        assertTrue(deleteText(e2b, tablet.copy(active = null), paired = true).endsWith("To use it again, download it again."))
    }
}
