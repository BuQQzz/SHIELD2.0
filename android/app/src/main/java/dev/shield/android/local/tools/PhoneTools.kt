package dev.shield.android.local.tools

import dev.shield.android.protocol.ApprovalKind
import dev.shield.android.protocol.PermissionMode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** A call the model made: a tool's name and its arguments */
data class ToolRequest(val name: String, val args: Map<String, Any?>) {
    fun text(key: String): String = args[key]?.toString().orEmpty()
}

/** One tool the phone's model can call */
data class PhoneTool(
    val name: String,
    val description: String,
    /** Each parameter's name and description; all are strings */
    val params: List<Pair<String, String>>,
    val required: List<String> = params.map { it.first },
    /** It changes a file, so in ask mode the user says yes first */
    val asks: ApprovalKind? = null,
    /** It only reads (or writes SHIELD's own memory), so read-only mode keeps it */
    val reads: Boolean = asks == null,
) {
    /** What LiteRT-LM is given: an OpenAPI function declaration */
    fun declaration(): JsonObject = buildJsonObject {
        put("name", name)
        put("description", description)
        putJsonObject("parameters") {
            put("type", "object")
            putJsonObject("properties") {
                params.forEach { (p, d) -> putJsonObject(p) { put("type", "string"); put("description", d) } }
            }
            putJsonArray("required") { required.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } }
        }
    }
}

/**
 * The phone's tools, after the PC's: files in SHIELD's projects folder,
 * projects, and memory. Few and plain, since a small model picks better
 * from a short list with simple arguments.
 */
class PhoneTools(private val files: Workspace, private val memory: PhoneMemory) {

    /** The tools a chat in [mode] is offered */
    fun offered(mode: PermissionMode?): List<PhoneTool> =
        if (mode == PermissionMode.ReadOnly || mode == PermissionMode.Plan) ALL.filter { it.reads && it.name != CREATE_PROJECT && it.name != CREATE_FOLDER } else ALL

    /** Whether [call] waits for the user's yes in [mode] */
    fun asks(call: ToolRequest, mode: PermissionMode?): ApprovalKind? =
        if (mode == PermissionMode.Auto) null else find(call.name)?.asks

    /** Throws a ToolError for a call that would fail, so the user isn't asked about it first */
    fun check(call: ToolRequest) {
        when (call.name) {
            WRITE -> files.checkWrite(need(call, "path"))
            EDIT -> files.checkEdit(need(call, "path"), call.text("old_text"))
        }
    }

    /** Whether [call] would replace a file that's there */
    fun replaces(call: ToolRequest): Boolean = call.name == WRITE && files.exists(call.text("path"))

    /** Runs [call]; a ToolError's message is the model's to read */
    fun run(call: ToolRequest, chatId: String?): String = when (call.name) {
        LIST -> files.list(call.text("path"))
        READ -> files.read(need(call, "path"))
        WRITE -> files.write(need(call, "path"), call.text("content"))
        EDIT -> files.edit(need(call, "path"), call.text("old_text"), call.text("new_text"))
        CREATE_FOLDER -> files.mkdir(need(call, "path"))
        CREATE_PROJECT -> createProject(need(call, "name"))
        REMEMBER -> memory.remember(need(call, "note"))
        SEARCH_MEMORY -> memory.search(need(call, "query"), exceptChat = chatId)
        OPEN_MEMORY -> memory.open(need(call, "id"))
        else -> throw ToolError("There's no tool called ${call.name}. Use one of: ${ALL.joinToString { it.name }}.")
    }

    private fun createProject(name: String): String {
        val slug = slug(name)
        if (slug.isEmpty()) throw ToolError("Give the project a name with letters or numbers.")
        if (files.resolve(slug).isDirectory) return "The project \"$slug\" exists already. Its files are under \"$slug/\"."
        files.mkdir(slug)
        return "Created the project \"$slug\". Put its files under \"$slug/\", like \"$slug/notes.md\"."
    }

    private fun need(call: ToolRequest, key: String): String =
        call.text(key).takeIf { it.isNotBlank() } ?: throw ToolError("${call.name} needs \"$key\".")

    companion object {
        const val LIST = "list_files"
        const val READ = "read_file"
        const val WRITE = "write_file"
        const val EDIT = "edit_file"
        const val CREATE_FOLDER = "create_folder"
        const val CREATE_PROJECT = "create_project"
        const val REMEMBER = "remember"
        const val SEARCH_MEMORY = "search_memory"
        const val OPEN_MEMORY = "open_memory"

        private const val PATH = "A path inside SHIELD's projects folder, like \"trip-plan/notes.md\""

        val ALL = listOf(
            PhoneTool(LIST, "List the projects, or the files and folders in one. With no path, lists the projects.", listOf("path" to "A project or folder, like \"trip-plan\"; empty for all projects"), required = emptyList()),
            PhoneTool(READ, "Read a text file from a project.", listOf("path" to PATH)),
            PhoneTool(WRITE, "Create a text file in a project, or replace one with new content. Makes its folders.", listOf("path" to PATH, "content" to "The whole text of the file"), asks = ApprovalKind.Write),
            PhoneTool(EDIT, "Change part of a text file: replaces old_text, which must appear exactly once, with new_text.", listOf("path" to PATH, "old_text" to "The exact text to replace, copied from read_file", "new_text" to "What to put in its place"), asks = ApprovalKind.Edit),
            PhoneTool(CREATE_FOLDER, "Create a folder inside a project.", listOf("path" to PATH)),
            PhoneTool(CREATE_PROJECT, "Start a new project: a folder for its files.", listOf("name" to "A short name, like \"Trip plan\"")),
            PhoneTool(REMEMBER, "Save one fact about the user to remember in every future chat, when they ask you to remember something or share a lasting preference.", listOf("note" to "One short fact, like \"Prefers metric units\"")),
            PhoneTool(SEARCH_MEMORY, "Search the user's earlier chats on this phone, when they refer to something from before.", listOf("query" to "A few distinctive words")),
            PhoneTool(OPEN_MEMORY, "Read one result of search_memory in full.", listOf("id" to "The id from search_memory, like \"phone-…#3\"")),
        )

        fun find(name: String) = ALL.firstOrNull { it.name == name }

        /** "Trip plan!" to "trip-plan" */
        fun slug(name: String): String =
            name.trim().lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), "-").trim('-').take(40)

        /** What the step shows while it runs */
        fun label(call: ToolRequest): String {
            fun p(k: String) = call.text(k).ifBlank { "…" }
            return when (call.name) {
                LIST -> if (call.text("path").isBlank()) "Listing projects" else "Listing ${p("path")}"
                READ -> "Reading ${p("path")}"
                WRITE -> "Writing ${p("path")}"
                EDIT -> "Editing ${p("path")}"
                CREATE_FOLDER -> "Creating ${p("path")}"
                CREATE_PROJECT -> "Creating project ${p("name")}"
                REMEMBER -> "Remembering"
                SEARCH_MEMORY -> "Searching memory for \"${p("query")}\""
                OPEN_MEMORY -> "Opening a memory"
                else -> call.name
            }
        }
    }
}
