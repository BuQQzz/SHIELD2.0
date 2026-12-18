package dev.shield.android.local.tools

import dev.shield.android.chat.PhoneToolRunner
import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.Role
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneToolsTest {
    private val dir: File = Files.createTempDirectory("shield-tools").toFile()
    private val root = File(dir, "projects")
    private val work = Workspace(root)
    private val chats = mutableListOf<ChatSummary>()
    private val saved = mutableMapOf<String, List<Message>>()
    private val memory = PhoneMemory(File(dir, "memory/notes.json"), { chats }, { saved[it] })
    private val tools = PhoneTools(work, memory)

    private fun call(name: String, vararg args: Pair<String, String>) = tools.run(ToolRequest(name, mapOf(*args)), chatId = "now")

    private fun fails(block: () -> Unit): String = try {
        block()
        throw AssertionError("expected a ToolError")
    } catch (e: ToolError) {
        e.message!!
    }

    @Test
    fun `paths can't leave the projects folder`() {
        root.mkdirs()
        File(dir, "secret.txt").writeText("no")
        assertTrue(fails { work.read("../secret.txt") }.contains("outside"))
        assertTrue(fails { work.write("a/../../x.txt", "no") }.contains("outside"))
        assertFalse(File(dir, "x.txt").exists())
        assertEquals(root.canonicalFile, work.resolve("/"))
    }

    @Test
    fun `a project is made, written, listed, read and edited`() {
        assertEquals("No projects yet.", call(PhoneTools.LIST))
        assertTrue(call(PhoneTools.CREATE_PROJECT, "name" to "Trip Plan!").contains("\"trip-plan\""))
        call(PhoneTools.WRITE, "path" to "trip-plan/notes.md", "content" to "Day 1: Rome\nDay 2: Rome")
        assertEquals("trip-plan/", call(PhoneTools.LIST))
        assertTrue(call(PhoneTools.LIST, "path" to "trip-plan").startsWith("notes.md"))
        assertTrue(fails { call(PhoneTools.EDIT, "path" to "trip-plan/notes.md", "old_text" to "Rome", "new_text" to "Florence") }.contains("2 times"))
        call(PhoneTools.EDIT, "path" to "trip-plan/notes.md", "old_text" to "Day 2: Rome", "new_text" to "Day 2: Florence")
        assertEquals("Day 1: Rome\nDay 2: Florence", call(PhoneTools.READ, "path" to "trip-plan/notes.md"))
        assertTrue(fails { call(PhoneTools.READ, "path" to "trip-plan/nope.md") }.contains("trip-plan has: trip-plan/notes.md"))
        assertTrue(fails { call(PhoneTools.READ, "path" to "nope/a.md") }.contains("Projects: trip-plan"))
    }

    @Test
    fun `missing arguments and unknown tools say what to do`() {
        assertTrue(fails { call(PhoneTools.READ) }.contains("needs \"path\""))
        assertTrue(fails { call("open_app") }.contains("list_files"))
    }

    @Test
    fun `writes ask in ask mode and are not offered read-only`() {
        val write = ToolRequest(PhoneTools.WRITE, mapOf("path" to "a.md"))
        assertEquals(ApprovalKind.Write, tools.asks(write, PermissionMode.Ask))
        assertEquals(ApprovalKind.Write, tools.asks(write, null))
        assertNull(tools.asks(write, PermissionMode.Auto))
        assertNull(tools.asks(ToolRequest(PhoneTools.REMEMBER, emptyMap()), PermissionMode.Ask))
        val names = tools.offered(PermissionMode.ReadOnly).map { it.name }
        assertFalse(PhoneTools.WRITE in names)
        assertFalse(PhoneTools.CREATE_PROJECT in names)
        assertTrue(PhoneTools.SEARCH_MEMORY in names)
    }

    @Test
    fun `remembered notes go into the instructions, once`() {
        assertEquals("", memory.notesForInstructions())
        assertTrue(call(PhoneTools.REMEMBER, "note" to "Prefers metric units").startsWith("Remembered"))
        assertEquals("Already remembered.", call(PhoneTools.REMEMBER, "note" to "prefers  metric units"))
        val prompt = PhonePrompt.instructions(work.projects(), memory.notesForInstructions(), readOnly = false)
        assertTrue(prompt.contains("- Prefers metric units"))
        memory.forget(memory.notes().single().id)
        assertTrue(memory.notes().isEmpty())
    }

    @Test
    fun `memory finds earlier chats and opens one with its question`() {
        chats += ChatSummary("c1", "Garden", "2026-12-01", ChatOrigin.Phone)
        chats += ChatSummary("now", "This one", "2026-12-15", ChatOrigin.Phone)
        saved["c1"] = listOf(
            Message("1", Role.User, "When should I plant tomatoes?", "t"),
            Message("2", Role.Assistant, "Plant tomatoes after the last frost, in May.", "t"),
        )
        saved["now"] = listOf(Message("3", Role.User, "tomatoes again", "t"))
        val found = call(PhoneTools.SEARCH_MEMORY, "query" to "tomatoes frost")
        assertTrue(found.startsWith("c1#1"))
        assertFalse("the open chat is left out", found.contains("now#"))
        val opened = call(PhoneTools.OPEN_MEMORY, "id" to "c1#1")
        assertTrue(opened.startsWith("The user asked: When should I plant tomatoes?"))
        assertTrue(fails { call(PhoneTools.OPEN_MEMORY, "id" to "c1#9") }.contains("search_memory"))
    }

    @Test
    fun `declarations are OpenAPI functions`() {
        val d = PhoneTools.find(PhoneTools.EDIT)!!.declaration().toString()
        assertTrue(d.contains("\"name\":\"edit_file\""))
        assertTrue(d.contains("\"required\":[\"path\",\"old_text\",\"new_text\"]"))
        assertTrue(PhoneTools.find(PhoneTools.LIST)!!.declaration().toString().contains("\"required\":[]"))
    }

    @Test
    fun `an edit's preview shows what goes and what comes`() {
        val edit = ToolRequest(PhoneTools.EDIT, mapOf("old_text" to "a\nb", "new_text" to "c"))
        assertEquals("- a\n- b\n+ c", PhoneToolRunner.preview(edit, ApprovalKind.Edit))
        assertEquals("trip-plan", PhoneTools.slug("  Trip Plan! "))
        assertEquals("Reading notes.md", PhoneTools.label(ToolRequest(PhoneTools.READ, mapOf("path" to "notes.md"))))
    }
}
