package dev.shield.android.ui.code

import dev.shield.android.protocol.ChatKind
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.ProjectSummary
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionListTest {
    private fun session(id: String, projectId: String?, folder: String?) = ChatSummary(
        id, "Session $id", "2026-12-13T20:00:00Z", ChatOrigin.Desktop,
        kind = ChatKind.Code, projectId = projectId, folder = folder,
    )

    @Test
    fun namesAFolderByItsLastPart() {
        assertEquals("site", folderName("C:\\Users\\me\\site"))
        assertEquals("site", folderName("C:\\Users\\me\\site\\"))
        assertEquals("C:", folderName("C:\\"))
        assertEquals("api", folderName("/home/me/api"))
    }

    @Test
    fun groupsSessionsByProjectNewestGroupFirstAndLooseOnesLast() {
        val sessions = listOf(
            session("1", null, "C:\\scratch"),
            session("2", "p2", "C:\\api"),
            session("3", "p1", "C:\\site"),
            session("4", "p2", "C:\\api"),
            session("5", "p9", "C:\\games\\tetra"),
        )
        val projects = listOf(ProjectSummary("p1", "Site"), ProjectSummary("p2", "API"))
        val groups = groupSessions(sessions, projects)
        assertEquals(listOf("API", "Site", "tetra", "Other sessions"), groups.map { it.title })
        assertEquals(listOf("2", "4"), groups[0].sessions.map { it.id })
        assertEquals(listOf("1"), groups[3].sessions.map { it.id })
    }

    @Test
    fun recentFoldersSkipProjectFoldersAndRepeats() {
        val sessions = listOf(
            session("1", null, "C:\\scratch"),
            session("2", "p1", "C:\\Site"),
            session("3", null, "c:\\SCRATCH"),
            session("4", null, null),
            session("5", null, "D:\\tools"),
        )
        val recent = recentFolders(sessions, setOf("C:\\site"))
        assertEquals(listOf("1", "5"), recent.map { it.id })
    }
}
