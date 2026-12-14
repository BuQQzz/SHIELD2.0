package dev.shield.android.ui.code

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.ProjectSummary

/** The last part of a folder path on the PC: "site" for C:\Users\me\site, "C:" for C:\ */
fun folderName(path: String): String =
    path.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/').ifEmpty { path }

/** Sessions under one heading: a project, or none */
data class SessionGroup(val title: String, val sessions: List<ChatSummary>)

/**
 * Sessions grouped by project, the group with the newest session first and
 * newest first within each. A project the phone doesn't know yet is named
 * after its sessions' folder.
 */
fun groupSessions(sessions: List<ChatSummary>, projects: List<ProjectSummary>?): List<SessionGroup> {
    val names = projects.orEmpty().associate { it.id to it.name }
    return sessions.groupBy { it.projectId }.map { (projectId, list) ->
        val title = when {
            projectId == null -> "Other sessions"
            else -> names[projectId]?.takeIf { it.isNotBlank() }
                ?: list.firstNotNullOfOrNull { it.folder }?.let(::folderName)
                ?: "Project"
        }
        SessionGroup(title, list)
    }.sortedBy { it.title == "Other sessions" }
}

/**
 * The drawer: a Chat / Code switch when the PC can do Code, then that
 * view's list, then Settings.
 */
@Composable
fun ColumnScope.DrawerContent(
    codeSupported: Boolean,
    codeView: Boolean,
    onCodeView: (Boolean) -> Unit,
    chats: List<ChatSummary>,
    sessions: List<ChatSummary>,
    projects: List<ProjectSummary>?,
    /** The desktop shares its chats and sessions; off, only the phone's own are listed */
    sharing: Boolean,
    openId: String?,
    onOpen: (String) -> Unit,
    onNewSession: () -> Unit,
    onSettings: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    if (codeSupported) {
        SingleChoiceSegmentedButtonRow(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp).testTag("view-switch"),
        ) {
            listOf("Chat", "Code").forEachIndexed { i, label ->
                SegmentedButton(
                    selected = codeView == (i == 1),
                    onClick = { onCodeView(i == 1) },
                    shape = SegmentedButtonDefaults.itemShape(i, 2),
                ) { Text(label) }
            }
        }
    }
    val show = codeSupported && codeView
    LazyColumn(Modifier.weight(1f)) {
        if (!show) {
            item {
                Heading("Chats")
            }
            items(chats, key = { it.id }) { c ->
                NavigationDrawerItem(
                    label = { Text(c.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    selected = c.id == openId,
                    onClick = { onOpen(c.id) },
                    modifier = Modifier.padding(horizontal = 12.dp),
                )
            }
        } else {
            item {
                NavigationDrawerItem(
                    label = { Text("New session") },
                    icon = { Icon(Icons.Rounded.Add, null) },
                    selected = false,
                    onClick = onNewSession,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).testTag("new-session"),
                )
            }
            if (sessions.isEmpty()) {
                item {
                    Text(
                        if (sharing) "No code sessions yet. Start one in a project folder on your PC."
                        else "Sessions started on the PC show here once Share chats is on in Settings.",
                        Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                    )
                }
            }
            for (group in groupSessions(sessions, projects)) {
                item(key = "group:" + group.title) { Heading(group.title) }
                items(group.sessions, key = { it.id }) { s ->
                    NavigationDrawerItem(
                        label = {
                            Column {
                                Text(s.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                s.folder?.let {
                                    Text(
                                        folderName(it),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = scheme.onSurfaceVariant,
                                    )
                                }
                            }
                        },
                        selected = s.id == openId,
                        onClick = { onOpen(s.id) },
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                }
            }
        }
    }
    HorizontalDivider()
    NavigationDrawerItem(
        label = { Text("Settings") },
        icon = { Icon(Icons.Rounded.Settings, null) },
        selected = false,
        onClick = onSettings,
        modifier = Modifier.padding(12.dp),
    )
}

@Composable
private fun Heading(text: String) {
    Text(
        text,
        Modifier.padding(start = 28.dp, top = 20.dp, bottom = 8.dp),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}
