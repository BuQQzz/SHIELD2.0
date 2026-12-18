package dev.shield.android.local.tools

import dev.shield.android.chat.PhoneApprovals
import dev.shield.android.chat.PhoneToolRunner
import dev.shield.android.chat.UiMessage
import dev.shield.android.chat.said
import dev.shield.android.chat.toolNotes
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
    fun `a rebuilt conversation keeps the reply's tool steps`() {
        val steps = listOf(
            ToolSummary("1", PhoneTools.WRITE, "Writing rome-trip/packing_list.md", ToolState.Done, "Created rome-trip/packing_list.md (486 B)."),
            ToolSummary("2", PhoneTools.WRITE, "Writing rome-trip/x.txt", ToolState.Denied, "You said no"),
        )
        assertEquals(
            "[Tools: Writing rome-trip/packing_list.md: Created rome-trip/packing_list.md (486 B). Writing rome-trip/x.txt: the user said no, so it wasn't done.]",
            toolNotes(steps),
        )
        val history = said(
            listOf(
                UiMessage("u", Role.User, "Start a project"),
                UiMessage("a", Role.Assistant, "Done!", tools = steps),
                UiMessage("e", Role.Assistant, ""),
            ),
        )
        assertEquals(2, history.size)
        assertTrue(history[1].text.startsWith("[Tools: Writing rome-trip/packing_list.md"))
        assertTrue(history[1].text.endsWith("\n\nDone!"))
    }

    @Test
    fun `replacing a file says so in the question`() {
        assertTrue(tools.replaces(req(PhoneTools.WRITE, "path" to "rome-trip/packing_list.md")))
        assertFalse(tools.replaces(req(PhoneTools.WRITE, "path" to "rome-trip/new.md")))
    }
}
