package dev.shield.android.chat

import dev.shield.android.local.Said
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.ToolState
import dev.shield.android.protocol.ToolSummary

/**
 * A chat's messages as the phone's model is given them when its
 * conversation starts again (after a restart, another chat, or a full
 * window). A reply's tool steps go in front of its words, one line each,
 * so the model still knows which files it made and what was refused:
 * without them it guessed at names it had written itself.
 */
fun said(messages: List<UiMessage>): List<Said> = messages.mapNotNull { m ->
    val user = m.role == Role.User
    val steps = if (user) "" else toolNotes(m.tools)
    val text = listOf(steps, m.text).filter { it.isNotBlank() }.joinToString("\n\n")
    if (text.isBlank()) null else Said(user, text)
}

/** "[Tools: Writing a.md: Created a.md (2 KB). Writing b.md: the user said no.]" */
fun toolNotes(tools: List<ToolSummary>): String {
    if (tools.isEmpty()) return ""
    return tools.joinToString(" ", prefix = "[Tools: ", postfix = "]") { t ->
        val what = when (t.state) {
            ToolState.Denied -> "the user said no, so it wasn't done."
            ToolState.Failed -> "failed: ${t.summary.orEmpty()}"
            ToolState.Running -> "stopped."
            ToolState.Done -> t.summary.orEmpty()
        }.trim()
        "${t.label}: $what".let { if (it.endsWith(".") || it.endsWith(")")) it else "$it." }
    }
}
