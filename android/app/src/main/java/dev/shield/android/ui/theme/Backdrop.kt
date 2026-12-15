package dev.shield.android.ui.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DrawerState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.collectLatest
import kotlin.math.abs

/*
 * Blur behind what's in front. While a card, menu, sheet or dialog is open,
 * or the drawer is out, the screen under it goes soft, the way Android's
 * Expressive shade and power menu blur what's behind them: depth from focus,
 * with only a light scrim. Material's components don't blur (their scrims
 * are flat colour), so the app does it. Cards, menus, sheets and dialogs open
 * in windows of their own, so blurring the app's root blurs only what's
 * under them; the drawer is in the same window, so home blurs itself as the
 * drawer comes out.
 */

/** Who is in front of the screen, and how soft the screen is because of it. */
@Stable
class Backdrop internal constructor() {
    // How many things are open in front of the screen
    internal var raised by mutableIntStateOf(0)

    // 0 sharp to 1 fully soft, following [raised] on a spring
    internal val level = Animatable(0f)
}

private val LocalBackdrop = staticCompositionLocalOf<Backdrop?> { null }

/** The blur of a screen fully behind something. */
private val Soft = 20.dp

/**
 * The app's root: everything inside can raise the backdrop ([BlurBehind]),
 * and [content] goes soft while anything is raised. Fades never bounce, so
 * the blur comes and goes on the fade spring.
 */
@Composable
fun BackdropRoot(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val backdrop = remember { Backdrop() }
    LaunchedEffect(backdrop) {
        snapshotFlow { backdrop.raised > 0 }.collectLatest { up ->
            backdrop.level.animateTo(if (up) 1f else 0f, Glass.fade())
        }
    }
    CompositionLocalProvider(LocalBackdrop provides backdrop) {
        Box(modifier.blurredBy { backdrop.level.value }) { content() }
    }
}

/**
 * Softens the screen behind while [open]. Call it from anything that opens
 * in front: a card, menu, sheet or dialog. Does nothing outside [BackdropRoot]
 * (previews).
 */
@Composable
fun BlurBehind(open: Boolean = true) {
    val backdrop = LocalBackdrop.current ?: return
    if (!open) return
    DisposableEffect(backdrop) {
        backdrop.raised++
        onDispose { backdrop.raised-- }
    }
}

/**
 * Blurs this content by [level], 0 sharp to 1 fully soft. Read while drawing,
 * so following a finger or a spring redraws the layer without recomposing.
 */
fun Modifier.blurredBy(level: () -> Float): Modifier = graphicsLayer {
    val radius = level().coerceIn(0f, 1f) * Soft.toPx()
    // Under half a pixel the blur can't be seen: no effect, so no cost at rest
    renderEffect = if (radius >= 0.5f) BlurEffect(radius, radius, TileMode.Clamp) else null
    // Clamped and clipped, the edges stay solid instead of fading out
    clip = true
}

/**
 * How far out the drawer is, 0 closed to 1 open, given its sheet's [width] in
 * pixels. Material puts the closed sheet one width off screen.
 */
fun DrawerState.openFraction(width: Float): Float {
    val offset = currentOffset
    if (width <= 0f || offset.isNaN()) return if (isOpen) 1f else 0f
    return (1f - abs(offset) / width).coerceIn(0f, 1f)
}

/** The scrim over a blurred screen: half Material's, since the blur already sets it back. */
val blurredScrim: Color
    @Composable get() = MaterialTheme.colorScheme.scrim.copy(alpha = 0.16f)
