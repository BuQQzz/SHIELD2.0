package dev.shield.android.ui.intro

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import dev.shield.android.ui.brand.MARK_H
import dev.shield.android.ui.brand.MARK_W
import dev.shield.android.ui.brand.ShieldMark
import dev.shield.android.ui.brand.WORDMARK_ASPECT
import dev.shield.android.ui.brand.Wordmark
import dev.shield.android.ui.theme.glassSpring
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val WordHeight = 40.dp
private val MarkHeight = 40.dp
private val MarkWidth = MarkHeight * (MARK_W / MARK_H)
private val Gap = 10.dp
/** How far right of the screen's centre the mark ends up, beside the wordmark */
private val MarkHome = (WordHeight * WORDMARK_ASPECT + Gap + MarkWidth) / 2 - MarkWidth / 2
/** The system splash shows the mark 56 dp tall (res/drawable/splash_mark.xml) */
private const val SPLASH_SCALE = 56f / 40f

/**
 * The opening: the mark sits centred where the system splash left it, then
 * glides right on a spring, shrinking as it goes and landing with a little
 * bounce, while "SHIELD" fades in from left to right beside it. Then
 * [onDone], and the app turns the page to pairing or home.
 */
@Composable
fun Intro(onDone: () -> Unit) {
    val done by rememberUpdatedState(onDone)
    val slide = remember { Animatable(0f) }
    val reveal = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        delay(120)
        coroutineScope {
            launch { slide.animateTo(1f, glassSpring(9f, 0.58f)) }
            launch {
                delay(90)
                reveal.animateTo(1f, tween(760, easing = FastOutSlowInEasing))
            }
        }
        delay(420)
        done()
    }
    Box(
        Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Wordmark(
                WordHeight,
                Modifier
                    .graphicsLayer {
                        compositingStrategy = CompositingStrategy.Offscreen
                        translationX = -(1f - reveal.value) * 16.dp.toPx()
                    }
                    .drawWithContent {
                        drawContent()
                        // A soft edge that sweeps left to right, letting the letters through
                        val soft = size.width * 0.35f
                        val edge = reveal.value * (size.width + soft)
                        drawRect(
                            Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = edge - soft, endX = edge),
                            blendMode = BlendMode.DstIn,
                        )
                    },
            )
            Spacer(Modifier.width(Gap))
            ShieldMark(
                Modifier
                    .size(MarkWidth, MarkHeight)
                    .graphicsLayer {
                        val p = slide.value
                        translationX = -(1f - p) * MarkHome.toPx()
                        val s = SPLASH_SCALE - (SPLASH_SCALE - 1f) * p
                        scaleX = s
                        scaleY = s
                    },
            )
        }
    }
}
