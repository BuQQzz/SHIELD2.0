package dev.shield.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.EngineState
import dev.shield.android.chat.PhonePanel
import dev.shield.android.chat.gigabytes
import dev.shield.android.chat.percent
import dev.shield.android.local.Chip
import dev.shield.android.local.FileState
import dev.shield.android.local.PhoneModel
import dev.shield.android.local.PhoneModels
import dev.shield.android.ui.theme.Loading

/**
 * The model picker's "On this phone" section: models that run on the phone
 * itself. One not yet downloaded asks first (it's gigabytes); one that's
 * downloaded is used at a tap.
 */
@Composable
fun PhoneSection(
    phone: PhonePanel,
    busy: Boolean,
    onDownload: (PhoneModel) -> Unit,
    onUse: (PhoneModel) -> Unit,
    onCancel: (PhoneModel) -> Unit,
    onDelete: (PhoneModel) -> Unit = {},
) {
    val scheme = MaterialTheme.colorScheme
    Text(
        "On this phone",
        Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp),
        style = MaterialTheme.typography.labelLarge,
        color = scheme.onSurfaceVariant,
    )
    Text(
        "Private and offline. Slower than a PC, with no files or web.",
        Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
        style = MaterialTheme.typography.bodySmall,
        color = scheme.outline,
    )
    for (m in PhoneModels.all) {
        val active = m.id == phone.active
        if (!phone.fits(m) && phone.file(m) !is FileState.Downloading) {
            // Too big for this device: says so, and can't be picked or downloaded.
            // Downloaded before it said so, it can still be deleted.
            PhoneRow(
                m,
                detail = "Needs ${m.minMemoryGb} GB of memory; this device has ${phone.memoryGb} GB",
                on = false,
                enabled = false,
                onClick = {},
            ) {
                if (phone.file(m) == FileState.Ready) {
                    IconButton(onClick = { onDelete(m) }) { Icon(Icons.Rounded.Delete, "Delete ${m.name}") }
                }
            }
            continue
        }
        when (val f = phone.file(m)) {
            FileState.Ready -> PhoneRow(
                m,
                detail = if (active) engineDetail(phone.engine) else m.blurb,
                on = active,
                enabled = (!active || phone.engine is EngineState.Failed) && !busy,
                onClick = { onUse(m) },
            ) {
                when {
                    active && phone.engine == EngineState.Loading -> Loading(26.dp)
                    active -> Icon(Icons.Rounded.Check, "In use", tint = scheme.primary)
                }
                // Not the one a reply is being written on
                IconButton(onClick = { onDelete(m) }, enabled = !(active && busy)) {
                    Icon(Icons.Rounded.Delete, "Delete ${m.name}", tint = scheme.onSurfaceVariant)
                }
            }
            is FileState.Downloading -> Column {
                PhoneRow(
                    m,
                    detail = if (f.waiting) "Waiting for a network" else "Downloading · ${percent(f.done, f.total)}%",
                    on = active,
                    enabled = false,
                    onClick = {},
                ) {
                    IconButton(onClick = { onCancel(m) }) { Icon(Icons.Rounded.Close, "Cancel the download") }
                }
                LinearProgressIndicator(
                    progress = { if (f.total > 0) f.done.toFloat() / f.total else 0f },
                    modifier = Modifier.fillMaxWidth().padding(start = 74.dp, end = 20.dp, bottom = 6.dp),
                )
            }
            is FileState.Failed -> PhoneRow(m, detail = f.reason, on = false, enabled = true, error = true, onClick = { onDownload(m) }) {
                Icon(Icons.Rounded.Download, "Download", tint = scheme.onSurfaceVariant)
            }
            FileState.Missing -> PhoneRow(m, detail = "${m.blurb} · ${gb(m.sizeBytes)}", on = false, enabled = true, onClick = { onDownload(m) }) {
                Icon(Icons.Rounded.Download, "Download", tint = scheme.onSurfaceVariant)
            }
        }
    }
}

private fun engineDetail(e: EngineState) = when (e) {
    EngineState.Loading, EngineState.Idle -> "Starting…"
    is EngineState.Ready -> (if (e.chip == Chip.Gpu) "In use · on the GPU" else "In use · on the CPU") + if (e.drafts) " · MTP" else ""
    is EngineState.Failed -> "Didn't start"
}

fun gb(bytes: Long) = gigabytes(bytes)

@Composable
private fun PhoneRow(
    m: PhoneModel,
    detail: String,
    on: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    error: Boolean = false,
    trailing: @Composable () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(start = 20.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RowBadge(Icons.Rounded.PhoneAndroid, on)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(m.name, style = MaterialTheme.typography.titleMedium, color = scheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                detail,
                style = MaterialTheme.typography.bodyMedium,
                color = if (error) scheme.error else scheme.onSurfaceVariant,
                maxLines = 2,
            )
        }
        Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) { trailing() }
    }
}

/** A model row's round icon, filled in for the model in use */
@Composable
fun RowBadge(icon: ImageVector, on: Boolean) {
    val scheme = MaterialTheme.colorScheme
    Box(
        Modifier.size(40.dp).background(if (on) scheme.primaryContainer else scheme.surfaceContainerHigh, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, null, Modifier.size(22.dp), tint = if (on) scheme.onPrimaryContainer else scheme.onSurfaceVariant)
    }
}

/** Asks before a download: it's gigabytes, from Hugging Face */
@Composable
fun DownloadConfirm(m: PhoneModel, onCancel: () -> Unit, onConfirm: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.padding(start = 24.dp, end = 16.dp, top = 20.dp, bottom = 12.dp)) {
        Text("Download ${m.name}?", style = MaterialTheme.typography.titleLarge, color = scheme.onSurface)
        Spacer(Modifier.size(10.dp))
        Text(
            "${gb(m.sizeBytes)} from Google, on Hugging Face. Wi-Fi is best. " +
                "Then it runs on this phone: nothing you write leaves it.",
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
        )
        Spacer(Modifier.size(16.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onCancel) { Text("Cancel") }
            Spacer(Modifier.width(8.dp))
            Button(onClick = onConfirm) { Text("Download") }
        }
    }
}

/** What deleting [m] means; the picker and Settings both ask with it */
fun deleteText(m: PhoneModel, phone: PhonePanel, paired: Boolean): String =
    "This frees ${gb(m.sizeBytes)}. Chats made with it stay. " + when {
        !phone.fits(m) -> "It needs more memory than this device has, so it can't run here anyway."
        m.id != phone.active -> "To use it again, download it again."
        paired -> "Chats go back to your PC until you pick another model."
        else -> "To keep chatting, download it again or another."
    }

/** Asks before deleting a downloaded model */
@Composable
fun DeleteConfirm(m: PhoneModel, text: String, onCancel: () -> Unit, onConfirm: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.padding(start = 24.dp, end = 16.dp, top = 20.dp, bottom = 12.dp)) {
        Text("Delete ${m.name}?", style = MaterialTheme.typography.titleLarge, color = scheme.onSurface)
        Spacer(Modifier.size(10.dp))
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
        )
        Spacer(Modifier.size(16.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onCancel) { Text("Cancel") }
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = onConfirm,
                colors = ButtonDefaults.buttonColors(containerColor = scheme.error, contentColor = scheme.onError),
            ) { Text("Delete") }
        }
    }
}
