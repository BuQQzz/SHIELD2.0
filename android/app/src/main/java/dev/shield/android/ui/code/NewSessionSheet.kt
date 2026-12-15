package dev.shield.android.ui.code

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import dev.shield.android.ui.theme.BlurBehind
import dev.shield.android.ui.theme.blurredScrim
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.chat.FolderPanel
import dev.shield.android.chat.ProjectsPanel
import dev.shield.android.protocol.ChatSummary

/** Folders of recent sessions that aren't a project's own folder, newest first */
fun recentFolders(sessions: List<ChatSummary>, projectFolders: Set<String>, max: Int = 5): List<ChatSummary> {
    val seen = projectFolders.map { it.lowercase() }.toMutableSet()
    return sessions.filter { s -> s.folder?.let { seen.add(it.lowercase()) } == true }.take(max)
}

/**
 * Where a new code session works: one of the PC's projects, the folder of
 * a recent session, or any folder picked by browsing the PC.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionSheet(
    projects: ProjectsPanel,
    sessions: List<ChatSummary>,
    folders: FolderPanel?,
    onPick: (folder: String?, projectId: String?) -> Unit,
    onBrowse: (path: String?) -> Unit,
    onCloseBrowser: () -> Unit,
    onClose: () -> Unit,
) {
    // A project without a folder gets one from the browser
    var forProject by rememberSaveable { mutableStateOf<String?>(null) }
    BlurBehind()
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        scrimColor = blurredScrim,
    ) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = 12.dp)) {
            if (folders != null) {
                FolderBrowser(
                    panel = folders,
                    onOpen = onBrowse,
                    onUse = { onPick(it, forProject) },
                    onBack = {
                        forProject = null
                        onCloseBrowser()
                    },
                )
            } else {
                Picker(
                    projects = projects,
                    sessions = sessions,
                    onPick = onPick,
                    onBrowse = { projectId ->
                        forProject = projectId
                        onBrowse(null)
                    },
                )
            }
        }
    }
}

@Composable
private fun Picker(
    projects: ProjectsPanel,
    sessions: List<ChatSummary>,
    onPick: (folder: String?, projectId: String?) -> Unit,
    onBrowse: (projectId: String?) -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val clear = ListItemDefaults.colors(containerColor = Color.Transparent)
    Text(
        "New session",
        Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
        style = MaterialTheme.typography.titleLarge,
    )
    Text(
        "Pick where SHIELD works on your PC.",
        Modifier.padding(horizontal = 24.dp),
        style = MaterialTheme.typography.bodyMedium,
        color = scheme.onSurfaceVariant,
    )
    if (projects.loading && projects.items == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 16.dp))
    }
    projects.error?.let {
        Text(it, Modifier.padding(horizontal = 24.dp, vertical = 8.dp), color = scheme.error, style = MaterialTheme.typography.bodyMedium)
    }
    val items = projects.items.orEmpty()
    val recent = recentFolders(sessions, items.mapNotNull { it.folder }.toSet())
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 480.dp).padding(top = 8.dp)) {
        if (items.isNotEmpty()) item { Section("Projects") }
        items(items, key = { "p:" + it.id }) { p ->
            ListItem(
                headlineContent = { Text(p.name.ifBlank { p.folder?.let(::folderName) ?: "Project" }, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = {
                    Text(p.folder ?: "No folder yet: pick one", maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                leadingContent = { Icon(Icons.Rounded.Folder, null) },
                colors = clear,
                modifier = Modifier.testTag("project").clickableRow {
                    if (p.folder != null) onPick(p.folder, p.id) else onBrowse(p.id)
                },
            )
        }
        if (recent.isNotEmpty()) item { Section("Recent folders") }
        items(recent, key = { "r:" + it.id }) { s ->
            val folder = s.folder ?: return@items
            ListItem(
                headlineContent = { Text(folderName(folder), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = { Text(folder, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingContent = { Icon(Icons.Rounded.History, null) },
                colors = clear,
                modifier = Modifier.clickableRow { onPick(folder, s.projectId) },
            )
        }
        item {
            ListItem(
                headlineContent = { Text("Browse the PC…") },
                supportingContent = { Text("Any folder on your PC; a new one becomes a project") },
                leadingContent = { Icon(Icons.Rounded.Search, null) },
                colors = clear,
                modifier = Modifier.testTag("browse").clickableRow { onBrowse(null) },
            )
        }
    }
}

@Composable
internal fun Section(text: String) {
    Text(
        text,
        Modifier.padding(start = 24.dp, top = 12.dp, bottom = 4.dp),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** A whole row that answers a tap */
internal fun Modifier.clickableRow(onClick: () -> Unit) = clickable(onClick = onClick)
