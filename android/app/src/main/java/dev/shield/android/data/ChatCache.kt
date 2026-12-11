package dev.shield.android.data

import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.ProtocolJson
import java.io.File
import java.security.MessageDigest
import kotlinx.serialization.Serializable

/**
 * Chats saved on the phone, so the list and a chat open at once and can be
 * read while the PC is asleep or out of reach. The PC stays the source of
 * truth: whatever it sends replaces what's here.
 *
 * Plain JSON files in the app's private storage, in the protocol's own
 * shapes: the chat list, and one file per chat opened. Tied to one pairing
 * (by a hash of its token); a different pairing starts empty.
 */
class ChatCache(private val dir: File) {
    @Serializable
    data class SavedChat(val chat: ChatSummary, val messages: List<Message>)

    @Serializable
    private data class SavedList(val owner: String, val chats: List<ChatSummary>)

    private var owner: String? = null

    /** Use the cache of the PC paired with [token]; a different one clears it */
    @Synchronized
    fun open(token: String) {
        val key = hash(token)
        if (owner == key) return
        owner = key
        val saved = readList()
        if (saved != null && saved.owner != key) clear()
    }

    @Synchronized
    fun chats(): List<ChatSummary> = readList()?.takeIf { it.owner == owner }?.chats.orEmpty()

    /** The PC's newest chats; chats no longer listed lose their saved messages */
    @Synchronized
    fun saveChats(chats: List<ChatSummary>) {
        val key = owner ?: return
        write(listFile, ProtocolJson.encodeToString(SavedList.serializer(), SavedList(key, chats.take(MAX_CHATS))))
        val keep = chats.take(MAX_CHATS).map { fileName(it.id) }.toSet()
        chatDir.listFiles()?.forEach { if (it.name !in keep) it.delete() }
    }

    @Synchronized
    fun chat(id: String): SavedChat? {
        if (owner == null) return null
        val f = File(chatDir, fileName(id))
        if (!f.exists()) return null
        return runCatching { ProtocolJson.decodeFromString(SavedChat.serializer(), f.readText()) }.getOrNull()
    }

    /** Saves a chat and puts it first in the list, as the PC would */
    @Synchronized
    fun saveChat(chat: ChatSummary, messages: List<Message>) {
        val key = owner ?: return
        chatDir.mkdirs()
        write(File(chatDir, fileName(chat.id)), ProtocolJson.encodeToString(SavedChat.serializer(), SavedChat(chat, messages)))
        val list = chats()
        val known = list.firstOrNull { it.id == chat.id }
        // A summary from a chat frame has no preview of its own; keep the list's
        val merged = chat.copy(preview = chat.preview ?: known?.preview, pinned = chat.pinned ?: known?.pinned)
        val next = if (known == null || known.updatedAt != merged.updatedAt) {
            listOf(merged) + list.filterNot { it.id == chat.id }
        } else {
            list.map { if (it.id == chat.id) merged else it }
        }
        write(listFile, ProtocolJson.encodeToString(SavedList.serializer(), SavedList(key, next.take(MAX_CHATS))))
    }

    @Synchronized
    fun clear() {
        dir.deleteRecursively()
    }

    /** Forgets the pairing too: for unpair */
    @Synchronized
    fun forget() {
        clear()
        owner = null
    }

    private val listFile get() = File(dir, "chats.json")
    private val chatDir get() = File(dir, "chat")

    private fun readList(): SavedList? =
        if (!listFile.exists()) null
        else runCatching { ProtocolJson.decodeFromString(SavedList.serializer(), listFile.readText()) }.getOrNull()

    /** Whole or not at all: a crash mid-write leaves the old file */
    private fun write(file: File, text: String) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }

    private companion object {
        const val MAX_CHATS = 100

        fun hash(s: String): String =
            MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }.take(32)

        /** Chat ids come from the PC: never let one name a path */
        fun fileName(id: String) = hash(id) + ".json"
    }
}
