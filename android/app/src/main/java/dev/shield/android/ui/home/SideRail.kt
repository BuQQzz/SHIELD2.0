package dev.shield.android.ui.home

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.MenuOpen
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.RoundIconButton
import dev.shield.android.ui.theme.lifted
import kotlin.math.roundToInt

/** The side list open, and folded to a strip */
private val OpenWidth = 304.dp
private val FoldedWidth = 76.dp

/**
 * The chat list on a wide screen: the drawer pinned beside the
 * conversation, as a lifted panel in the drawer's tone, with no divider.
 *
 * It folds to a strip on the slide spring. The list keeps its full width
 * while the panel narrows and is clipped, so no title re-wraps mid-fold,
 * and only the panel's own width is laid out again per frame. The fold
 * button and Settings sit where the strip has them, so they stay put.
 */
@Composable
fun SideRail(
    folded: Boolean,
    onFold: (Boolean) -> Unit,
    onSettings: () -> Unit,
    modifier: Modifier = Modifier,
    list: @Composable ColumnScope.() -> Unit,
) {
    val open = remember { Animatable(if (folded) 0f else 1f) }
    LaunchedEffect(folded) { open.animateTo(if (folded) 0f else 1f, Glass.slide()) }
    // Only what's open can be tapped: faded-out rows would still take touches
    val listed by remember { derivedStateOf { open.value > 0.05f } }
    val shape = RoundedCornerShape(28.dp)
    Column(
        modifier
            .fillMaxHeight()
            .windowInsetsPadding(WindowInsets.systemBars.only(WindowInsetsSides.Vertical + WindowInsetsSides.Start))
            .padding(start = 12.dp, top = 8.dp, bottom = 12.dp)
            .lifted(shape, 4.dp)
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            // Laid out at full width, shown as wide as the spring says
            .layout { m, c ->
                val full = OpenWidth.roundToPx()
                val p = m.measure(c.copy(minWidth = full, maxWidth = full))
                val w = FoldedWidth.roundToPx() + ((full - FoldedWidth.roundToPx()) * open.value).roundToInt()
                layout(w, p.height) { p.place(0, 0) }
            }
            .testTag("side-rail"),
    ) {
        IconButton(
            onClick = { onFold(!folded) },
            modifier = Modifier.padding(start = 14.dp, top = 10.dp),
        ) {
            if (folded) Icon(Icons.Rounded.Menu, contentDescription = "Show chats")
            else Icon(Icons.AutoMirrored.Rounded.MenuOpen, contentDescription = "Hide chats")
        }
        // Fades before the panel is narrow, so no cut-off titles show in the strip
        Column(
            Modifier.weight(1f).fillMaxWidth().graphicsLayer {
                alpha = ((open.value - 0.4f) / 0.6f).coerceIn(0f, 1f)
            },
        ) {
            if (listed) list()
        }
        // Settings at the bottom left, as in the drawer. New chat stays
        // beside the message box, where it is on a phone, so there's one.
        RoundIconButton(
            Icons.Rounded.Settings,
            "Settings",
            onSettings,
            Modifier.padding(start = 12.dp, top = 12.dp, bottom = 14.dp),
            size = 52.dp,
        )
    }
}
