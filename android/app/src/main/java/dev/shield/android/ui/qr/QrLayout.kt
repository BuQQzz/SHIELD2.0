package dev.shield.android.ui.qr

import kotlin.math.hypot
import kotlin.random.Random

/**
 * How an expressive QR code is drawn, worked out from its modules once:
 * which dark modules join into pills, which 2x2 blocks become one big
 * shape, which stay single, and what each looks like. Plain data, so it can
 * be tested without drawing.
 *
 * Every dark module outside the three finder patterns belongs to exactly one
 * piece, and no piece covers a light module: the code reads the same as the
 * plain one, only the shapes change.
 */
class QrLayout(
    /** Modules across, without a quiet zone */
    val size: Int,
    val pieces: List<QrPiece>,
    /** Light modules, drawn as faint texture */
    val light: List<QrCell>,
    /** Top-left module of each 7x7 finder pattern */
    val finders: List<QrCell>,
)

data class QrCell(val col: Int, val row: Int, val kind: LightKind = LightKind.Square, val delay: Float = 0f)

enum class LightKind { Square, Dot }

enum class PieceKind { Pill, Dot, Square, Drop, Big }

/** The big shapes a 2x2 block can become */
enum class BigShape { Circle, Cookie4, Cookie6, SoftBurst, Cookie9 }

enum class Tone { Primary, Neutral, Accent }

data class QrPiece(
    val kind: PieceKind,
    val col: Int,
    val row: Int,
    /** Modules across and down: a horizontal pill is n x 1, a big shape 2 x 2 */
    val width: Int = 1,
    val height: Int = 1,
    val tone: Tone = Tone.Primary,
    val big: BigShape = BigShape.Circle,
    /** A drop's pointed corner: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left */
    val corner: Int = 0,
    /** 0 at the centre of the code, 1 at its farthest corner: when it appears */
    val delay: Float = 0f,
)

object QrLayouts {
    const val FINDER = 7

    /** [dark] is row-major, [size] x [size]. The same [seed] always gives the same layout. */
    fun layout(dark: BooleanArray, size: Int, seed: Long): QrLayout {
        require(dark.size == size * size)
        val rng = Random(seed)
        val finders = listOf(QrCell(0, 0), QrCell(size - FINDER, 0), QrCell(0, size - FINDER))
        fun inFinder(c: Int, r: Int) = finders.any { c in it.col until it.col + FINDER && r in it.row until it.row + FINDER }
        fun isDark(c: Int, r: Int) = c in 0 until size && r in 0 until size && dark[r * size + c]
        val taken = BooleanArray(size * size) { inFinder(it % size, it / size) }
        fun free(c: Int, r: Int) = isDark(c, r) && !taken[r * size + c]
        fun take(c: Int, r: Int) { taken[r * size + c] = true }

        val mid = (size - 1) / 2f
        val far = hypot(mid, mid)
        fun delay(c: Float, r: Float) = (hypot(c - mid, r - mid) / far).coerceIn(0f, 1f)
        fun tone(single: Boolean): Tone {
            val x = rng.nextFloat()
            return when {
                single && x < 0.14f -> Tone.Accent
                x < 0.55f -> Tone.Primary
                else -> Tone.Neutral
            }
        }

        val pieces = mutableListOf<QrPiece>()

        // Some solid 2x2 blocks become one big shape, never two side by side
        for (r in 0 until size - 1) for (c in 0 until size - 1) {
            if (!(free(c, r) && free(c + 1, r) && free(c, r + 1) && free(c + 1, r + 1))) continue
            val crowded = pieces.any { it.kind == PieceKind.Big && kotlin.math.abs(it.col - c) < 4 && kotlin.math.abs(it.row - r) < 4 }
            if (crowded || rng.nextFloat() > 0.45f) continue
            listOf(c to r, c + 1 to r, c to r + 1, c + 1 to r + 1).forEach { (x, y) -> take(x, y) }
            pieces += QrPiece(
                PieceKind.Big, c, r, 2, 2,
                tone = tone(single = false),
                big = BigShape.entries[rng.nextInt(BigShape.entries.size)],
                delay = delay(c + 0.5f, r + 0.5f),
            )
        }

        // The rest, from a random start: the longer straight run through it
        // becomes pills of 2 to 4, what's left over single modules
        val order = (0 until size * size).filter { free(it % size, it / size) }.shuffled(rng)
        for (i in order) {
            val c = i % size
            val r = i / size
            if (!free(c, r)) continue
            var left = c; while (free(left - 1, r)) left--
            var right = c; while (free(right + 1, r)) right++
            var top = r; while (free(c, top - 1)) top--
            var bottom = r; while (free(c, bottom + 1)) bottom++
            val across = right - left + 1
            val down = bottom - top + 1
            val horizontal = when {
                across == down -> rng.nextBoolean()
                else -> across > down
            }
            val start = if (horizontal) left else top
            val length = if (horizontal) across else down
            for ((offset, len) in chunks(length, rng)) {
                val pc = if (horizontal) start + offset else c
                val pr = if (horizontal) r else start + offset
                repeat(len) { k -> if (horizontal) take(pc + k, pr) else take(pc, pr + k) }
                pieces += if (len == 1) {
                    single(pc, pr, tone(single = true), delay(pc.toFloat(), pr.toFloat()), rng, ::isDark)
                } else {
                    QrPiece(
                        PieceKind.Pill, pc, pr,
                        if (horizontal) len else 1,
                        if (horizontal) 1 else len,
                        tone = tone(single = false),
                        delay = delay(pc + (if (horizontal) (len - 1) / 2f else 0f), pr + (if (horizontal) 0f else (len - 1) / 2f)),
                    )
                }
            }
        }

        val light = (0 until size * size)
            .filter { !dark[it] && !inFinder(it % size, it / size) }
            .map {
                val c = it % size
                val r = it / size
                QrCell(c, r, if (rng.nextFloat() < 0.4f) LightKind.Dot else LightKind.Square, delay(c.toFloat(), r.toFloat()))
            }
        return QrLayout(size, pieces, light, finders)
    }

    /** A run of [length] cut into pieces of 2 to 4 (a run of 1 stays 1): offset and length of each */
    internal fun chunks(length: Int, rng: Random): List<Pair<Int, Int>> {
        if (length <= 4) return listOf(0 to length)
        val out = mutableListOf<Pair<Int, Int>>()
        var at = 0
        while (at < length) {
            val left = length - at
            val len = when {
                left <= 4 -> left
                left == 5 -> if (rng.nextBoolean()) 2 else 3
                else -> 2 + rng.nextInt(3)
            }
            out += at to len
            at += len
        }
        return out
    }

    private fun single(c: Int, r: Int, tone: Tone, delay: Float, rng: Random, isDark: (Int, Int) -> Boolean): QrPiece {
        val x = rng.nextFloat()
        return when {
            x < 0.5f -> QrPiece(PieceKind.Dot, c, r, tone = tone, delay = delay)
            x < 0.78f -> QrPiece(PieceKind.Square, c, r, tone = tone, delay = delay)
            else -> {
                // Point toward a dark neighbour when there is one, so it reads as joined
                val toward = listOf(
                    0 to (isDark(c - 1, r) || isDark(c, r - 1)),
                    1 to (isDark(c + 1, r) || isDark(c, r - 1)),
                    2 to (isDark(c + 1, r) || isDark(c, r + 1)),
                    3 to (isDark(c - 1, r) || isDark(c, r + 1)),
                ).filter { it.second }.map { it.first }
                QrPiece(PieceKind.Drop, c, r, tone = tone, corner = toward.randomOrNull(rng) ?: rng.nextInt(4), delay = delay)
            }
        }
    }
}
