package dev.shield.android.ui.chat

/**
 * Fixes Markdown that small models write but the parser reads another way.
 *
 * A list written straight under a line of text, with no blank line between,
 * only starts a list when it is a bullet or begins at 1. Otherwise
 * "**Originals**\n7. Backrooms\n8. Hope" is one paragraph, and every item
 * runs together on one line (2026-12-10). A blank line is put before such a
 * list.
 *
 * While the reply is still arriving ([complete] false), a last line that
 * may yet turn into a list item ("7", "7.", "- ") is held back until it is
 * known. The output then only ever grows at its end, which the streaming
 * renderer needs.
 */
object MarkdownTidy {
    private val item = Regex("^ {0,3}(\\d{1,9}[.)]|[-*+])[ \\t]+\\S")
    private val maybeItem = Regex("^[ \\t]*(\\d{1,9}[.)]?|[-*+])?[ \\t]*$")
    private val fenceOpen = Regex("^ {0,3}(`{3,}|~{3,})")

    fun tidy(md: String, complete: Boolean): String {
        val out = StringBuilder(md.length + 16)
        var inList = false
        var prevBlank = true
        var fence: String? = null
        var start = 0
        while (true) {
            val nl = md.indexOf('\n', start)
            val last = nl < 0
            val line = if (last) md.substring(start) else md.substring(start, nl)
            if (last && line.isEmpty()) break
            val open = fence
            if (open != null) {
                val t = line.trimStart(' ')
                if (line.length - t.length <= 3 && t.startsWith(open) && t.trimEnd().all { it == open[0] }) fence = null
            } else if (line.isBlank()) {
                if (last && !complete && !prevBlank && !inList) break
            } else {
                val f = fenceOpen.find(line)
                if (f != null) {
                    fence = f.groupValues[1]
                    inList = false
                } else {
                    if (last && !complete && !prevBlank && !inList && maybeItem.matches(line)) break
                    if (item.containsMatchIn(line)) {
                        if (!prevBlank && !inList) out.append('\n')
                        inList = true
                    } else if (inList && prevBlank && !line.startsWith(" ") && !line.startsWith("\t")) {
                        inList = false
                    }
                }
            }
            out.append(line)
            prevBlank = line.isBlank()
            if (last) break
            out.append('\n')
            start = nl + 1
        }
        return out.toString()
    }
}
