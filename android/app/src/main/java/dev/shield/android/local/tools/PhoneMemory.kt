package dev.shield.android.local.tools

import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.Role
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/** A note the model was asked to keep: it's in every chat's instructions from then on */
@Serializable
data class MemoryNote(val id: String, val text: String, val savedAt: String)

/**
 * What the phone's model remembers between chats: notes it saved with
 * remember, and the phone's past chats, which it searches with
 * search_memory and reads with open_memory. Like the PC's memory, each
 * call returns a little, so a small window can still find its way back.
 */
class PhoneMemory(
    private val notesFile: File,
    private val chats: () -> List<ChatSummary>,
    private val messages: (chatId: String) -> List<Message>?,
) {
    private val json = Json { ignoreUnknownKeys = true }

    fun notes(): List<MemoryNote> = runCatching {
        json.decodeFromString(ListSerializer(MemoryNote.serializer()), notesFile.readText())
    }.getOrDefault(emptyList())

    fun remember(text: String): String {
        val clean = text.trim().replace(Regex("\\s+"), " ")
        if (clean.isEmpty()) throw ToolError("The note is empty. Say what to remember.")
        if (clean.length > MAX_NOTE) throw ToolError("Keep a note under $MAX_NOTE characters: one fact per note.")
        val now = notes()
        if (now.any { it.text.equals(clean, ignoreCase = true) }) return "Already remembered."
        if (now.size >= MAX_NOTES) throw ToolError("Memory is full ($MAX_NOTES notes). The user can remove notes in Settings.")
        save(now + MemoryNote(UUID.randomUUID().toString(), clean, Instant.now().toString()))
        return "Remembered. It will be in every chat from now on."
    }

    fun forget(id: String) = save(notes().filterNot { it.id == id })

    private fun save(notes: List<MemoryNote>) {
        notesFile.parentFile?.mkdirs()
        val tmp = File(notesFile.path + ".tmp")
        tmp.writeText(json.encodeToString(ListSerializer(MemoryNote.serializer()), notes))
        if (!tmp.renameTo(notesFile)) {
            notesFile.writeText(tmp.readText())
            tmp.delete()
        }
    }

    /** The saved notes, as the model's instructions carry them; empty when there are none */
    fun notesForInstructions(): String {
        val n = notes()
        if (n.isEmpty()) return ""
        return "What you remember about the user, from earlier chats:\n" + n.joinToString("\n") { "- ${it.text}" }
    }

    /** Messages in other chats with the most of [query]'s words, one line each */
    fun search(query: String, exceptChat: String?, limit: Int = 5): String {
        val words = query.lowercase().split(Regex("[^\\p{L}\\p{N}_.-]+")).filter { it.length >= 3 }.distinct()
        if (words.isEmpty()) throw ToolError("Search with a few distinctive words, like a name, a topic or a file.")
        val hits = mutableListOf<Triple<Int, String, String>>()
        for (c in chats()) {
            if (c.id == exceptChat) continue
            messages(c.id).orEmpty().forEachIndexed { i, m ->
                val lower = m.text.lowercase()
                val score = words.count { it in lower }
                if (score > 0) hits += Triple(score, "${c.id}#$i", "${c.title.ifBlank { "Untitled" }} · ${who(m)}: ${snippet(m.text, words)}")
            }
        }
        if (hits.isEmpty()) return "Nothing in earlier chats matches \"$query\"."
        return hits.sortedByDescending { it.first }.take(limit.coerceIn(1, 8))
            .joinToString("\n") { "${it.second} — ${it.third}" } + "\nRead one in full with open_memory."
    }

    /** One message from [search], with the question it answered */
    fun open(id: String): String {
        val chatId = id.substringBeforeLast('#')
        val i = id.substringAfterLast('#').toIntOrNull()
        val list = messages(chatId)
        if (i == null || list == null || i !in list.indices) throw ToolError("No memory \"$id\". Use an id from search_memory.")
        val m = list[i]
        val asked = if (m.role != Role.User) list.take(i).lastOrNull { it.role == Role.User } else null
        val out = buildString {
            if (asked != null) append("The user asked: ${asked.text.take(MAX_OPEN / 3)}\n\n")
            append("${who(m)}: ${m.text}")
        }
        return if (out.length <= MAX_OPEN) out else out.take(MAX_OPEN) + "\n… (cut)"
    }

    private fun who(m: Message) = if (m.role == Role.User) "User" else "SHIELD"

    companion object {
        const val MAX_NOTE = 300
        const val MAX_NOTES = 40
        private const val MAX_OPEN = 3_000

        /** About 160 characters around the first word found */
        fun snippet(text: String, words: List<String>): String {
            val flat = text.replace(Regex("\\s+"), " ")
            val at = words.map { flat.lowercase().indexOf(it) }.filter { it >= 0 }.minOrNull() ?: 0
            val from = (at - 60).coerceAtLeast(0)
            val part = flat.substring(from, (from + 160).coerceAtMost(flat.length))
            return (if (from > 0) "…" else "") + part + if (from + 160 < flat.length) "…" else ""
        }
    }
}
