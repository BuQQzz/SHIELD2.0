package dev.shield.android.chat

import dev.shield.android.local.Kit
import dev.shield.android.local.tools.PhoneMemory
import dev.shield.android.local.tools.PhonePrompt
import dev.shield.android.local.tools.PhoneTools
import dev.shield.android.local.tools.Workspace
import dev.shield.android.protocol.PermissionMode
import android.app.Application
import android.content.Context
import androidx.core.content.edit
import dev.shield.android.data.ChatCache
import dev.shield.android.local.Chip
import dev.shield.android.local.ContextUse
import dev.shield.android.local.FileState
import dev.shield.android.local.ModelFiles
import dev.shield.android.local.PhoneEngine
import dev.shield.android.local.PhoneModel
import dev.shield.android.local.PhoneModels
import dev.shield.android.local.Said
import dev.shield.android.local.deviceMemoryGb
import dev.shield.android.protocol.Chat
import dev.shield.android.protocol.ChatOrigin
import dev.shield.android.protocol.ChatSummary
import dev.shield.android.protocol.Frame
import dev.shield.android.protocol.Message
import dev.shield.android.protocol.Role
import dev.shield.android.protocol.TurnEnded
import dev.shield.android.protocol.TurnOutcome
import dev.shield.android.protocol.TurnStarted
import dev.shield.android.protocol.TurnToken
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The phone's own model, as it stands */
sealed interface EngineState {
    data object Idle : EngineState
    data object Loading : EngineState
    data class Ready(val chip: Chip, val drafts: Boolean = false) : EngineState
    data class Failed(val reason: String) : EngineState
}

data class PhonePanel(
    /** Each phone model's file, by id */
    val files: Map<String, FileState> = emptyMap(),
    /** The phone model chats run on; null: they run on the PC */
    val active: String? = null,
    val engine: EngineState = EngineState.Idle,
    /** No PC: the user chose to use SHIELD on the phone alone */
    val phoneOnly: Boolean = false,
    /** The device's memory in GB, as sold; unknown counts as plenty */
    val memoryGb: Int = Int.MAX_VALUE,
) {
    val model: PhoneModel? get() = PhoneModels.byId(active)
    fun file(m: PhoneModel): FileState = files[m.id] ?: FileState.Missing
    fun fits(m: PhoneModel) = m.fits(memoryGb)
}

/**
 * Chats that run on the phone's own model, for people without a PC (or
 * with it out of reach). Each turn is written as the same frames the PC
 * sends, so [ChatState] and the chat screen work as they do for the PC.
 * Phone chats are kept on the phone, apart from the PC's.
 */
class PhoneChats(app: Application, private val scope: CoroutineScope) {
    private val files = ModelFiles(app, scope)
    private val memoryGb = deviceMemoryGb(app)
    private val engine = PhoneEngine(app.cacheDir.path, PhoneEngine.windowFor(memoryGb))
    private val prefs = app.getSharedPreferences("phone-chats", Context.MODE_PRIVATE)
    private val cache = ChatCache(File(app.filesDir, "phone-chats"))
    private val disk = Dispatchers.IO.limitedParallelism(1)

    /** Projects: folders of files the model keeps, where the user can reach them over USB */
    val workspace = Workspace(File(app.getExternalFilesDir(null) ?: app.filesDir, "projects"))
    val memory = PhoneMemory(File(app.filesDir, "memory/notes.json"), { _chats.value }, { id -> cache.chat(id)?.messages })
    private val tools = PhoneTools(workspace, memory)
    private val approvals = PhoneApprovals()

    private val _panel = MutableStateFlow(
        PhonePanel(
            active = prefs.getString(ACTIVE, null),
            phoneOnly = prefs.getBoolean(PHONE_ONLY, false),
            memoryGb = memoryGb,
            engine = afterDying(),
        ),
    )
    val panel: StateFlow<PhonePanel> = _panel.asStateFlow()

    private val _chats = MutableStateFlow<List<ChatSummary>>(emptyList())
    val chats: StateFlow<List<ChatSummary>> = _chats.asStateFlow()

    /** The reply being written, to stop it */
    private var running: Pair<String, AtomicBoolean>? = null
    private var loading: Job? = null

    /** Unloads the model once SHIELD has been in the background a while */
    private var idle: Job? = null

    init {
        scope.launch {
            files.state.collect { s ->
                _panel.update { it.copy(files = s) }
                // The picked model's download just finished: get it ready
                if (_panel.value.model?.let { m -> s[m.id] } == FileState.Ready && _panel.value.engine == EngineState.Idle) load()
            }
        }
        scope.launch(disk) {
            cache.open(OWNER)
            _chats.value = cache.chats()
        }
        files.refresh()
    }

    val onPhone: Boolean get() = _panel.value.active != null

    fun refresh() = files.refresh()

    fun download(m: PhoneModel) = files.download(m)

    fun cancelDownload(m: PhoneModel) = files.cancel(m)

    fun delete(m: PhoneModel, onFailed: (String) -> Unit) {
        // Loaded, it holds the memory still; let go of it first
        if (_panel.value.active == m.id) {
            loading?.cancel()
            _panel.update { it.copy(engine = EngineState.Idle) }
            scope.launch { engine.unload() }
        }
        files.delete(m, onFailed)
    }

    /** Frees the model's memory; [scope] is gone by now, so on a scope of its own */
    fun close() {
        running?.second?.set(true)
        CoroutineScope(Dispatchers.IO).launch { engine.unload() }
    }

    /**
     * SHIELD died last time while a model was starting: most likely the
     * device ran out of memory. Starting it again by itself would freeze
     * SHIELD every time it opens, so it waits to be picked again.
     */
    private fun afterDying(): EngineState {
        val m = PhoneModels.byId(prefs.getString(STARTING, null)) ?: return EngineState.Idle
        // If drafting ahead was what failed, the next start leaves it out
        prefs.edit { remove(STARTING).putBoolean(NO_DRAFT + m.id, true) }
        return EngineState.Failed(
            "SHIELD stopped while ${m.name} was starting, most likely because memory ran short. " +
                "Pick it again to retry, or choose a smaller model.",
        )
    }

    /** Chats run on [m] from now on; null hands them back to the PC */
    fun use(m: PhoneModel?) {
        // The picker doesn't offer it; this is the backstop
        if (m != null && !m.fits(memoryGb)) return
        if (m?.id == _panel.value.active) {
            // Picked again after it failed to start: another try
            if (_panel.value.engine is EngineState.Failed) load()
            return
        }
        prefs.edit { if (m == null) remove(ACTIVE) else putString(ACTIVE, m.id) }
        _panel.update { it.copy(active = m?.id, engine = EngineState.Idle) }
        loading?.cancel()
        // Loading another model closes this one first; back to the PC frees the memory
        if (m == null) scope.launch { engine.unload() }
        else if (_panel.value.file(m) == FileState.Ready) load()
    }

    fun setPhoneOnly(on: Boolean) {
        prefs.edit { putBoolean(PHONE_ONLY, on) }
        _panel.update { it.copy(phoneOnly = on) }
    }

    private fun load() {
        val m = _panel.value.model ?: return
        if (loading?.isActive == true) return
        if (!m.fits(memoryGb)) {
            _panel.update { it.copy(engine = EngineState.Failed(tooBig(m, memoryGb))) }
            return
        }
        _panel.update { it.copy(engine = EngineState.Loading) }
        loading = scope.launch {
            // Written before it starts, so a death while starting is known next time
            withContext(disk) { prefs.edit(commit = true) { putString(STARTING, m.id) } }
            val draft = m.canDraft(memoryGb) && !prefs.getBoolean(NO_DRAFT + m.id, false)
            val result = runCatching { engine.load(files.file(m), draft) }
            prefs.edit { remove(STARTING) }
            // Picked another model meanwhile: that one loads instead
            if (_panel.value.active != m.id) return@launch
            _panel.update {
                it.copy(
                    engine = result.fold(
                        { s -> EngineState.Ready(s.chip, s.drafts) },
                        { e -> EngineState.Failed(startFailure(e)) },
                    ),
                )
            }
        }
    }

    /**
     * In the background the model gives its memory back after a few
     * minutes (never mid-reply); back in front, it loads again, so the
     * next message doesn't wait for it.
     */
    fun foreground(on: Boolean) {
        idle?.cancel()
        if (on) {
            val m = _panel.value.model ?: return
            if (_panel.value.file(m) == FileState.Ready && _panel.value.engine == EngineState.Idle) load()
            return
        }
        if (_panel.value.active == null) return
        idle = scope.launch {
            delay(IDLE_MS)
            while (running != null) delay(10_000)
            loading?.cancel()
            engine.unload()
            _panel.update { it.copy(engine = EngineState.Idle) }
        }
    }

    /**
     * Writes the reply to the message [chat] just sent ([ChatState.sent]):
     * each frame goes to [apply], from whichever thread has it, and how
     * full the chat is to [onContext]: a guess as the reply comes, then the
     * runtime's own count just before the turn ends.
     */
    fun send(
        chat: ChatState,
        requestId: String,
        clientId: String,
        text: String,
        apply: (Frame) -> Unit,
        onContext: (chatId: String, ContextUse) -> Unit,
    ) {
        val chatId = chat.chatId ?: (PREFIX + UUID.randomUUID())
        val turnId = UUID.randomUUID().toString()
        // Everything before the question and its empty reply
        val before = chat.messages.dropLast(2)
        val history = said(before)
        val stop = AtomicBoolean(false)
        running = turnId to stop
        scope.launch {
            apply(TurnStarted(requestId, chatId, turnId, clientId, UUID.randomUUID().toString()))
            val seq = AtomicInteger()
            val result = runCatching {
                val m = _panel.value.model ?: error("Choose a model for this phone first.")
                if (_panel.value.file(m) != FileState.Ready) error("${m.name} isn't downloaded yet.")
                if (_panel.value.engine !is EngineState.Ready) {
                    load()
                    loading?.join()
                }
                (_panel.value.engine as? EngineState.Failed)?.let { throw NotStarted(it.reason) }
                val mode = chat.mode ?: PermissionMode.Ask
                val runner = PhoneToolRunner(tools, approvals, turnId, chatId, mode, apply)
                val kit = withContext(Dispatchers.IO) {
                    Kit(
                        PhonePrompt.instructions(workspace.projects(), memory.notesForInstructions(), readOnly = tools.offered(mode).none { it.asks != null }),
                        tools.offered(mode).map { it.declaration().toString() },
                        runner::call,
                        record = ledger(before, workspace::filesIn),
                        // The last reply changed files: the record has news for a held conversation too
                        recordEveryTime = changedFiles(before.lastOrNull { it.role != Role.User }),
                        check = runner::check,
                        unbacked = PhoneToolRunner.NO_CHANGE_NOTE,
                    )
                }
                engine.reply(
                    chatId, history, text, kit, stop,
                    onText = { piece ->
                        val n = seq.getAndIncrement()
                        apply(TurnToken(turnId, n, piece))
                        if (n % 4 == 0) onContext(chatId, liveContext(chat.context, text, n + 1, engine.window))
                    },
                    // Words about a change that never happened are taken back before the retry
                    onReset = { apply(TurnToken(turnId, seq.getAndIncrement(), "", reset = true)) },
                )
            }
            if (running?.first == turnId) running = null
            val title = if (chat.chatId == null) titleOf(text) else null
            result.getOrNull()?.context?.let { onContext(chatId, it) }
            apply(
                result.fold(
                    { reply ->
                        TurnEnded(turnId, if (reply.stopped) TurnOutcome.Stopped else TurnOutcome.Done, stats = reply.stats, title = title)
                    },
                    { e -> TurnEnded(turnId, TurnOutcome.Failed, error = failure(e), title = title) },
                ),
            )
        }
    }

    fun stop(turnId: String?) {
        running?.takeIf { it.first == turnId }?.second?.set(true)
        turnId?.let(approvals::denyAll)
    }

    /** The user's answer to a write the phone's model asked for */
    fun answer(approvalId: String, allow: Boolean) = approvals.answer(approvalId, allow)

    /** A saved phone chat, as a chat frame, and how full it was */
    suspend fun open(chatId: String): Pair<Chat, ContextUse?>? = withContext(disk) {
        cache.chat(chatId)?.let { Chat("", it.chat, it.messages) to it.context }
    }

    fun save(summary: ChatSummary, messages: List<Message>, context: ContextUse?) {
        _chats.update { l -> listOf(summary) + l.filterNot { it.id == summary.id } }
        scope.launch(disk) { cache.saveChat(summary, messages, context) }
    }

    /** Why the model didn't start, in plain words; the library's own after a colon */
    private fun startFailure(e: Throwable): String {
        val m = e.message.orEmpty()
        return when {
            "magic" in m.lowercase() || "failed to read" in m.lowercase() ->
                "The model's file is damaged. Delete it in Settings, then download it again."
            "memory" in m.lowercase() || e is OutOfMemoryError ->
                "This phone doesn't have the free memory for it. Close other apps, or try the smaller model."
            m.isNotBlank() -> "It stopped with: $m"
            else -> "The model didn't start on this phone."
        }
    }

    private fun failure(e: Throwable): String {
        val m = e.message.orEmpty()
        return when {
            // Already in plain words, from startFailure
            e is NotStarted -> m
            "token" in m.lowercase() && ("max" in m.lowercase() || "exceed" in m.lowercase()) ->
                "This chat is longer than the phone's model can hold. Start a new chat."
            m.isNotBlank() -> "The phone's model couldn't answer: $m"
            else -> "The phone's model couldn't answer."
        }
    }

    /** The model didn't start, for the reason given */
    private class NotStarted(reason: String) : Exception(reason)

    companion object {
        /** Phone chats' ids start with this, so they're never sent to the PC */
        const val PREFIX = "phone-"
        private const val OWNER = "this-phone"
        private const val ACTIVE = "active-model"
        private const val PHONE_ONLY = "phone-only"
        private const val IDLE_MS = 5 * 60_000L

        /** The model being started, cleared once it has (or has failed) */
        private const val STARTING = "starting-model"

        /** Then a model id: it stopped SHIELD while starting, so it starts without drafting ahead */
        private const val NO_DRAFT = "no-draft-"

        /** Why [m] won't run here, and what will */
        fun tooBig(m: PhoneModel, memoryGb: Int): String {
            val fits = PhoneModels.all.lastOrNull { it.fits(memoryGb) }
            return "${m.name} needs ${m.minMemoryGb} GB of memory, and this device has $memoryGb GB. " +
                (fits?.let { "Choose ${it.name} instead." } ?: "No model here fits it.")
        }

        fun owns(chatId: String?) = chatId?.startsWith(PREFIX) == true

        /** A new chat's title: the start of its first message */
        fun titleOf(text: String): String {
            val line = text.lineSequence().first().trim()
            if (line.length <= 40) return line
            val cut = line.take(40)
            return cut.substringBeforeLast(' ', cut).trimEnd(',', '.', ';', ':') + "…"
        }
    }
}
