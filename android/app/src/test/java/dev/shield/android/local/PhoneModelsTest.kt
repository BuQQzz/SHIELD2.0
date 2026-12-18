package dev.shield.android.local

import dev.shield.android.local.tools.PhonePrompt
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneModelsTest {
    private val e2b = PhoneModels.all.first { it.id == "gemma-4-e2b" }
    private val e4b = PhoneModels.all.first { it.id == "gemma-4-e4b" }

    @Test
    fun `drafting ahead only where there's memory to spare`() {
        // The 8 GB tablet runs E2B with little room left
        assertFalse(e2b.canDraft(8))
        assertTrue(e2b.canDraft(12))
        // The 16 GB Pixel has room for E4B's drafter; a 12 GB phone only just fits E4B
        assertTrue(e4b.canDraft(16))
        assertFalse(e4b.canDraft(12))
    }

    @Test
    fun `the instructions ask to check before adding and to claim only what a tool did`() {
        val text = PhonePrompt.instructions(listOf("rome-trip"), "", readOnly = false)
        assertTrue(text.contains("check it isn't there already"))
        assertTrue(text.contains("until its tool has done it"))
    }
}
