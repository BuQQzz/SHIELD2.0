package dev.shield.android.ui.code

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.shield.android.ui.theme.Glass
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted

/**
 * The drawer's Chat / Code switch: a lifted pill with no border, and a
 * tonal thumb that slides to the chosen side on the slide spring.
 */
@Composable
fun ViewSwitch(codeView: Boolean, onCodeView: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .height(52.dp)
            .lifted(CircleShape, 6.dp)
            .clip(CircleShape)
            .background(LocalShieldColors.current.card)
            .padding(5.dp),
    ) {
        val half = maxWidth / 2
        val x by animateDpAsState(if (codeView) half else 0.dp, Glass.slide(), label = "view thumb")
        Box(
            Modifier.offset(x = x).width(half).fillMaxHeight()
                .clip(CircleShape).background(scheme.secondaryContainer),
        )
        Row(Modifier.fillMaxSize().selectableGroup()) {
            listOf("Chat" to false, "Code" to true).forEach { (label, code) ->
                Segment(label, selected = codeView == code, width = half) {
                    if (codeView != code) haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    onCodeView(code)
                }
            }
        }
    }
}

@Composable
private fun Segment(label: String, selected: Boolean, width: Dp, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val color by animateColorAsState(
        if (selected) scheme.onSecondaryContainer else scheme.onSurfaceVariant,
        Glass.fade(),
        label = "segment text",
    )
    Box(
        Modifier.width(width).fillMaxHeight().clip(CircleShape)
            .selectable(selected, role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = color,
        )
    }
}
