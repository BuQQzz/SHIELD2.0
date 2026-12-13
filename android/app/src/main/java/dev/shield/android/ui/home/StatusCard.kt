package dev.shield.android.ui.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.StatusNote
import dev.shield.android.ui.theme.LocalShieldColors
import dev.shield.android.ui.theme.lifted

/** Why chatting can't work right now, and the one thing that helps */
@Composable
fun StatusCard(note: StatusNote, onRetry: () -> Unit, onChooseModel: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(24.dp)
    Surface(
        shape = shape,
        color = LocalShieldColors.current.card,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).lifted(shape, 8.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Text(note.title, style = MaterialTheme.typography.titleMedium, color = scheme.onSurface)
            Spacer(Modifier.height(4.dp))
            Text(note.body, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
            note.action?.let { action ->
                Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                    when (action) {
                        StatusNote.Action.Retry -> FilledTonalButton(onClick = onRetry, enabled = note.actionEnabled) { Text("Try now") }
                        StatusNote.Action.ChooseModel -> FilledTonalButton(onClick = onChooseModel) { Text("Choose a model") }
                    }
                }
            }
        }
    }
}
