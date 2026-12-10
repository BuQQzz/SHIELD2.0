package dev.shield.android.ui.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTidyTest {
    @Test
    fun startsAListWrittenStraightUnderText() {
        val md = "**Originals & indie sci-fi**\n7. **Backrooms** - creepy\n8. **Hope** - kaiju"
        assertEquals(
            "**Originals & indie sci-fi**\n\n7. **Backrooms** - creepy\n8. **Hope** - kaiju",
            MarkdownTidy.tidy(md, complete = true),
        )
    }

    @Test
    fun leavesGoodMarkdownAlone() {
        val md = "Intro:\n\n1. one\n2. two\n   more of two\n\n- a\n- b\n\nText 2026 was\n7.5 million people\n---"
        assertEquals(md, MarkdownTidy.tidy(md, complete = true))
    }

    @Test
    fun doesNotTouchCodeOrChartFences() {
        val md = "Code:\n```\nx\n7. not a list\n```\nAfter"
        assertEquals(md, MarkdownTidy.tidy(md, complete = true))
    }

    @Test
    fun onlyEverGrowsAtTheEndWhileStreaming() {
        val md = "Picks\n1. a\n\n**Indie**\n7. **Backrooms**\n8. Hope\nThe year 2026\n- x\n```chart\n{}\n```\nEnd 12"
        var before = ""
        for (i in 0..md.length) {
            val now = MarkdownTidy.tidy(md.substring(0, i), complete = false)
            assertTrue("at $i: \"$now\" does not extend \"$before\"", now.startsWith(before))
            before = now
        }
        val done = MarkdownTidy.tidy(md, complete = true)
        assertTrue(done.startsWith(before))
        assertEquals("Picks\n\n1. a\n\n**Indie**\n\n7. **Backrooms**\n8. Hope\nThe year 2026\n- x\n```chart\n{}\n```\nEnd 12", done)
    }
}
