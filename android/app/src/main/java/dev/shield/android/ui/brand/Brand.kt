package dev.shield.android.ui.brand

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import dev.shield.android.R

/** The logo's two blues: the shield, and its folded corner */
val ShieldCobalt = Color(0xFF001CBE)
val ShieldFold = Color(0xFF72A2FB)

/** The mark's own size, in the units its outline is written in */
const val MARK_W = 296f
const val MARK_H = 336f

/** Width over height of the SHIELD wordmark image */
const val WORDMARK_ASPECT = 846f / 167f

// The outline matches logos/SHIELD-logo-light.png (traced from it; 98.5% overlap).
// The same paths are in res/drawable/ic_launcher_foreground.xml and splash_mark.xml.
private fun body() = Path().apply {
    moveTo(41f, 0f)
    lineTo(160f, 0f)
    lineTo(291f, 122f)
    cubicTo(287f, 165f, 280f, 205f, 269f, 231f)
    lineTo(152f, 333f)
    quadraticTo(148f, 337f, 144f, 333f)
    lineTo(27f, 231f)
    cubicTo(16f, 205f, 9f, 165f, 5f, 122f)
    cubicTo(3f, 100f, 1f, 80f, 0f, 59f)
    close()
}

private fun fold() = Path().apply {
    moveTo(160f, 0f)
    lineTo(253f, 0f)
    lineTo(296f, 59f)
    cubicTo(295f, 80f, 293f, 100f, 291f, 122f)
    close()
}

/**
 * The SHIELD mark: a cobalt shield with its top right corner folded over.
 * Drawn to fit the space it's given, centred, at the logo's proportions.
 */
@Composable
fun ShieldMark(modifier: Modifier = Modifier) {
    val paths = remember { body() to fold() }
    Canvas(modifier) {
        val k = minOf(size.width / MARK_W, size.height / MARK_H)
        translate((size.width - MARK_W * k) / 2, (size.height - MARK_H * k) / 2) {
            scale(k, k, pivot = Offset.Zero) {
                drawPath(paths.first, ShieldCobalt)
                drawPath(paths.second, ShieldFold)
            }
        }
    }
}

/** The SHIELD wordmark, in the theme's text colour (black in light mode, white in dark) */
@Composable
fun Wordmark(height: Dp, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.onBackground) {
    Image(
        painterResource(R.drawable.shield_wordmark),
        contentDescription = "SHIELD",
        modifier = modifier.height(height).width(height * WORDMARK_ASPECT),
        colorFilter = ColorFilter.tint(color),
    )
}
