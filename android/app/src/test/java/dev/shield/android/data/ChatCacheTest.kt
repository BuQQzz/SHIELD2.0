package dev.shield.android.data

import dev.shield.android.protocol.ChatKind
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.Role
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatCacheTest {
    private val dir: File = Files.createTempDirectory("chat-cache").toFile()

    private fun summary(id: String, at: String = "2026-12-11T10:00:00Z", preview: String? = null) =
        ChatSummary(id, "Chat $id", at, ChatOrigin.Phone, preview)

    private fun msg(id: String, text: String) = Message(id, Role.User, text, "2026-12-11T10:00:00Z")

    @Test
    fun `keeps the list and chats for one pairing`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveChats(listOf(summary("a"), summary("b")))
        cache.saveChat(summary("a"), listOf(msg("1", "hello")))

        val again = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        assertEquals(listOf("a", "b"), again.chats().map { it.id })
        assertEquals("hello", again.chat("a")!!.messages.single().text)
        assertNull(again.chat("b"))
    }

    @Test
    fun `another pairing starts empty`() {
        ChatCache(dir).apply { open("token-aaaaaaaaaaaa"); saveChats(listOf(summary("a"))); saveChat(summary("a"), listOf(msg("1", "x"))) }
        val other = ChatCache(dir).apply { open("token-bbbbbbbbbbbb") }
        assertTrue(other.chats().isEmpty())
        assertNull(other.chat("a"))
    }

    @Test
    fun `a saved chat moves to the top when it changed, keeping its preview`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveChats(listOf(summary("a", preview = "old reply"), summary("b")))
        cache.saveChat(summary("b", at = "2026-12-11T11:00:00Z"), emptyList())
        assertEquals(listOf("b", "a"), cache.chats().map { it.id })
        // Same time: stays where it is, and a summary without a preview keeps the list's
        cache.saveChat(summary("a"), emptyList())
        assertEquals(listOf("b", "a"), cache.chats().map { it.id })
        assertEquals("old reply", cache.chats()[1].preview)
    }

    @Test
    fun `chats dropped from the list lose their messages`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveChat(summary("a"), listOf(msg("1", "x")))
        cache.saveChats(listOf(summary("b")))
        assertNull(cache.chat("a"))
    }

    @Test
    fun `an id from the PC never names a path`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveChat(summary("../../evil"), listOf(msg("1", "x")))
        assertEquals("x", cache.chat("../../evil")!!.messages.single().text)
        assertTrue(File(dir, "chat").listFiles()!!.all { it.name.matches(Regex("[0-9a-f]{32}\\.json")) })
    }

    @Test
    fun `unpair forgets everything`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa"); saveChats(listOf(summary("a"))) }
        cache.forget()
        assertTrue(cache.chats().isEmpty())
        assertTrue(!dir.exists() || dir.listFiles().isNullOrEmpty())
    }

    private fun session(id: String) = summary(id).copy(kind = ChatKind.Code, folder = "C:\\site")

    @Test
    fun `keeps sessions apart from chats, and the view`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveChats(listOf(summary("a")))
        cache.saveSessions(listOf(session("s")))
        cache.saveChat(session("s2"), listOf(msg("1", "fix it")))
        cache.saveCodeView(true)

        val again = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        assertEquals(listOf("a"), again.chats().map { it.id })
        assertEquals(listOf("s2", "s"), again.sessions().map { it.id })
        assertTrue(again.codeView())
        assertEquals("fix it", again.chat("s2")!!.messages.single().text)
    }

    @Test
    fun `a new chat list keeps saved sessions`() {
        val cache = ChatCache(dir).apply { open("token-aaaaaaaaaaaa") }
        cache.saveSessions(listOf(session("s")))
        cache.saveChat(session("s"), listOf(msg("1", "x")))
        cache.saveChats(listOf(summary("a")))
        assertEquals(listOf("s"), cache.sessions().map { it.id })
        assertEquals("x", cache.chat("s")!!.messages.single().text)
    }
}
