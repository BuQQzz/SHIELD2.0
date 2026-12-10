package dev.shield.android.ui.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TypewriterPaceTest {
    @Test
    fun smallBacklogMovesAtTheFloor() {
        assertEquals(TypewriterPace.MIN_CPS, TypewriterPace.cps(3, live = true), 0.001f)
    }

    @Test
    fun bigBacklogCatchesUpWithinTheTargetLag() {
        val cps = TypewriterPace.cps(700, live = true)
        assertEquals(2000f, cps, 0.5f)
        assertTrue(700 / cps <= TypewriterPace.TARGET_LAG_S + 0.001f)
    }

    @Test
    fun aFinishedReplyDrainsWithinTheFinishTime() {
        val backlog = 300
        assertTrue(backlog / TypewriterPace.cps(backlog, live = false) <= TypewriterPace.FINISH_S + 0.001f)
    }

    @Test
    fun neverStopsBetweenASurrogatePair() {
        val text = "ok 😀 done"
        assertEquals(5, TypewriterPace.safeEnd(text, 4))
        assertEquals(3, TypewriterPace.safeEnd(text, 3))
        assertEquals(text.length, TypewriterPace.safeEnd(text, 99))
    }

    @Test
    fun keepsItsPlaceWhenTextIsOnlyAdded() {
        assertEquals(5, TypewriterPace.afterChange("Hello", "Hello there", 5))
        assertEquals(3, TypewriterPace.afterChange("Hello", "Hello there", 3))
    }

    @Test
    fun goesBackToWhereAReplacedReplyDiffers() {
        // A longer replacement: type again from where the two part ways
        val old = "Let me check. I'm fine"
        val new = "I'm fine, here's the chart: ..."
        assertEquals(0, TypewriterPace.afterChange(old, new, old.length))
        assertEquals(6, TypewriterPace.afterChange("Hello world", "Hello there", 11))
        // Shortened
        assertEquals(4, TypewriterPace.afterChange("Hello", "Hell", 5))
    }
}
