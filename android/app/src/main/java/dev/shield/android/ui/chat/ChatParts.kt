package dev.shield.android.ui.chat

import kotlin.math.PI
import kotlin.math.sin
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.graphics.graphicsLayer
import dev.shield.android.local.ContextUse
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.glassPartIn
import dev.shield.android.ui.theme.glassPartOut
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.Button
import dev.shield.android.ui.theme.Loading
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.PendingApproval
import dev.shield.android.chat.UiMessage
import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.ToolState
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted

@Composable
fun MessageRow(m: UiMessage, context: ContextUse? = null) {
    if (m.role == Role.User) UserBubble(m.text) else Reply(m, context)
}

@Composable
private fun UserBubble(text: String) {
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.CenterEnd) {
        Surface(
            shape = RoundedCornerShape(22.dp, 22.dp, 6.dp, 22.dp),
            color = MaterialTheme.colorScheme.secondaryContainer,
            modifier = Modifier.widthIn(max = 320.dp),
        ) {
            SelectionContainer {
                Text(
                    text,
                    Modifier.padding(horizontal = 16.dp, vertical = 11.dp),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                )
            }
        }
    }
}

/** The reply: tool steps in one collapsible with a live label, then the text, then stats. */
@Composable
private fun Reply(m: UiMessage, context: ContextUse?) {
    val scheme = MaterialTheme.colorScheme
    val shown = rememberRevealedLength(m.id, m.text, m.live)
    val writing = shown < m.text.length
    // No bounce: a spring that overshoots on every new line reads as jitter
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).animateContentSize(spring(stiffness = Spring.StiffnessMediumLow))) {
        if (m.tools.isNotEmpty()) ToolSteps(m)
        when {
            m.text.isNotBlank() -> SelectionContainer {
                ReplyMarkdown(m.id, m.text, shown, complete = !m.live)
            }
            m.live && m.tools.none { it.state == ToolState.Running } -> Thinking()
        }
        m.failed?.let {
            Text(it, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium, color = scheme.error)
        }
        if (!m.live && !writing) {
            m.stats?.let { s ->
                Text(
                    buildString {
                        append("${s.tokens} tokens")
                        s.tokensPerSecond?.let { append(" · ${"%.1f".format(it)} tok/s") }
                        // Under the latest reply of a phone chat: how full the model is
                        context?.let { append(" · ${it.percent}% of context") }
                    },
                    Modifier.padding(top = 6.dp),
                    style = MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun ToolSteps(m: UiMessage) {
    val scheme = MaterialTheme.colorScheme
    var open by rememberSaveable(m.id) { mutableStateOf(false) }
    val running = m.tools.lastOrNull { it.state == ToolState.Running }
    val header = running?.label ?: if (m.tools.size == 1) m.tools[0].label else "Used ${m.tools.size} tools"
    Column(Modifier.padding(bottom = 8.dp)) {
        Row(
            Modifier.clickable { open = !open }.padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (running != null) {
                Loading(20.dp)
            } else {
                Box(Modifier.size(6.dp).background(scheme.outline, CircleShape))
            }
            Text(
                header,
                Modifier.padding(start = 10.dp).weight(1f, fill = false),
                style = MaterialTheme.typography.labelLarge,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // One chevron that turns over on the press spring
            val turn by animateFloatAsState(if (open) 180f else 0f, Glass.press(), label = "chevron")
            Icon(
                Icons.Rounded.KeyboardArrowDown,
                contentDescription = if (open) "Hide steps" else "Show steps",
                Modifier.size(18.dp).graphicsLayer { rotationZ = turn },
                tint = scheme.onSurfaceVariant,
            )
        }
        AnimatedVisibility(open, enter = glassPartIn(), exit = glassPartOut()) {
            Column(Modifier.padding(start = 3.dp, top = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                m.tools.forEach { t ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val (icon, tint) = when (t.state) {
                            ToolState.Done -> Icons.Rounded.Check to scheme.primary
                            ToolState.Failed -> Icons.Rounded.Close to scheme.error
                            ToolState.Denied -> Icons.Rounded.Block to scheme.error
                            ToolState.Running -> null to scheme.onSurfaceVariant
                        }
                        if (icon != null) Icon(icon, null, Modifier.size(14.dp), tint = tint)
                        else Loading(18.dp)
                        Text(
                            t.label,
                            Modifier.padding(start = 10.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = scheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** Waiting for the first words: three dots hopping in a wave, nothing behind them */
@Composable
private fun Thinking() {
    val t by rememberInfiniteTransition(label = "thinking").animateFloat(
        0f, 1f, infiniteRepeatable(tween(1100, easing = LinearEasing)), label = "wave",
    )
    val color = MaterialTheme.colorScheme.primary
    // Room for the hop, so the dots never push the reply around
    Row(
        Modifier.padding(vertical = 4.dp).height(20.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        repeat(3) { i ->
            Box(
                Modifier.size(7.dp)
                    .graphicsLayer {
                        // Each dot a little after the one before; up for the first
                        // half of its turn, resting for the rest
                        val phase = ((t - i * 0.14f) % 1f + 1f) % 1f
                        val hop = if (phase < 0.5f) sin(phase * 2f * PI.toFloat()) else 0f
                        translationY = -hop * 9.dp.toPx()
                    }
                    .background(color, CircleShape),
            )
        }
    }
}

/** The desktop is asking before a tool runs; answer here or there. */
@Composable
fun ApprovalCard(a: PendingApproval, onAllow: () -> Unit, onDeny: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(24.dp)
    val danger = a.kind == ApprovalKind.Delete || a.warnings.isNotEmpty()
    Surface(
        shape = shape,
        color = LocalShieldColors.current.card,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).lifted(shape, 8.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(a.title, style = MaterialTheme.typography.titleMedium, color = scheme.onSurface)
            Spacer(Modifier.height(8.dp))
            Surface(shape = RoundedCornerShape(12.dp), color = scheme.surfaceContainer) {
                Text(
                    a.detail,
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(10.dp),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurface,
                )
            }
            a.reason?.let {
                Text(it, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
            }
            a.warnings.forEach {
                Text("⚠ $it", Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium, color = scheme.error)
            }
            a.preview?.let {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = scheme.surfaceContainer,
                    modifier = Modifier.padding(top = 8.dp).heightIn(max = 160.dp),
                ) {
                    Text(
                        it,
                        Modifier.verticalScroll(rememberScrollState()).padding(10.dp),
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End)) {
                OutlinedButton(onClick = onDeny) { Text("Deny") }
                Button(
                    onClick = onAllow,
                    colors = if (danger) androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = scheme.error, contentColor = scheme.onError)
                    else androidx.compose.material3.ButtonDefaults.buttonColors(),
                ) { Text("Allow once") }
            }
        }
    }
}
