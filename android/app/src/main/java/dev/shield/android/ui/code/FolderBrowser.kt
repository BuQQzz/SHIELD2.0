package dev.shield.android.ui.code

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.FolderPanel

/**
 * The PC's folders, one level at a time: names only, never files. Starts at
 * home, the drives and the folders SHIELD knows; "Use this folder" picks the
 * one shown.
 */
@Composable
fun FolderBrowser(
    panel: FolderPanel,
    onOpen: (path: String?) -> Unit,
    onUse: (path: String) -> Unit,
    onBack: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val clear = ListItemDefaults.colors(containerColor = Color.Transparent)
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back") }
        Text(
            panel.path?.let(::folderName) ?: "Your PC",
            Modifier.weight(1f),
            style = MaterialTheme.typography.titleLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
    // Where this is, in full: the breadcrumb
    panel.path?.let {
        Text(
            it,
            Modifier.padding(horizontal = 24.dp),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = scheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
    if (panel.loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp))
    panel.error?.let {
        Text(it, Modifier.padding(horizontal = 24.dp, vertical = 8.dp), color = scheme.error, style = MaterialTheme.typography.bodyMedium)
    }
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 440.dp).padding(top = 4.dp).testTag("folders")) {
        // Up a level; from a drive's top, back to where browsing starts
        if (panel.path != null) {
            item {
                ListItem(
                    headlineContent = { Text(panel.parent?.let(::folderName) ?: "Your PC") },
                    leadingContent = { Icon(Icons.Rounded.ArrowUpward, contentDescription = "Up") },
                    colors = clear,
                    modifier = Modifier.clickableRow { onOpen(panel.parent) },
                )
            }
        }
        items(panel.items, key = { it.path }) { f ->
            ListItem(
                headlineContent = { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingContent = { Icon(Icons.Rounded.Folder, null) },
                colors = clear,
                modifier = Modifier.clickableRow { onOpen(f.path) },
            )
        }
        if (!panel.loading && panel.error == null && panel.items.isEmpty()) {
            item {
                Text(
                    "No folders in here.",
                    Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
        if (panel.truncated) {
            item {
                Text(
                    "Too many folders to show them all.",
                    Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
    }
    panel.path?.let { path ->
        Button(
            onClick = { onUse(path) },
            enabled = !panel.loading,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp).testTag("use-folder"),
        ) {
            Text("Use this folder")
        }
    }
}
