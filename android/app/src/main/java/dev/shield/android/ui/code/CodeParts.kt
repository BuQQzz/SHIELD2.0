package dev.shield.android.ui.code

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.RadioButtonChecked
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.protocol.Plan
import dev.shield.android.protocol.PlanStatus
import dev.shield.android.ui.theme.LocalShieldColors

/** Where the open code session works, under the top bar */
@Composable
fun FolderChip(folder: String, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(50),
        color = scheme.surfaceContainerHigh,
        contentColor = scheme.onSurfaceVariant,
        modifier = modifier.testTag("folder-chip"),
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Folder, null, Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(folderName(folder), style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * The session's plan, as the desktop keeps it: a one-line summary that
 * opens to the steps. Read-only; the plan is changed on the desktop or by
 * the model.
 */
@Composable
fun PlanCard(plan: Plan, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    var open by rememberSaveable { mutableStateOf(false) }
    val done = plan.steps.count { it.status == PlanStatus.Completed }
    val now = plan.steps.firstOrNull { it.status == PlanStatus.InProgress }
    Surface(
        onClick = { open = !open },
        shape = RoundedCornerShape(20.dp),
        color = LocalShieldColors.current.card,
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("plan"),
    ) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Plan · $done of ${plan.steps.size} done",
                    style = MaterialTheme.typography.labelLarge,
                    color = scheme.onSurface,
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    if (open) "" else now?.step.orEmpty(),
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Icon(
                    if (open) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown,
                    contentDescription = if (open) "Hide the plan" else "Show the plan",
                    tint = scheme.onSurfaceVariant,
                )
            }
            AnimatedVisibility(open) {
                Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    plan.steps.forEach { s ->
                        Row(verticalAlignment = Alignment.Top) {
                            Icon(
                                when (s.status) {
                                    PlanStatus.Completed -> Icons.Rounded.CheckCircle
                                    PlanStatus.InProgress -> Icons.Rounded.RadioButtonChecked
                                    PlanStatus.Pending -> Icons.Rounded.RadioButtonUnchecked
                                },
                                contentDescription = when (s.status) {
                                    PlanStatus.Completed -> "Done"
                                    PlanStatus.InProgress -> "Under way"
                                    PlanStatus.Pending -> "To do"
                                },
                                tint = if (s.status == PlanStatus.Pending) scheme.onSurfaceVariant else scheme.primary,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(10.dp))
                            Text(
                                s.step,
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (s.status == PlanStatus.Completed) scheme.onSurfaceVariant else scheme.onSurface,
                            )
                        }
                    }
                    plan.note?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}
