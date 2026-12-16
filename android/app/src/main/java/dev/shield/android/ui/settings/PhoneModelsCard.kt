package dev.shield.android.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.PhonePanel
import dev.shield.android.local.FileState
import dev.shield.android.local.PhoneModel
import dev.shield.android.local.PhoneModels
import dev.shield.android.ui.home.gb
import dev.shield.android.ui.theme.IconBadge

/**
 * The models downloaded to the phone, each with Delete: they're gigabytes.
 * Nothing shows until one is downloaded.
 */
@Composable
fun PhoneModelsSection(phone: PhonePanel, paired: Boolean, onDelete: (PhoneModel) -> Unit) {
    val here = PhoneModels.all.filter { phone.file(it) == FileState.Ready }
    if (here.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    var asking by rememberSaveable { mutableStateOf<String?>(null) }
    Section("Models on this phone")
    Card {
        Column(Modifier.padding(vertical = 6.dp)) {
            for (m in here) {
                Row(
                    Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconBadge(Icons.Rounded.PhoneAndroid, scheme.secondaryContainer, scheme.onSecondaryContainer)
                    Spacer(Modifier.width(16.dp))
                    Column(Modifier.weight(1f)) {
                        Text(m.name, style = MaterialTheme.typography.bodyLarge)
                        Text(
                            if (m.id == phone.active) "${gb(m.sizeBytes)} · in use" else gb(m.sizeBytes),
                            style = MaterialTheme.typography.bodySmall,
                            color = scheme.onSurfaceVariant,
                        )
                    }
                    TextButton(onClick = { asking = m.id }) { Text("Delete", color = scheme.error) }
                }
            }
        }
    }
    PhoneModels.byId(asking)?.let { m ->
        AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text("Delete ${m.name}?") },
            text = {
                Text(
                    "This frees ${gb(m.sizeBytes)}. Chats made with it stay. " + when {
                        m.id != phone.active -> "To use it again, download it again."
                        paired -> "Chats go back to your PC until you pick another model."
                        else -> "To keep chatting, download it again or another."
                    },
                )
            },
            confirmButton = {
                TextButton(onClick = { asking = null; onDelete(m) }) { Text("Delete", color = scheme.error) }
            },
            dismissButton = { TextButton(onClick = { asking = null }) { Text("Cancel") } },
        )
    }
}

/** With no PC paired: the way to pair one */
@Composable
fun PairPcCard(onPair: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Card {
        Row(
            Modifier.fillMaxWidth().clickable(onClick = onPair).padding(horizontal = 20.dp, vertical = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconBadge(Icons.Rounded.Link, scheme.primaryContainer, scheme.onPrimaryContainer)
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text("Pair with a PC", style = MaterialTheme.typography.bodyLarge)
                Text(
                    "Bigger models, files, the web and Code, from SHIELD on your PC",
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
    }
}
