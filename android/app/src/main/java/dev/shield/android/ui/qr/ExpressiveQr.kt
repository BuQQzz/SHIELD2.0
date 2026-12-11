package dev.shield.android.ui.qr

import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.Region
import android.os.Build
import androidx.compose.foundation.layout.Spacer
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.graphics.shapes.RoundedPolygon
import androidx.graphics.shapes.toPath
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import kotlin.math.exp
import kotlin.math.min
import kotlin.random.Random

/**
 * A QR code in the style of Android 16's Wi-Fi sharing code: a soft cookie
 * behind it, dark modules joined into pills and shapes, rings for the finder
 * patterns with a spinning scalloped core, all rippling in from the centre.
 *
 * It scans like a plain code: every dark module is still dark and every light
 * one light (QrLayout), and it is always drawn with light colours, dark on
 * light, whatever the theme.
 */
@Composable
fun ExpressiveQr(content: String, modifier: Modifier = Modifier, description: String = "QR code") {
    val layout = remember(content) {
        // L keeps it small enough to look like the Wi-Fi code. Styling costs no
        // error correction: every module's centre keeps its colour.
        val m = Encoder.encode(content, ErrorCorrectionLevel.L, mapOf(EncodeHintType.CHARACTER_SET to "UTF-8")).matrix
        val n = m.width
        QrLayouts.layout(BooleanArray(n * n) { m.get(it % n, it / n).toInt() == 1 }, n, content.hashCode().toLong())
    }
    val colors = qrColors()
    // Seconds since it appeared, read only while drawing, so a frame redraws
    // without recomposing
    var t by remember(content) { mutableFloatStateOf(0f) }
    LaunchedEffect(content) {
        val start = withFrameNanos { it }
        while (true) withFrameNanos { t = (it - start) / 1e9f }
    }
    Spacer(
        modifier
            .semantics { contentDescription = description }
            .drawWithCache {
                val art = QrArt(layout, size)
                onDrawBehind { art.draw(this, t, colors) }
            },
    )
}

internal data class QrColors(
    val background: Color,
    val texture: Color,
    val primary: Color,
    val neutral: Color,
    val accent: Color,
)

@Composable
private fun qrColors(): QrColors {
    val context = LocalContext.current
    // Always the light scheme: scanners want dark modules on a light ground
    val s = remember(context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) dynamicLightColorScheme(context) else lightColorScheme()
    }
    return remember(s) {
        QrColors(
            background = s.surfaceContainerHigh,
            texture = s.onSurface.copy(alpha = 0.09f).compositeOver(s.surfaceContainerHigh),
            primary = s.primary,
            neutral = s.onSurfaceVariant,
            accent = s.tertiary,
        )
    }
}

/** Paths and positions for one size, kept while only the time changes */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private class QrArt(private val layout: QrLayout, size: Size) {
    private val side = min(size.width, size.height)
    private val origin = Offset((size.width - side) / 2, (size.height - side) / 2)
    /** The code takes this share of the cookie; the rest is its quiet zone */
    private val module = side * 0.74f / layout.size
    private val codeOrigin = origin + Offset((side - module * layout.size) / 2, (side - module * layout.size) / 2)

    private val cookie = unit(MaterialShapes.Cookie4Sided)
    private val burst = unit(MaterialShapes.SoftBurst)
    private val bigs = mapOf(
        BigShape.Cookie4 to unit(MaterialShapes.Cookie4Sided),
        BigShape.Cookie6 to unit(MaterialShapes.Cookie6Sided),
        BigShape.SoftBurst to unit(MaterialShapes.SoftBurst),
        BigShape.Cookie9 to unit(MaterialShapes.Cookie9Sided),
    )

    /** Faint modules scattered in the cookie around the code, thinning out toward its edge */
    private val scatter: List<Pair<Offset, Float>> = run {
        val inside = Region().apply {
            val p = android.graphics.Path(cookieAndroid)
            p.transform(Matrix().apply { setScale(side * 0.47f, side * 0.47f); postTranslate(side / 2, side / 2) })
            setPath(p, Region(0, 0, side.toInt() + 1, side.toInt() + 1))
        }
        val rng = Random(layout.size * 31L + layout.pieces.size)
        val reach = 6
        buildList {
            for (r in -reach until layout.size + reach) for (c in -reach until layout.size + reach) {
                if (c in -1..layout.size && r in -1..layout.size) continue
                val out = maxOf(-c - 1, c - layout.size, -r - 1, r - layout.size).toFloat()
                if (rng.nextFloat() > 0.42f * (1f - out / reach)) continue
                val centre = codeOrigin - origin + Offset((c + 0.5f) * module, (r + 0.5f) * module)
                if (!inside.contains(centre.x.toInt(), centre.y.toInt())) continue
                add(centre to (0.35f + rng.nextFloat() * 0.3f))
            }
        }
    }

    private val cookieAndroid: android.graphics.Path
        get() = unitAndroid(MaterialShapes.Cookie4Sided)

    fun draw(scope: DrawScope, t: Float, colors: QrColors) = with(scope) {
        translate(origin.x, origin.y) {
            // The cookie swells in first
            val bg = ease((t - 0.0f) / 0.32f)
            if (bg > 0f) scale(0.86f + 0.14f * bg, Offset(side / 2, side / 2)) {
                translate(side / 2, side / 2) {
                    scale(side * 0.5f, Offset.Zero) { drawPath(cookie, colors.background.copy(alpha = bg)) }
                }
            }
            val sc = ease((t - 0.12f) / 0.35f)
            if (sc > 0f) for ((p, s) in scatter) {
                val w = module * s
                drawRoundRect(colors.texture.copy(alpha = sc), p - Offset(w / 2, w / 2), Size(w, w), CornerRadius(w * 0.3f))
            }
        }
        translate(codeOrigin.x, codeOrigin.y) {
            for (cell in layout.light) {
                val k = ease((t - 0.14f - 0.5f * cell.delay) / 0.25f)
                if (k <= 0f) continue
                val c = Offset((cell.col + 0.5f) * module, (cell.row + 0.5f) * module)
                val w = module * 0.74f * k
                if (cell.kind == LightKind.Dot) drawCircle(colors.texture, w / 2, c)
                else drawRoundRect(colors.texture, c - Offset(w / 2, w / 2), Size(w, w), CornerRadius(w * 0.28f))
            }
            for (p in layout.pieces) {
                val k = back((t - 0.2f - 0.6f * p.delay) / 0.3f)
                if (k <= 0f) continue
                piece(p, k, colors)
            }
            for (f in layout.finders) finder(f, t, colors)
        }
    }

    private fun DrawScope.piece(p: QrPiece, k: Float, colors: QrColors) {
        val color = when (p.tone) {
            Tone.Primary -> colors.primary
            Tone.Neutral -> colors.neutral
            Tone.Accent -> colors.accent
        }
        val box = Size(p.width * module, p.height * module)
        val centre = Offset(p.col * module + box.width / 2, p.row * module + box.height / 2)
        scale(k, centre) {
            when (p.kind) {
                PieceKind.Pill -> {
                    val gap = module * 0.07f
                    val thick = module * 0.8f
                    val w = if (p.width > 1) box.width - 2 * gap else thick
                    val h = if (p.height > 1) box.height - 2 * gap else thick
                    drawRoundRect(color, centre - Offset(w / 2, h / 2), Size(w, h), CornerRadius(thick / 2))
                }
                PieceKind.Dot -> drawCircle(color, module * 0.4f, centre)
                PieceKind.Square -> {
                    val w = module * 0.8f
                    drawRoundRect(color, centre - Offset(w / 2, w / 2), Size(w, w), CornerRadius(w * 0.26f))
                }
                PieceKind.Drop -> {
                    val w = module * 0.82f
                    val r = CornerRadius(w / 2)
                    val sharp = CornerRadius(w * 0.08f)
                    val path = Path().apply {
                        addRoundRect(
                            RoundRect(
                                centre.x - w / 2, centre.y - w / 2, centre.x + w / 2, centre.y + w / 2,
                                topLeftCornerRadius = if (p.corner == 0) sharp else r,
                                topRightCornerRadius = if (p.corner == 1) sharp else r,
                                bottomRightCornerRadius = if (p.corner == 2) sharp else r,
                                bottomLeftCornerRadius = if (p.corner == 3) sharp else r,
                            ),
                        )
                    }
                    drawPath(path, color)
                }
                PieceKind.Big -> {
                    val d = module * 1.92f
                    val shape = bigs[p.big]
                    if (shape == null) drawCircle(color, d / 2, centre)
                    else translate(centre.x, centre.y) { scale(d / 2, Offset.Zero) { drawPath(shape, color) } }
                }
            }
        }
    }

    private fun DrawScope.finder(f: QrCell, t: Float, colors: QrColors) {
        val centre = Offset((f.col + 3.5f) * module, (f.row + 3.5f) * module)
        // The ring grows in once most of the code is there...
        val ring = back((t - 0.72f) / 0.3f, overshoot = 1.2f)
        if (ring > 0f) {
            val k = 0.15f + 0.85f * ring
            drawCircle(colors.primary, 3f * module * k, centre, style = Stroke(module * 1.04f * k))
        }
        // ...then its core, which spins in fast and settles to a slow turn
        val since = t - 0.98f
        val core = back(since / 0.45f)
        if (core > 0f) {
            val tau = 0.3f
            val angle = 85f * since + 150f * tau * (1f - exp(-since / tau))
            translate(centre.x, centre.y) {
                rotate(angle, Offset.Zero) {
                    scale(1.62f * module * core, Offset.Zero) { drawPath(burst, colors.primary) }
                }
            }
        }
    }

    private companion object {
        /** A shape as a path centred on 0, fitting a radius of 1 */
        fun unit(polygon: RoundedPolygon, rotate: Float = 0f): Path = unitAndroid(polygon, rotate).asComposePath()

        fun unitAndroid(polygon: RoundedPolygon, rotate: Float = 0f): android.graphics.Path {
            val p = polygon.toPath()
            val b = RectF()
            p.computeBounds(b, true)
            val half = maxOf(b.width(), b.height()) / 2
            p.transform(Matrix().apply {
                setTranslate(-b.centerX(), -b.centerY())
                postScale(1f / half, 1f / half)
                postRotate(rotate)
            })
            return p
        }

        fun ease(x: Float): Float {
            val c = x.coerceIn(0f, 1f)
            return 1f - (1f - c) * (1f - c) * (1f - c)
        }

        /** Eases out past 1 and back, like a spring landing */
        fun back(x: Float, overshoot: Float = 1.7f): Float {
            if (x <= 0f) return 0f
            if (x >= 1f) return 1f
            val c = x - 1f
            return 1f + (overshoot + 1f) * c * c * c + overshoot * c * c
        }
    }
}
