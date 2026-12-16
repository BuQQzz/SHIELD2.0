package dev.shield.android.ui.home

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.UiMessage
import dev.shield.android.chat.contextAdvice
import dev.shield.android.chat.contextParts
import dev.shield.android.chat.tokensShort
import dev.shield.android.local.ContextUse
import dev.shield.android.ui.theme.BlurBehind
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.blurredScrim

/** The fill's colour: as on the desktop, amber from 60% and red from 85% */
@Composable
private fun toneOf(percent: Int): Color {
    val scheme = MaterialTheme.colorScheme
    val dark = scheme.background.luminance() < 0.5f
    return when {
        // Material's error role is a pale pink in dark mode, weaker than the amber
        percent >= 85 -> if (dark) Color(0xFFF26B5E) else Color(0xFFC9372C)
        percent >= 60 -> if (dark) Color(0xFFF2B33D) else Color(0xFFB26A00)
        else -> scheme.primary
    }
}

/**
 * How full the phone's model is with this chat, as a small ring by the
 * model's name. It moves while a reply is written; tap it for what fills it.
 */
@Composable
fun ContextRing(context: ContextUse, onClick: () -> Unit) {
    val tone by animateColorAsState(toneOf(context.percent), Glass.fade(), label = "ring tone")
    val fraction by animateFloatAsState(context.used.toFloat() / context.limit, Glass.slide(), label = "ring fill")
    Box(
        Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(onClickLabel = "Show what fills it", onClick = onClick)
            .semantics { contentDescription = "Context ${context.percent}% used" },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.size(18.dp)) {
            val stroke = 2.5.dp.toPx()
            val corner = Offset(stroke / 2, stroke / 2)
            val ring = Size(size.width - stroke, size.height - stroke)
            drawArc(tone.copy(alpha = 0.22f), 0f, 360f, false, corner, ring, style = Stroke(stroke))
            drawArc(tone, -90f, 360f * fraction.coerceIn(0f, 1f), false, corner, ring, style = Stroke(stroke, cap = StrokeCap.Round))
        }
    }
}

/** What fills the chat's context, from the ring: the window, its parts, and what to do */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContextSheet(
    context: ContextUse,
    messages: List<UiMessage>,
    model: String?,
    onNewChat: () -> Unit,
    onClose: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val parts = contextParts(context, messages)
    val tone = toneOf(context.percent)
    val rows = listOf(
        Triple("Instructions", scheme.outline, parts.instructions),
        Triple("Your messages", scheme.tertiary, parts.yours),
        Triple("SHIELD's replies", scheme.primary, parts.replies),
    )
    BlurBehind()
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        scrimColor = blurredScrim,
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 24.dp)) {
            Text("Context", style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.height(4.dp))
            Text(
                "What ${model ?: "the phone's model"} has in view for this chat. " +
                    "It holds ${tokensShort(context.limit)} tokens at once.",
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(16.dp))
            Surface(shape = RoundedCornerShape(24.dp), color = scheme.surfaceContainerHigh) {
                Column(Modifier.fillMaxWidth().padding(20.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Context window", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                        Text("${context.percent}% used", style = MaterialTheme.typography.bodyLarge, color = tone)
                    }
                    Spacer(Modifier.height(14.dp))
                    PartsBar(rows.map { it.second to it.third }, context.limit, tone.copy(alpha = 0.22f))
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "${tokensShort(context.used)} of ${tokensShort(context.limit)} tokens",
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(12.dp))
                    rows.forEach { (label, color, tokens) -> PartRow(label, color, tokens) }
                    PartRow("Free", tone.copy(alpha = 0.4f), (context.limit - context.used).coerceAtLeast(0))
                }
            }
            Spacer(Modifier.height(16.dp))
            Text(contextAdvice(context), style = MaterialTheme.typography.bodyMedium)
            if (context.percent >= 50 || context.dropped > 0) {
                Spacer(Modifier.height(16.dp))
                FilledTonalButton(
                    onClick = {
                        onNewChat()
                        onClose()
                    },
                    modifier = Modifier.align(Alignment.End),
                ) { Text("New chat") }
            }
        }
    }
}

/** The window as one bar, each part in its colour and the free space as the track */
@Composable
private fun PartsBar(parts: List<Pair<Color, Int>>, limit: Int, track: Color) {
    Row(
        Modifier.fillMaxWidth().height(10.dp).clip(CircleShape).background(track),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        parts.filter { it.second > 0 }.forEach { (color, tokens) ->
            Box(Modifier.weight(tokens.toFloat() / limit).height(10.dp).background(color))
        }
        val free = limit - parts.sumOf { it.second }
        if (free > 0) Spacer(Modifier.weight(free.toFloat() / limit))
    }
}

@Composable
private fun PartRow(label: String, color: Color, tokens: Int) {
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(12.dp))
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Text(tokensShort(tokens), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
