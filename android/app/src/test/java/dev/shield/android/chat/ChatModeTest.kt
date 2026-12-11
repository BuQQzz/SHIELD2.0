package dev.shield.android.chat

import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatMode
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSend
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.TurnStarted
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ChatModeTest {
    private fun summary(mode: PermissionMode?) =
        ChatSummary("c1", "Disk check", "2026-12-11T08:00:00-05:00", ChatOrigin.Phone, permissionMode = mode)

    @Test
    fun anOpenedChatTakesItsOwnMode() {
        val s = ChatState(chatId = "c1").loadingChat().apply(Chat("r1", summary(PermissionMode.Plan), emptyList()))
        assertEquals(PermissionMode.Plan, s.mode)
    }

    @Test
    fun aChatFromBeforePerChatModesHasNone() {
        val s = ChatState(chatId = "c1").loadingChat().apply(Chat("r1", summary(null), emptyList()))
        assertNull(s.mode)
    }

    @Test
    fun aNewChatKeepsItsPickOnceItStarts() {
        val s = ChatState(mode = PermissionMode.Auto)
            .sent("r1", "u1", "Clean up")
            .apply(TurnStarted("r1", "c9", "t1", "t1-user", "t1-reply"))
        assertEquals("c9", s.chatId)
        assertEquals(PermissionMode.Auto, s.mode)
    }

    @Test
    fun framesMatchTheDesktop() {
        val json = Json { classDiscriminator = "type"; ignoreUnknownKeys = true }
        val f = json.decodeFromString(Frame.serializer(), """{"type":"chat.mode","chatId":"c1","permissionMode":"readonly"}""")
        assertEquals(ChatMode(null, "c1", PermissionMode.ReadOnly), f)
        val send = json.encodeToString(Frame.serializer(), ChatSend("r1", null, "hi", "p1", PermissionMode.Plan))
        assertEquals(true, send.contains("\"permissionMode\":\"plan\""))
    }
}
