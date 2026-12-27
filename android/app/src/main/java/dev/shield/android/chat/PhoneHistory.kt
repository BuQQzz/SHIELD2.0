package dev.shield.android.chat

import dev.shield.android.local.Said
import dev.shield.android.local.tools.PhoneTools
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.ToolState
import dev.shield.android.protocol.ToolSummary

/** A chat's messages as the phone's model is given them when its conversation starts again */
fun said(messages: List<UiMessage>): List<Said> =
    messages.filter { it.text.isNotBlank() }.map { Said(it.role == Role.User, it.text) }

/** The tools that change files: what the record is about */
private val CHANGES = setOf(PhoneTools.WRITE, PhoneTools.EDIT, PhoneTools.CREATE_FOLDER, PhoneTools.CREATE_PROJECT)

/** Whether [m] changed, or tried to change, a file */
fun changedFiles(m: UiMessage?): Boolean = m?.tools.orEmpty().any { it.name in CHANGES }

/**
 * SHIELD's record of a chat's file work, from the tools' results, sent
 * with the user's message (after the PC's work ledger). A reply's own
 * words are no record: on a Pixel, Gemma 4 E4B said it had written a file
 * the user had refused, and the next time it was asked it believed its
 * own words over everything else, and made up the file's contents. The
 * record goes in the user's message, not the model's earlier replies,
 * where the model would take it as its way of using tools.
 *
 * [filesIn] gives a project's files now, so the record ends with what's
 * really there.
 */
fun ledger(messages: List<UiMessage>, filesIn: (project: String) -> List<String>?): String {
    val steps = messages.filter { it.role != Role.User }.flatMap { it.tools }.filter { it.name in CHANGES }
    if (steps.isEmpty()) return ""
    val lines = steps.takeLast(MAX_LEDGER).map { "- " + stepNote(it) }
    val now = steps.mapNotNull { projectOf(it) }.distinct().mapNotNull { p ->
        filesIn(p)?.let { files -> "Files now in $p: " + if (files.isEmpty()) "none." else files.joinToString(", ") + "." }
    }
    return (listOf("[SHIELD's record of this chat's file work, from the tools' results. Trust it over what earlier replies say.") + lines + now)
        .joinToString("\n") + "]"
}

private const val MAX_LEDGER = 12

/** "Writing a.md: Created a.md (2 KB)." */
fun stepNote(t: ToolSummary): String {
    val what = when (t.state) {
        ToolState.Denied -> "the user said no, so it wasn't done."
        ToolState.Failed -> "failed, so it wasn't done: ${t.summary.orEmpty()}"
        ToolState.Running -> "stopped, so it may not be done."
        ToolState.Done -> t.summary.orEmpty()
    }.trim()
    return "${t.label}: $what".let { if (it.endsWith(".") || it.endsWith(")")) it else "$it." }
}

/** The project a step was in, from its label ("Writing trip/a.md", "Creating project Trip") */
private fun projectOf(t: ToolSummary): String? {
    val target = t.label.substringAfter(' ', "")
    return when (t.name) {
        PhoneTools.CREATE_PROJECT -> PhoneTools.slug(target.removePrefix("project "))
        else -> target.substringBefore('/').takeIf { it.isNotBlank() && it != "…" }
    }
}
