package dev.shield.android.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnNotifierTest {
    @Test
    fun markdownBecomesPlainText() {
        assertEquals(
            "Disk check Your models folder is the biggest. See the docs. [code] done",
            TurnNotifier.plain("## Disk check\n\n- Your **models** folder is the `biggest`.\n- See [the docs](https://x.y).\n```\nls\n```\ndone"),
        )
    }

    @Test
    fun longRepliesAreCut() {
        val p = TurnNotifier.plain("word ".repeat(200))
        assertTrue(p.length <= 400)
        assertTrue(p.endsWith("…"))
    }
}
