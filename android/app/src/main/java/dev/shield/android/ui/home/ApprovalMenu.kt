package dev.shield.android.ui.home

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Checklist
import androidx.compose.material.icons.outlined.GppGood
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PanTool
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material.icons.rounded.GppGood
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.PanTool
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.ui.theme.BlurBehind
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.glassTurn

/** The desktop's tool approval modes, in its own words (PermissionModeSelector.tsx) */
data class ApprovalMode(
    val mode: PermissionMode,
    val label: String,
    val detail: String,
    val icon: ImageVector,
    /** The lighter outlined form, for the composer */
    val composerIcon: ImageVector,
)

val ApprovalModes = listOf(
    ApprovalMode(PermissionMode.Ask, "Ask", "Approve each tool call, or allow a tool for the session", Icons.Rounded.PanTool, Icons.Outlined.PanTool),
    ApprovalMode(PermissionMode.Auto, "Auto", "Run everything automatically, ask before deleting", Icons.Rounded.GppGood, Icons.Outlined.GppGood),
    ApprovalMode(PermissionMode.Plan, "Plan", "Describe the steps, run nothing", Icons.Rounded.Checklist, Icons.Outlined.Checklist),
    ApprovalMode(PermissionMode.ReadOnly, "Read only", "Hide tools that can change files", Icons.Rounded.Lock, Icons.Outlined.Lock),
)

/**
 * The open chat's tool approval mode, in the composer: its icon is the
 * current mode, and a tap opens the four to pick from. Each chat keeps its
 * own, the same on the desktop; a new chat starts from the default in
 * Settings.
 */
@Composable
fun ApprovalButton(mode: PermissionMode?, enabled: Boolean, onMode: (PermissionMode) -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current
    val current = ApprovalModes.firstOrNull { it.mode == mode } ?: ApprovalModes.first()
    Box(modifier) {
        IconButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.size(44.dp)) {
            AnimatedContent(current, transitionSpec = { glassTurn() }, label = "approval icon") { m ->
                // Outlined and a little smaller, in the same quiet tone as "+"
                Icon(
                    m.composerIcon,
                    contentDescription = "Tool approvals: ${m.label}",
                    modifier = Modifier.size(20.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        // The screen behind goes soft while the menu is open
        BlurBehind(open)
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            offset = DpOffset(0.dp, 8.dp),
            shape = RoundedCornerShape(24.dp),
            containerColor = LocalShieldColors.current.card,
            shadowElevation = 12.dp,
        ) {
            Text(
                "Tool approvals for this chat",
                Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp, bottom = 4.dp),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            ApprovalModes.forEach { m ->
                DropdownMenuItem(
                    text = {
                        Column(Modifier.width(196.dp).padding(vertical = 8.dp)) {
                            Text(m.label, style = MaterialTheme.typography.titleMedium)
                            Text(m.detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    },
                    trailingIcon = {
                        Box(Modifier.size(24.dp)) {
                            if (m.mode == current.mode) Icon(Icons.Rounded.Check, contentDescription = "Current", tint = MaterialTheme.colorScheme.primary)
                        }
                    },
                    leadingIcon = { Icon(m.icon, contentDescription = null) },
                    onClick = {
                        open = false
                        if (m.mode != current.mode) {
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                            onMode(m.mode)
                        }
                    },
                    modifier = Modifier.padding(horizontal = 6.dp),
                )
            }
        }
    }
}
