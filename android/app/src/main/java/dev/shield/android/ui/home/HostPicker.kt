package dev.shield.android.ui.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import dev.shield.android.ui.theme.lifted
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.shield.android.data.ConnState
import dev.shield.android.data.Pairing
import dev.shield.android.ui.theme.LocalShieldColors

private val Online = Color(0xFF2E9E5B)

@Composable
private fun statusColor(conn: ConnState): Color {
    val scheme = MaterialTheme.colorScheme
    return when (conn) {
        is ConnState.Connected -> Online
        is ConnState.Connecting -> scheme.tertiary
        is ConnState.Refused -> scheme.error
        is ConnState.Offline, ConnState.Unpaired -> scheme.outline
    }
}

private fun statusText(conn: ConnState, pairing: Pairing?): String = when (conn) {
    is ConnState.Connected ->
        if (pairing?.altHost != null && conn.host == pairing.altHost) "Over Tailscale" else "On your network"
    is ConnState.Connecting -> "Connecting…"
    // The PC's name is already on the row above
    is ConnState.Offline -> {
        val why = if (pairing != null && conn.reason == "Can't reach ${pairing.pcName}") "Can't reach it" else conn.reason
        "$why · retrying in ${conn.retryInSeconds}s"
    }
    is ConnState.Refused -> conn.message
    ConnState.Unpaired -> "Not paired"
}

/**
 * The PC this phone talks to, as a computer icon in the top bar with a
 * status dot on its corner: green when connected, breathing while it
 * connects, grey when the PC can't be reached. Tapping it opens a small
 * card of PCs right under it, as Gemini's model picker does.
 */
@Composable
fun HostPicker(conn: ConnState, pairing: Pairing?, onRetry: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val dot by animateColorAsState(statusColor(conn), label = "host dot")
    val breath by rememberInfiniteTransition(label = "connecting").animateFloat(
        0.35f, 1f, infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "breath",
    )
    Box {
        IconButton(onClick = { open = !open }) {
            Box {
                Icon(Icons.Rounded.Computer, contentDescription = "PCs: ${statusText(conn, pairing)}")
                Box(
                    Modifier
                        .align(Alignment.BottomEnd)
                        .offset(x = 3.dp, y = 2.dp)
                        .size(10.dp)
                        .alpha(if (conn is ConnState.Connecting) breath else 1f)
                        .border(2.dp, MaterialTheme.colorScheme.background, CircleShape)
                        .padding(2.dp)
                        .background(dot, CircleShape),
                )
            }
        }
        HostCard(open, conn, pairing, onRetry, onDismiss = { open = false })
    }
}

/**
 * The card of PCs. It grows out of the icon's corner on a spring that
 * lands a touch past its size and settles (Liquid Glass's unfold), and
 * shrinks back into it. One PC today; more will go in this list, so a
 * phone can move between a desktop and a laptop.
 */
@Composable
private fun HostCard(open: Boolean, conn: ConnState, pairing: Pairing?, onRetry: () -> Unit, onDismiss: () -> Unit) {
    val shown = remember { MutableTransitionState(false) }
    shown.targetState = open
    if (!shown.currentState && !shown.targetState) return
    val scheme = MaterialTheme.colorScheme
    val below = with(LocalDensity.current) { IntOffset(0, 52.dp.roundToPx()) }
    Popup(
        alignment = Alignment.TopEnd,
        offset = below,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = true),
    ) {
        val corner = TransformOrigin(0.92f, 0f)
        AnimatedVisibility(
            visibleState = shown,
            enter = scaleIn(glassSpring(15f, 0.62f), initialScale = 0.6f, transformOrigin = corner) +
                fadeIn(tween(120)),
            exit = scaleOut(tween(160), targetScale = 0.7f, transformOrigin = corner) + fadeOut(tween(140)),
        ) {
            val shape = RoundedCornerShape(28.dp)
            Surface(
                shape = shape,
                color = LocalShieldColors.current.card,
                modifier = Modifier.padding(end = 4.dp, bottom = 16.dp).width(300.dp).lifted(shape, 16.dp),
            ) {
                Column(Modifier.padding(vertical = 10.dp)) {
                    Text(
                        "Your PCs",
                        Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                        style = MaterialTheme.typography.labelLarge,
                        color = scheme.onSurfaceVariant,
                    )
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clickable(enabled = conn !is ConnState.Connected) { onRetry() }
                            .padding(horizontal = 20.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.size(40.dp).background(scheme.primaryContainer, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Computer, null, Modifier.size(22.dp), tint = scheme.onPrimaryContainer)
                        }
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                pairing?.pcName ?: "This PC",
                                style = MaterialTheme.typography.titleMedium,
                                color = scheme.onSurface,
                                maxLines = 1,
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(7.dp).background(statusColor(conn), CircleShape))
                                Spacer(Modifier.width(6.dp))
                                Text(
                                    statusText(conn, pairing),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 2,
                                )
                            }
                        }
                        when (conn) {
                            is ConnState.Connected -> Icon(Icons.Rounded.Check, "In use", tint = scheme.primary)
                            is ConnState.Connecting -> {}
                            else -> TextButton(onClick = onRetry) { Text("Retry") }
                        }
                    }
                    HorizontalDivider(Modifier.padding(horizontal = 20.dp, vertical = 6.dp), color = scheme.outlineVariant)
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Add, null, tint = scheme.outline)
                        }
                        Spacer(Modifier.width(14.dp))
                        Column {
                            Text("Add another PC", style = MaterialTheme.typography.titleMedium, color = scheme.onSurfaceVariant)
                            Text("Coming soon", style = MaterialTheme.typography.bodyMedium, color = scheme.outline)
                        }
                    }
                }
            }
        }
    }
}
