package dev.shield.android.local

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.OpenApiTool
import com.google.ai.edge.litertlm.ThinkingConfig
import com.google.ai.edge.litertlm.ToolCall
import com.google.ai.edge.litertlm.tool
import dev.shield.android.local.tools.ToolRequest
import dev.shield.android.protocol.Stats
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

/** Which part of the phone runs the model */
enum class Chip { Gpu, Cpu }

/** One message of a chat, as the model is given it */
data class Said(val user: Boolean, val text: String)

/**
 * How full a chat is: [used] of the [limit] tokens the model holds at
 * once. [dropped]: its first messages, out of the model's view to make room.
 */
@Serializable
data class ContextUse(
    val used: Int,
    val limit: Int,
    val dropped: Int = 0,
    /** The instructions and tools, which every message carries; 0 in chats from before tools */
    val fixed: Int = 0,
) {
    val percent: Int get() = if (used <= 0) 0 else (used * 100 / limit).coerceIn(1, 100)
}

/** A reply's end: its stats and the chat's fill, both null when it was stopped */
data class Reply(val stats: Stats?, val context: ContextUse?, val stopped: Boolean)

/**
 * What a chat's model is given besides its messages: [instructions], and
 * [tools] as OpenAPI declarations (JSON), which [call] runs. No tools: a
 * plain chat.
 */
class Kit(
    val instructions: String,
    val tools: List<String> = emptyList(),
    val call: suspend (ToolRequest) -> String = { "" },
) {
    /**
     * Changes when the tools change, so a held conversation is started
     * again. Not the instructions: they're read when a conversation starts,
     * and a held one already saw what changed them (a new project, a note)
     * in its tool results. Starting again for those threw that away.
     */
    val key: String get() = tools.joinToString()

    /** About how many tokens it adds to every message */
    val tokens: Int get() = PhoneEngine.estimate(instructions) + tools.sumOf { PhoneEngine.estimate(it) }
}

/**
 * Runs one phone model at a time with Google's LiteRT-LM. Every call into
 * the library happens on one worker thread, since its handles aren't
 * thread-safe; replies stream back on the library's own threads.
 *
 * The open chat keeps its conversation, so the model doesn't reread it for
 * each message. Another chat, or a stopped reply (the library can't reuse a
 * cancelled conversation), starts a new one from the saved messages.
 */
class PhoneEngine(
    private val cacheDir: String,
    /** The most a chat can hold at once: see [windowFor] */
    val window: Int = MAX_TOKENS,
) {
    private val worker = Dispatchers.IO.limitedParallelism(1)
    private var engine: Engine? = null
    private var path: String? = null
    private var chip: Chip? = null
    private var conversation: Conversation? = null

    /** The chat [conversation] holds, and how many of its messages */
    private var holds: Pair<String, Int>? = null

    /** The [Kit.key] [conversation] was started with */
    private var heldKey: String? = null
    private var fixed = 0

    /** How many of that chat's first messages it left out to fit */
    private var dropped = 0

    /** Loads [file], on the GPU when the phone has one that works, else the CPU */
    @OptIn(ExperimentalApi::class)
    suspend fun load(file: File): Chip = withContext(worker) {
        chip?.takeIf { path == file.path }?.let { return@withContext it }
        close()
        // Exact token counts and speed for each reply
        ExperimentalFlags.enableBenchmark = true
        val gpu = runCatching { start(file, Backend.GPU()) }.getOrNull()
        val e = gpu ?: start(file, Backend.CPU())
        engine = e
        path = file.path
        (if (gpu != null) Chip.Gpu else Chip.Cpu).also { chip = it }
    }

    private fun start(file: File, backend: Backend): Engine {
        val e = Engine(EngineConfig(modelPath = file.path, backend = backend, maxNumTokens = window, cacheDir = cacheDir))
        // A backend that fails halfway gives its memory back before the next one tries
        runCatching { e.initialize() }.onFailure {
            runCatching { e.close() }
            throw it
        }
        return e
    }

    suspend fun unload() = withContext(worker) { close() }

    private fun close() {
        dropConversation()
        runCatching { engine?.close() }
        engine = null
        path = null
        chip = null
    }

    private fun dropConversation() {
        runCatching { conversation?.close() }
        conversation = null
        holds = null
        heldKey = null
    }

    /**
     * Writes the reply to [text] in [chatId], whose earlier messages are
     * [history], handing each piece to [onText] as it comes. Tool calls the
     * model makes go to [kit] and their results back to the model, round
     * after round, until it answers in words. A chat too long for the
     * window loses its first messages from the model's view.
     */
    @OptIn(ExperimentalApi::class)
    suspend fun reply(
        chatId: String,
        history: List<Said>,
        text: String,
        kit: Kit,
        stop: AtomicBoolean,
        onText: (String) -> Unit,
    ): Reply {
        val conv = withContext(worker) { conversationFor(chatId, history, text, kit) }
        var next = Message.user(text)
        var wrote = false
        val made = mutableMapOf<String, Int>()
        var rounds = 0
        try {
            while (true) {
                var fresh = true
                val calls = stream(conv, next, stop) { piece ->
                    // Words after a round of tools start a new paragraph
                    val out = if (fresh && wrote) "\n\n" + piece.trimStart() else piece
                    fresh = false
                    wrote = true
                    onText(out)
                }
                if (stop.get() || calls.isEmpty()) break
                rounds++
                if (rounds > MAX_ROUNDS + 1) break
                val answers = calls.map { c ->
                    val request = ToolRequest(c.name, c.arguments)
                    val key = c.name + c.arguments.toSortedMap()
                    val times = (made[key] ?: 0) + 1
                    made[key] = times
                    val result = when {
                        rounds > MAX_ROUNDS -> "Stop using tools now. Answer the user with what you have."
                        times > 2 -> "You made this exact call already and its result is above. Use it, or answer the user."
                        else -> kit.call(request)
                    }
                    Content.ToolResponse(c.name, mapOf("result" to result))
                }
                if (stop.get()) break
                next = Message.tool(Contents.of(answers))
            }
        } catch (e: Throwable) {
            withContext(worker) { dropConversation() }
            throw e
        }
        return withContext(worker) {
            if (stop.get()) {
                dropConversation()
                return@withContext Reply(null, null, stopped = true)
            }
            holds = chatId to history.size + 2
            val stats = runCatching { conv.getBenchmarkInfo() }.getOrNull()?.let {
                Stats(it.lastDecodeTokenCount, it.lastDecodeTokensPerSecond)
            }
            val used = runCatching { conv.getTokenCount() }.getOrNull()
            Reply(stats, used?.let { ContextUse(it, window, dropped, fixed) }, stopped = false)
        }
    }

    /** Sends [message] and streams the answer's words to [onText]; returns the tools it calls */
    @OptIn(ExperimentalApi::class)
    private suspend fun stream(c: Conversation, message: Message, stop: AtomicBoolean, onText: (String) -> Unit): List<ToolCall> {
        val done = CompletableDeferred<Unit>()
        val calls = mutableListOf<ToolCall>()
        withContext(worker) {
            val cancelled = AtomicBoolean(false)
            c.sendMessageAsync(
                message,
                object : MessageCallback {
                    override fun onMessage(message: Message) {
                        // The one place the library allows a stop: inside the stream
                        if (stop.get()) {
                            if (cancelled.compareAndSet(false, true)) runCatching { c.cancelProcess() }
                            return
                        }
                        synchronized(calls) { calls += message.toolCalls }
                        val piece = message.toString()
                        if (piece.isNotEmpty()) onText(piece)
                    }

                    override fun onDone() {
                        done.complete(Unit)
                    }

                    override fun onError(throwable: Throwable) {
                        done.completeExceptionally(throwable)
                    }
                },
            )
        }
        done.await()
        return synchronized(calls) { calls.toList() }
    }

    private fun conversationFor(chatId: String, history: List<Said>, text: String, kit: Kit): Conversation {
        val e = engine ?: error("No model is loaded on this phone.")
        conversation?.takeIf { holds == chatId to history.size && heldKey == kit.key }?.let { c ->
            // Room for the question and a long answer, else start it again shorter
            val used = runCatching { c.getTokenCount() }.getOrDefault(window)
            if (used + estimate(text) + RESERVE <= window) return c
        }
        dropConversation()
        val from = keepFrom(history, text, window, kit.tokens)
        val c = e.createConversation(
            ConversationConfig(
                systemInstruction = Contents.of(kit.instructions),
                initialMessages = history.drop(from).map { if (it.user) Message.user(it.text) else Message.model(it.text) },
                tools = kit.tools.map { tool(Declared(it)) },
                // SHIELD runs each call itself: to show it, and to ask before a write
                automaticToolCalling = false,
                // Straight to the answer: thinking first is slow on a phone
                thinkingConfig = ThinkingConfig(enableThinking = false),
            ),
        )
        conversation = c
        holds = chatId to history.size
        heldKey = kit.key
        fixed = kit.tokens
        dropped = from
        return c
    }

    /** A tool as the library takes it; SHIELD runs the calls, so execute is never used */
    private class Declared(private val json: String) : OpenApiTool {
        override fun getToolDescriptionJsonString() = json
        override fun execute(paramsJsonString: String) = ""
    }

    companion object {
        /** The most a chat can hold at once, questions and answers together */
        const val MAX_TOKENS = 16_384

        /** The window under 12 GB of memory, where every MB counts */
        const val SMALL_WINDOW = 8_192

        /**
         * A 16K window holds a few hundred MB more than 8K; Edge Gallery
         * uses 4K. So 16K only where there's memory to spare.
         */
        fun windowFor(memoryGb: Int) = if (memoryGb >= 12) MAX_TOKENS else SMALL_WINDOW

        /** Rounds of tool calls in one reply before the model is told to answer */
        const val MAX_ROUNDS = 8

        /** Kept free for the answer */
        private const val RESERVE = 2_048

        /** The instructions and the chat's opening markers, about */
        const val INSTRUCTION_TOKENS = 120

        /**
         * A cautious guess at [text]'s tokens: about 4 characters each in
         * English, so 3 leaves room for code and other languages.
         */
        fun estimate(text: String) = text.length / 3 + 4

        /**
         * Where a chat's messages start for the model: all of them if they
         * fit, else the newest that fill half the window (so it isn't
         * trimmed again at once), starting at a question.
         */
        fun keepFrom(history: List<Said>, text: String, window: Int = MAX_TOKENS, instructions: Int = INSTRUCTION_TOKENS): Int {
            val fixed = instructions + estimate(text) + RESERVE
            if (fixed + history.sumOf { estimate(it.text) } <= window) return 0
            var room = window / 2 - fixed
            var from = history.size
            while (from > 0 && room - estimate(history[from - 1].text) >= 0) {
                room -= estimate(history[from - 1].text)
                from--
            }
            while (from < history.size && !history[from].user) from++
            return from
        }
    }
}
