package dev.shield.android.local.tools

import dev.shield.android.chat.PhoneApprovals
import dev.shield.android.chat.PhoneToolRunner
import dev.shield.android.chat.UiMessage
import dev.shield.android.chat.said
import dev.shield.android.chat.changedFiles
import dev.shield.android.chat.ledger
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.PermissionMode
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.ToolState
import dev.shield.android.protocol.ToolSummary
import dev.shield.android.protocol.TurnApproval
import dev.shield.android.protocol.TurnTool
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The guards added after Gemma 4 E4B wrote packing_list.txt beside packing_list.md */
class PhoneToolGuardsTest {
    private val dir: File = Files.createTempDirectory("shield-guards").toFile()
    private val work = Workspace(File(dir, "projects"))
    private val tools = PhoneTools(work, PhoneMemory(File(dir, "notes.json"), { emptyList() }, { null }))
    private val frames = mutableListOf<Frame>()
    private val approvals = PhoneApprovals()
    private val runner = PhoneToolRunner(tools, approvals, "turn", "chat", PermissionMode.Ask) { f ->
        frames += f
        // The user says no to every question
        if (f is TurnApproval) approvals.answer(f.approvalId, false)
    }

    init {
        work.write("rome-trip/packing_list.md", "# Packing\n- Passport")
    }

    private fun req(name: String, vararg a: Pair<String, String>) = ToolRequest(name, mapOf(*a))

    @Test
    fun `a missed read names the files beside it`() {
        val e = runCatching { work.read("rome-trip/packing_list.txt") }.exceptionOrNull()!!
        assertTrue(e.message!!, e.message!!.contains("rome-trip has: rome-trip/packing_list.md"))
    }

    @Test
    fun `a look-alike new file is refused before anyone is asked`() = runBlocking {
        val out = runner.call(req(PhoneTools.WRITE, "path" to "rome-trip/packing_list.txt", "content" to "Sunscreen"))
        assertTrue(out, out.contains("use edit_file on \"rome-trip/packing_list.md\""))
        assertFalse("no question was shown", frames.any { it is TurnApproval })
        assertFalse(File(dir, "projects/rome-trip/packing_list.txt").exists())
    }

    @Test
    fun `an edit that can't match is refused before anyone is asked`() = runBlocking {
        val out = runner.call(req(PhoneTools.EDIT, "path" to "rome-trip/packing_list.md", "old_text" to "Wallet", "new_text" to "x"))
        assertTrue(out.startsWith("Error: old_text isn't in"))
        assertFalse(frames.any { it is TurnApproval })
    }

    @Test
    fun `after a no the same write isn't asked again`() = runBlocking {
        val first = runner.call(req(PhoneTools.WRITE, "path" to "rome-trip/extra.md", "content" to "a"))
        val second = runner.call(req(PhoneTools.WRITE, "path" to "rome-trip/extra.md", "content" to "a\n"))
        assertTrue(first.contains("Nothing was written to rome-trip/extra.md"))
        assertTrue(second.startsWith("The user already said no"))
        assertEquals("asked once", 1, frames.count { it is TurnApproval })
        val states = frames.filterIsInstance<TurnTool>().map { it.tool.state }
        assertEquals(2, states.count { it == ToolState.Denied })
    }

    @Test
    fun `the record comes from the tools, with what's really there`() {
        val steps = listOf(
            ToolSummary("1", PhoneTools.CREATE_PROJECT, "Creating project Rome trip", ToolState.Done, "Created the project \"rome-trip\"."),
            ToolSummary("2", PhoneTools.WRITE, "Writing rome-trip/packing_list.md", ToolState.Done, "Created rome-trip/packing_list.md (486 B)."),
            ToolSummary("3", PhoneTools.READ, "Reading rome-trip/packing_list.txt", ToolState.Failed, "There's no file"),
            ToolSummary("4", PhoneTools.WRITE, "Writing rome-trip/packing_list.txt", ToolState.Denied, "You said no"),
        )
        val chat = listOf(
            UiMessage("u", Role.User, "Start a project"),
            UiMessage("a", Role.Assistant, "I've created packing_list.txt and added Sunscreen.", tools = steps),
        )
        val record = ledger(chat, work::filesIn)
        assertEquals(
            listOf(
                "[SHIELD's record of this chat's file work, from the tools' results. Trust it over what earlier replies say.",
                "- Creating project Rome trip: Created the project \"rome-trip\".",
                "- Writing rome-trip/packing_list.md: Created rome-trip/packing_list.md (486 B).",
                "- Writing rome-trip/packing_list.txt: the user said no, so it wasn't done.",
                "Files now in rome-trip: packing_list.md.]",
            ).joinToString("\n"),
            record,
        )
        assertTrue(changedFiles(chat[1]))
        assertEquals("", ledger(listOf(chat[0]), work::filesIn))
        // The model's own words go back as they were, with no tool lines in its voice
        assertEquals(chat.map { it.text }, said(chat).map { it.text })
    }

    @Test
    fun `words that claim a change no tool made are caught`() = runBlocking {
        assertTrue(PhoneToolRunner.claimsChange("I added sunscreen to the packing list file in the Rome trip project."))
        assertTrue(PhoneToolRunner.claimsChange("I\u2019ve created a new file named packing_list.txt"))
        assertTrue(PhoneToolRunner.claimsChange("Your notes have been saved."))
        assertFalse(PhoneToolRunner.claimsChange("Here's a packing list for Rome: passport, sunscreen."))
        assertFalse(PhoneToolRunner.claimsChange("I made a mistake earlier, sorry."))
        val claim = "I added sunscreen to the packing list."
        assertEquals(PhoneToolRunner.NO_CHANGE, runner.check(claim))
        // A change that worked backs the same words up
        val auto = PhoneToolRunner(tools, approvals, "t2", "chat", PermissionMode.Auto) { }
        auto.call(req(PhoneTools.EDIT, "path" to "rome-trip/packing_list.md", "old_text" to "- Passport", "new_text" to "- Passport\n- Sunscreen"))
        assertEquals(null, auto.check(claim))
        // Read-only chats can't write, so they aren't sent back
        val reader = PhoneToolRunner(tools, approvals, "t3", "chat", PermissionMode.ReadOnly) { }
        assertEquals(null, reader.check(claim))
    }

    @Test
    fun `replacing a file says so in the question`() {
        assertTrue(tools.replaces(req(PhoneTools.WRITE, "path" to "rome-trip/packing_list.md")))
        assertFalse(tools.replaces(req(PhoneTools.WRITE, "path" to "rome-trip/new.md")))
    }
}
