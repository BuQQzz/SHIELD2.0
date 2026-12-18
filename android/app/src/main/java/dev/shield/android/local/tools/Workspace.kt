package dev.shield.android.local.tools

import java.io.File

/**
 * The files the phone's model may touch: everything under [root], SHIELD's
 * projects folder, and nothing outside it. Each project is a folder in it.
 * Paths from the model are relative to [root]; one that climbs out (with
 * "..", or a link) is refused, never followed.
 */
class Workspace(val root: File) {

    /** [path] inside [root], or an error the model can read */
    fun resolve(path: String): File {
        val clean = path.trim().trim('/').removePrefix("./")
        val f = if (clean.isEmpty() || clean == ".") root else File(root, clean)
        val inside = f.canonicalFile
        val base = root.canonicalFile
        if (inside != base && !inside.path.startsWith(base.path + File.separator)) {
            throw ToolError("\"$path\" is outside SHIELD's projects folder. Use a path like \"my-project/notes.md\".")
        }
        return inside
    }

    /** What [path] holds, folders first, one per line */
    fun list(path: String): String {
        root.mkdirs()
        val dir = resolve(path)
        if (!dir.exists()) throw ToolError("There's no folder \"$path\". ${hint()}")
        if (!dir.isDirectory) throw ToolError("\"$path\" is a file, not a folder. Read it with read_file.")
        val items = dir.listFiles().orEmpty().sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() }))
        if (items.isEmpty()) return if (dir == root.canonicalFile) "No projects yet." else "\"$path\" is empty."
        return items.take(MAX_LIST).joinToString("\n") { if (it.isDirectory) "${it.name}/" else "${it.name} (${size(it.length())})" } +
            if (items.size > MAX_LIST) "\n… and ${items.size - MAX_LIST} more" else ""
    }

    fun read(path: String): String {
        val f = resolve(path)
        if (!f.exists()) throw ToolError("There's no file \"$path\". ${near(f)}")
        if (f.isDirectory) throw ToolError("\"$path\" is a folder. List it with list_files.")
        val text = f.readText()
        return if (text.length <= MAX_READ) text.ifEmpty { "(The file is empty.)" }
        else text.take(MAX_READ) + "\n… (cut: the file has ${text.length} characters)"
    }

    /**
     * Refuses a write before the user is asked about it: to a folder, or a
     * new file named like one beside it (notes.txt next to notes.md), which
     * is a small model's guess at a file it meant to add to.
     */
    fun checkWrite(path: String) {
        val f = resolve(path)
        if (f == root.canonicalFile || f.isDirectory) throw ToolError("\"$path\" is a folder. Give a file name, like \"$path/notes.md\".")
        if (f.exists()) return
        val twin = f.parentFile?.listFiles()?.firstOrNull { it.isFile && it.nameWithoutExtension.equals(f.nameWithoutExtension, ignoreCase = true) }
        if (twin != null) {
            val existing = relative(twin)
            throw ToolError("$existing exists already. To add to it or change it, read it and use edit_file on \"$existing\". To make a separate file, give it a different name.")
        }
    }

    fun exists(path: String): Boolean = runCatching { resolve(path).isFile }.getOrDefault(false)

    /** Writes [content] to [path], making its folders; says whether it was new */
    fun write(path: String, content: String): String {
        checkWrite(path)
        val f = resolve(path)
        val existed = f.exists()
        f.parentFile?.mkdirs()
        f.writeText(content)
        return "${if (existed) "Replaced" else "Created"} $path (${size(f.length())})."
    }

    /** Refuses an edit that can't work, before the user is asked about it; returns the file's text */
    fun checkEdit(path: String, old: String): String {
        val f = resolve(path)
        if (!f.isFile) throw ToolError("There's no file \"$path\". ${near(f)}")
        if (old.isEmpty()) throw ToolError("old_text is empty. Copy the exact text to change from read_file.")
        val text = f.readText()
        val count = occurrences(text, old)
        when {
            count == 0 -> throw ToolError("old_text isn't in $path. Read the file again and copy the text exactly.")
            count > 1 -> throw ToolError("old_text appears $count times in $path. Include more of the text around it so it appears once.")
        }
        return text
    }

    /** Replaces the one place [old] appears in [path] with [new] */
    fun edit(path: String, old: String, new: String): String {
        val text = checkEdit(path, old)
        resolve(path).writeText(text.replaceFirst(old, new))
        return "Changed $path."
    }

    fun mkdir(path: String): String {
        val f = resolve(path)
        if (f.isFile) throw ToolError("\"$path\" is a file already.")
        if (f.isDirectory) return "$path already exists."
        if (!f.mkdirs()) throw ToolError("Couldn't create $path.")
        return "Created the folder $path."
    }

    /** [project]'s files, as paths inside it; null when there's no such project */
    fun filesIn(project: String): List<String>? {
        val dir = runCatching { resolve(project) }.getOrNull()?.takeIf { it.isDirectory } ?: return null
        return dir.walkTopDown().filter { it.isFile }.map { it.relativeTo(dir).invariantSeparatorsPath }.sorted().take(MAX_FILES).toList()
    }

    /** The projects there are, for the model's instructions */
    fun projects(): List<String> = root.listFiles().orEmpty().filter { it.isDirectory }.map { it.name }.sorted()

    /** For a file that isn't there: what its folder has, so the model can pick the right name */
    private fun near(f: File): String {
        val dir = generateSequence(f.parentFile) { it.parentFile }.firstOrNull { it.isDirectory } ?: return hint()
        if (dir.canonicalFile == root.canonicalFile) return hint()
        val files = dir.listFiles().orEmpty().sortedBy { it.name.lowercase() }
        if (files.isEmpty()) return "${relative(dir)} is empty."
        return "${relative(dir)} has: " + files.take(MAX_LIST).joinToString(", ") { relative(it) + if (it.isDirectory) "/" else "" } + "."
    }

    private fun relative(f: File): String = f.canonicalFile.relativeTo(root.canonicalFile).invariantSeparatorsPath

    private fun hint(): String {
        val p = projects()
        return if (p.isEmpty()) "There are no projects yet." else "Projects: ${p.joinToString(", ")}."
    }

    companion object {
        /** About 2,000 tokens: the most a small window takes at once */
        const val MAX_READ = 6_000
        private const val MAX_LIST = 60
        private const val MAX_FILES = 15

        fun occurrences(text: String, part: String): Int {
            var n = 0
            var at = text.indexOf(part)
            while (at >= 0) {
                n++
                at = text.indexOf(part, at + 1)
            }
            return n
        }

        fun size(bytes: Long): String = when {
            bytes < 1024 -> "$bytes B"
            bytes < 1024 * 1024 -> "${bytes / 1024} KB"
            else -> "%.1f MB".format(bytes / 1048576.0)
        }
    }
}

/** A tool that couldn't do what was asked; its message goes back to the model */
class ToolError(message: String) : Exception(message)
