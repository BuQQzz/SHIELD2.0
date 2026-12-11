package dev.shield.android.ui.qr

import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class QrLayoutTest {
    private fun modules(text: String): Pair<BooleanArray, Int> {
        val m = Encoder.encode(text, ErrorCorrectionLevel.M).matrix
        val n = m.width
        return BooleanArray(n * n) { m.get(it % n, it / n).toInt() == 1 } to n
    }

    @Test
    fun everyDarkModuleOutsideTheFindersIsDrawnOnce() {
        val (dark, n) = modules("shield://pair?host=192.168.1.20&port=8765&token=abcdefghijklmnopqrstuvwxyz012345&name=PC&alt=100.95.54.108")
        for (seed in 1L..20L) {
            val layout = QrLayouts.layout(dark, n, seed)
            val covered = IntArray(n * n)
            for (p in layout.pieces) for (dy in 0 until p.height) for (dx in 0 until p.width) covered[(p.row + dy) * n + p.col + dx]++
            for (i in 0 until n * n) {
                val c = i % n
                val r = i / n
                val finder = layout.finders.any { c in it.col until it.col + 7 && r in it.row until it.row + 7 }
                val expected = if (dark[i] && !finder) 1 else 0
                assertEquals("module $c,$r (seed $seed)", expected, covered[i])
            }
            assertTrue(layout.pieces.all { it.kind != PieceKind.Pill || maxOf(it.width, it.height) in 2..4 })
            assertTrue(layout.pieces.all { it.delay in 0f..1f })
        }
    }

    @Test
    fun theSameSeedGivesTheSameLayout() {
        val (dark, n) = modules("shield://pair?token=x")
        assertEquals(QrLayouts.layout(dark, n, 7).pieces, QrLayouts.layout(dark, n, 7).pieces)
    }

    @Test
    fun longRunsSplitIntoPiecesOfTwoToFour() {
        val rng = Random(3)
        for (len in 1..30) {
            val parts = QrLayouts.chunks(len, rng)
            assertEquals(len, parts.sumOf { it.second })
            if (len >= 2) assertTrue("$len -> $parts", parts.all { it.second in 2..4 })
        }
    }
}
