package dev.shield.android.chat

import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.SettingsValues
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SettingsPanelTest {
    private val start = SettingsPanel(SettingsValues(syncChats = true, permissionMode = PermissionMode.Ask))

    @Test
    fun aChangeShowsAtOnceAndTheAnswerConfirmsIt() {
        val changing = start.changing(SettingsValues(permissionMode = PermissionMode.Auto))
        assertEquals(SettingsValues(true, PermissionMode.Auto), changing.values)
        val done = changing.confirmed(SettingsValues(syncChats = true, permissionMode = PermissionMode.Auto))
        assertEquals(SettingsValues(true, PermissionMode.Auto), done.values)
        assertNull(done.before)
    }

    @Test
    fun anErrorPutsTheOldValueBack() {
        val failed = start.changing(SettingsValues(syncChats = false)).failed("Open SHIELD on the desktop to change this.")
        assertEquals(start.values, failed.values)
        assertEquals("Open SHIELD on the desktop to change this.", failed.error)
    }

    @Test
    fun twoQuickChangesRevertToTheFirstValue() {
        val failed = start
            .changing(SettingsValues(permissionMode = PermissionMode.Plan))
            .changing(SettingsValues(permissionMode = PermissionMode.ReadOnly))
            .failed("no")
        assertEquals(PermissionMode.Ask, failed.values?.permissionMode)
    }

    @Test
    fun aChangeFromTheDesktopKeepsWhatItDoesNotMention() {
        val updated = start.confirmed(SettingsValues(permissionMode = PermissionMode.Plan))
        assertEquals(SettingsValues(true, PermissionMode.Plan), updated.values)
    }
}
