package dev.shield.android.ui.home

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Lightbulb
import androidx.compose.material.icons.rounded.Restaurant
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.TravelExplore
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.IconBadge
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted
import kotlinx.coroutines.delay

private class Suggestion(val text: String, val icon: ImageVector)

/** For chats on the PC, which has the files, the repo and the web */
private val pcSuggestions = listOf(
    Suggestion("What's taking the most space on my D drive?", Icons.Rounded.Storage),
    Suggestion("Summarize what changed in my SHIELD repo today", Icons.Rounded.History),
    Suggestion("Search the web for the latest llama.cpp release", Icons.Rounded.TravelExplore),
)

/** For chats on the phone's own model: no files, no web, just the model */
private val phoneSuggestions = listOf(
    Suggestion("Explain how a heat pump works, simply", Icons.Rounded.Lightbulb),
    Suggestion("Write a short, friendly note to say I'm running late", Icons.Rounded.Edit),
    Suggestion("What can I cook with eggs, rice and spinach?", Icons.Rounded.Restaurant),
)

/** From this width the suggestions sit side by side as tiles */
private val TileRowWidth = 520.dp

/**
 * Three things to ask, under the greeting; [onPhone], ones the phone's own
 * model can answer. A phone stacks them as lifted
 * pills; wider, they become a row of tiles with a tonal icon badge, so
 * they don't stretch into long thin bars.
 */
@Composable
fun Suggestions(onPick: (String) -> Unit, onPhone: Boolean = false) {
    val suggestions = if (onPhone) phoneSuggestions else pcSuggestions
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (maxWidth >= TileRowWidth) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                suggestions.forEachIndexed { i, s ->
                    Bud(i, Modifier.weight(1f)) { Tile(s, onPick) }
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                suggestions.forEachIndexed { i, s ->
                    Bud(i) { Pill(s, onPick) }
                }
            }
        }
    }
}

/** Buds in one after another, each landing a little past its size */
@Composable
private fun Bud(index: Int, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val grown = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        delay(180L + 70L * index)
        grown.animateTo(1f, Glass.rise())
    }
    Box(
        modifier.graphicsLayer {
            val g = grown.value
            alpha = g.coerceIn(0f, 1f)
            scaleX = 0.86f + 0.14f * g
            scaleY = 0.86f + 0.14f * g
            translationY = (1f - g) * 14.dp.toPx()
        },
    ) { content() }
}

@Composable
private fun Pill(s: Suggestion, onPick: (String) -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    PressScale { interaction ->
        Surface(
            onClick = { onPick(s.text) },
            shape = shape,
            color = LocalShieldColors.current.card,
            interactionSource = interaction,
            modifier = Modifier.fillMaxWidth().lifted(shape, 6.dp),
        ) {
            Text(
                s.text,
                Modifier.padding(horizontal = 18.dp, vertical = 14.dp),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

@Composable
private fun Tile(s: Suggestion, onPick: (String) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(24.dp)
    PressScale { interaction ->
        Surface(
            onClick = { onPick(s.text) },
            shape = shape,
            color = LocalShieldColors.current.card,
            interactionSource = interaction,
            modifier = Modifier.fillMaxWidth().height(136.dp).lifted(shape, 6.dp),
        ) {
            Column(
                Modifier.fillMaxSize().padding(16.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                IconBadge(s.icon, scheme.secondaryContainer, scheme.onSecondaryContainer, size = 40.dp)
                Text(
                    s.text,
                    style = MaterialTheme.typography.bodyLarge,
                    color = scheme.onSurface,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
